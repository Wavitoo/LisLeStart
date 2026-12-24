/**
 * Synchronisation start.gg de bout en bout (#57) : API complète (gardes, validation, OpenAPI),
 * planificateur, verrou et cache en mémoire, faux transport de #58 et dépôts en mémoire.
 * 100 % hors ligne (`useNoNetwork`), temps virtuel, faux jeton généré à l'exécution.
 */
import { Logger } from "@nestjs/common";
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../../src/app.setup";
import { hashPassword } from "../../src/auth/password";
import { Clock } from "../../src/common/clock";
import { SecretToken, STARTGG_CONFIG, type StartggConfig } from "../../src/config";
import { ConnectorRegistry } from "../../src/connectors/connector.registry";
import { STARTGG_RUNTIME, type StartggRuntime } from "../../src/connectors/connectors.module";
import { ImportRepository } from "../../src/connectors/import/import.repository";
import { MatchStartRepository } from "../../src/matches/match-start.repository";
import { MatchesRepository } from "../../src/matches/matches.repository";
import { MatchPredictionsRepository } from "../../src/predictions/match-predictions.repository";
import {
  MemorySourceCache,
  MemorySyncScheduler,
  SourceCache,
  SyncLock,
  SyncScheduler,
} from "../../src/sync/sync.ports";
import { newSyncRecord, SyncRepository } from "../../src/sync/sync.repository";
import { SYNC_RANDOM, SyncService } from "../../src/sync/sync.service";
import {
  EVENT_REFERENCE,
  FakeSleeper,
  FIXTURE_PAGE_SIZES,
  fakeToken,
  TransformingTransport,
} from "../connectors/helpers";
import { MemoryImportRepository } from "../connectors/memory-import";
import { MemoryMatchPredictionsRepository } from "../memory-match-predictions";
import { MemoryMatchStartRepository } from "../memory-match-start";
import { MemoryMatchesRepository } from "../memory-matches";
import { FakeClock, FakeStartggTransport, readFixture, simulate } from "../startgg/fake-transport";
import { useNoNetwork } from "../startgg/no-network";
import { createTestApp, type TestApp } from "../support";
import { MemorySyncRepository } from "./memory-sync";

const network = useNoNetwork();

/** Pendant le tournoi de la fixture (28/11/2026, 9 h → 18 h UTC). */
const START = Date.parse("2026-11-28T12:00:00.000Z");
const MIN = 60_000;

/** Horloge du serveur branchée sur l'horloge simulée du transport : un seul temps virtuel. */
class SyncTestClock extends Clock {
  constructor(private readonly fake: FakeClock) {
    super();
  }
  now(): Date {
    return new Date(this.fake.now());
  }
}

type Node = Record<string, unknown>;
type SetsBody = { data: { event: { sets: { pageInfo: Node; nodes: Node[] } } } };

let t: TestApp;
let repo: MemoryMatchesRepository;
let imports: MemoryImportRepository;
let syncRepo: MemorySyncRepository;
let fakeClock: FakeClock;
let fake: FakeStartggTransport;
let transport: TransformingTransport;
let scheduler: MemorySyncScheduler;
let cache: MemorySourceCache;
let service: SyncService;
let token: string;
let cookies: Record<Role, string>;
/** Tout ce qui sort : réponses HTTP et journaux (recherche du jeton et des pseudos). */
let responses: string[];
let logs: { context: string; text: string }[];

async function boot(config?: StartggConfig) {
  repo = new MemoryMatchesRepository();
  imports = new MemoryImportRepository(repo);
  syncRepo = new MemorySyncRepository(imports);
  fakeClock = new FakeClock(START);
  const sleeper = new FakeSleeper(fakeClock);
  fake = new FakeStartggTransport({ clock: fakeClock });
  transport = new TransformingTransport(fake);
  const runtime: StartggRuntime = {
    transport,
    clock: fakeClock,
    sleeper,
    clientOptions: { pageSizes: FIXTURE_PAGE_SIZES },
  };
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [MatchStartRepository, new MemoryMatchStartRepository(repo)],
    [ImportRepository, imports],
    [Clock, new SyncTestClock(fakeClock)],
    [STARTGG_CONFIG, config ?? { token: new SecretToken(token) }],
    [STARTGG_RUNTIME, runtime],
    [SyncRepository, syncRepo],
    [SYNC_RANDOM, () => 0.5],
  ]);
  repo.auditSink = t.prisma;
  scheduler = t.app.get(SyncScheduler) as MemorySyncScheduler;
  cache = t.app.get(SourceCache) as MemorySourceCache;
  service = t.app.get(SyncService);
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as Record<Role, string>;
  for (const role of ["admin", "player", "spectator"] as const) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: `Compte ${role}`,
      passwordHash,
      role,
    });
    cookies[role] = await t.sessions.create(user.id);
  }
}

beforeEach(async () => {
  token = fakeToken();
  responses = [];
  logs = [];
  for (const level of ["log", "warn", "error", "debug", "verbose"] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation(function (this: Logger, ...args) {
      const context = (this as unknown as { context?: string }).context ?? "";
      logs.push({ context, text: JSON.stringify(args) });
    });
  }
  await boot();
});

afterEach(async () => {
  await t.app.close();
  vi.restoreAllMocks();
});

async function request(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: object,
  role: Role | null = "admin",
) {
  const res = await t.app.inject({
    method,
    url,
    payload,
    cookies: role ? { sid: cookies[role] } : {},
  });
  responses.push(res.body, JSON.stringify(res.headers));
  return res;
}

// ---------------------------------------------------------------------------------------------
// Source simulée
// ---------------------------------------------------------------------------------------------

const sourceNodes = (): Node[] =>
  ["event-sets-page-1.json", "event-sets-page-2.json"].flatMap(
    (file) => (readFixture(file) as SetsBody).data.event.sets.nodes,
  );
const sourceNode = (id: number) => structuredClone(sourceNodes().find((n) => n.id === id)!);

/** Set pas encore joué (à venir, dans une heure). */
function unplayed(node: Node): Node {
  Object.assign(node, {
    state: 1,
    winnerId: null,
    games: null,
    startAt: (START + 60 * MIN) / 1000,
  });
  node.slots = (node.slots as Node[]).map((s) => ({ ...s, standing: null }));
  return node;
}

/** Ce que la source renvoie aux passes complètes : sets modifiés par `edit`. */
function sourceSets(edit: (nodes: Node[]) => Node[]) {
  transport.transforms = {
    EventSets: (body) => {
      const b = body as SetsBody;
      b.data.event.sets.nodes = edit(b.data.event.sets.nodes);
      return b;
    },
  };
}

/** Grande finale pas encore jouée ; `extra` modifie d'autres sets. */
const grandFinalPending = (extra: (nodes: Node[]) => Node[] = (n) => n) =>
  sourceSets((nodes) => extra(nodes.map((n) => (n.id === 2014 ? unplayed(n) : n))));

/** Réponse de la source aux passes légères (sets modifiés depuis le curseur). */
function updatedSets(nodes: Node[]) {
  transport.intercept = (req) =>
    req.operationName === "EventSetsUpdatedSince"
      ? {
          status: 200,
          headers: {},
          latencyMs: 0,
          body: {
            data: {
              event: {
                id: 10,
                sets: {
                  pageInfo: { total: nodes.length, totalPages: 1, page: 1, perPage: 8 },
                  nodes,
                },
              },
            },
          },
        }
      : null;
}

async function importLive() {
  grandFinalPending();
  const res = await request("POST", "/connectors/startgg/import", { reference: EVENT_REFERENCE });
  expect(res.statusCode).toBe(201);
  const tournamentId = (res.json() as { tournamentId: string }).tournamentId;
  const stage = [...repo.stages.values()].find((s) => s.tournamentId === tournamentId)!;
  return { tournamentId, stageId: stage.id };
}

const matchesOf = (stageId: string) => repo.state.matches.filter((m) => m.stageId === stageId);
const grandFinal = (stageId: string) => matchesOf(stageId).find((m) => m.round === 8)!;
const audits = (action: string) => t.prisma.auditRows.filter((r) => r.action === action);
const record = (id: string) => syncRepo.records.get(id)!;
const enable = (id: string, body: object = {}) =>
  request("PUT", `/tournaments/${id}/sync`, { enabled: true, ...body });

/** Avance jusqu'à l'échéance de la tâche du tournoi, puis exécute ce qui est dû. */
async function runDue(id: string) {
  const job = scheduler.jobs.get(id);
  if (job && job.nextAt > fakeClock.now()) fakeClock.advance(job.nextAt - fakeClock.now());
  return scheduler.tick();
}

async function predict(matchId: string, winnerId: string, role: Role) {
  const res = await request("PUT", `/matches/${matchId}/prediction`, { winnerId }, role);
  expect(res.statusCode).toBe(200);
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

describe("routes de synchronisation", () => {
  it("401 sans session, 403 pour un non-administrateur", async () => {
    const { tournamentId: id } = await importLive();
    for (const [method, url] of [
      ["GET", `/tournaments/${id}/sync`],
      ["PUT", `/tournaments/${id}/sync`],
      ["POST", `/tournaments/${id}/sync/run`],
    ] as const) {
      expect((await request(method, url, { enabled: true }, null)).statusCode).toBe(401);
      expect((await request(method, url, { enabled: true }, "spectator")).statusCode).toBe(403);
      expect((await request(method, url, { enabled: true }, "player")).statusCode).toBe(403);
    }
  });

  it("404 tournoi inconnu ; tournoi interne : 404 au statut, 409 à l'activation", async () => {
    expect((await request("GET", "/tournaments/inconnu/sync")).statusCode).toBe(404);
    expect((await enable("inconnu")).statusCode).toBe(404);
    repo.tournaments.set("interne", {
      id: "interne",
      gameId: "g",
      source: "internal",
      readOnly: false,
    });
    expect((await request("GET", "/tournaments/interne/sync")).statusCode).toBe(404);
    const res = await enable("interne");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "not_imported" });
  });

  it("400 : corps invalide, message en français par champ", async () => {
    const { tournamentId: id } = await importLive();
    for (const body of [
      { enabled: "oui" },
      { enabled: true, intervalSeconds: 5 },
      { enabled: true, jeton: "x" },
    ]) {
      const res = await request("PUT", `/tournaments/${id}/sync`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().errors.length).toBeGreaterThan(0);
    }
    expect((await request("PUT", `/tournaments/${id}/sync`, {})).statusCode).toBe(400);
  });

  it("activation : tâche planifiée, audit, idempotente ; arrêt", async () => {
    const { tournamentId: id } = await importLive();
    const res = await enable(id, { intervalSeconds: 120 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      enabled: true,
      status: "running",
      scheduler: "available",
      circuit: "closed",
      baseIntervalSeconds: 120,
      source: "startgg",
      attribution: expect.stringContaining("start.gg"),
      requests: { syncBudgetPerMinute: 40, adminReservedPerMinute: 20 },
    });
    expect(res.json().sourceUrl).toContain("start.gg/");
    expect(scheduler.jobs.get(id)).toEqual({ everyMs: 120_000, nextAt: START });
    expect((await enable(id, { intervalSeconds: 120 })).statusCode).toBe(200);
    expect(audits("sync.enabled")).toHaveLength(1);
    expect(audits("sync.enabled")[0]!.target).toBe(`tournament:${id}`);

    const off = await request("PUT", `/tournaments/${id}/sync`, { enabled: false });
    expect(off.json()).toMatchObject({ enabled: false, status: "inactive", nextRunAt: null });
    expect(scheduler.jobs.has(id)).toBe(false);
    expect(audits("sync.disabled")).toHaveLength(1);
  });

  it("409 : tournoi terminé à la source, rien à synchroniser", async () => {
    const res = await request("POST", "/connectors/startgg/import", { reference: EVENT_REFERENCE });
    const id = (res.json() as { tournamentId: string }).tournamentId;
    const out = await enable(id);
    expect(out.statusCode).toBe(409);
    expect(out.json()).toMatchObject({ code: "finished" });
  });

  it("409 : capacité dépassée (nombre de tournois synchronisés)", async () => {
    const { tournamentId: id } = await importLive();
    for (let i = 0; i < 5; i++) {
      const other = `interne-${i}`;
      repo.tournaments.set(other, { id: other, gameId: "g", source: "internal", readOnly: false });
      syncRepo.records.set(other, {
        tournamentId: other,
        ...newSyncRecord(300),
        enabled: true,
        status: "running",
      });
    }
    const res = await enable(id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "too_many_tournaments" });
    expect(scheduler.jobs.has(id)).toBe(false);
  });

  it("503 : planificateur injoignable ou connecteur non configuré ; le statut reste lisible", async () => {
    const { tournamentId: id } = await importLive();
    scheduler.up = false;
    expect((await enable(id)).statusCode).toBe(503);
    const status = await request("GET", `/tournaments/${id}/sync`);
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ scheduler: "unavailable", enabled: false });
    expect((await request("GET", "/health")).statusCode).toBe(200);

    scheduler.up = true;
    const connector = t.app.get(ConnectorRegistry).get("startgg");
    vi.spyOn(connector, "isConfigured").mockReturnValue(false);
    const res = await enable(id);
    expect(res.statusCode).toBe(503);
    expect(res.json().message).toMatch(/STARTGG_API_TOKEN|configur/);
  });

  it("passe manuelle : 202, 409 si pas activée, 429 si trop rapprochée", async () => {
    const { tournamentId: id } = await importLive();
    expect((await request("POST", `/tournaments/${id}/sync/run`)).statusCode).toBe(409);
    await enable(id);
    const run = await request("POST", `/tournaments/${id}/sync/run`);
    expect(run.statusCode).toBe(202);
    expect(scheduler.triggered).toEqual([id]);
    const again = await request("POST", `/tournaments/${id}/sync/run`);
    expect(again.statusCode).toBe(429);
    expect(again.json().retryAfterSeconds).toBe(60);
    fakeClock.advance(MIN);
    expect((await request("POST", `/tournaments/${id}/sync/run`)).statusCode).toBe(202);
  });

  it("OpenAPI : une réponse documentée par code", () => {
    const doc = createOpenApiDocument(t.app) as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, unknown>; tags: string[] }>>;
    };
    const sync = doc.paths["/tournaments/{id}/sync"]!;
    const run = doc.paths["/tournaments/{id}/sync/run"]!;
    expect(Object.keys(sync.get!.responses).sort()).toEqual(["200", "401", "403", "404", "429"]);
    expect(Object.keys(sync.put!.responses).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "409",
      "429",
      "503",
    ]);
    expect(Object.keys(run.post!.responses).sort()).toEqual([
      "202",
      "401",
      "403",
      "404",
      "409",
      "429",
      "503",
    ]);
    expect(sync.put!.tags).toEqual(["synchronisation"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Passes
// ---------------------------------------------------------------------------------------------

describe("passes de synchronisation", () => {
  it("passe complète sur des données identiques : aucune écriture, état de synchro à jour", async () => {
    const { tournamentId: id, stageId } = await importLive();
    const before = structuredClone(matchesOf(stageId));
    const events = repo.state.events.length;
    await enable(id);
    expect(await scheduler.tick()).toBe(1);
    expect(matchesOf(stageId)).toEqual(before);
    expect(repo.state.events.length).toBe(events);
    expect(record(id)).toMatchObject({
      status: "running",
      consecutiveFailures: 0,
      lastSuccessAt: new Date(fakeClock.now()),
    });
    expect(record(id).lastFullPassAt).not.toBeNull();
    expect(record(id).cursorUpdatedAfter).not.toBeNull();
    expect(record(id).requestsLastRun).toBeGreaterThan(0);
    // Seul le passage à « activée » est audité, jamais une passe
    expect(t.prisma.auditRows.filter((r) => r.action.startsWith("sync."))).toHaveLength(1);
  });

  it("passe légère : finale terminée à la source → SYNCED, points, passe finale et arrêt", async () => {
    const { tournamentId: id, stageId } = await importLive();
    const gf = grandFinal(stageId);
    const [a, b] = gf.slots.map((s) => s.participantId!) as [string, string];
    await predict(gf.id, a, "spectator");
    await predict(gf.id, b, "player");
    await enable(id);
    await scheduler.tick();

    // La source : finale jouée (gagnant 501, premier emplacement)
    transport.transforms = {};
    updatedSets([sourceNode(2014)]);
    const calls = fake.calls.length;
    await runDue(id);
    const ops = fake.calls.slice(calls).map((c) => c.operationName);
    expect(ops).toContain("EventSets"); // passe complète finale
    expect(transport.requests.some((r) => r.operationName === "EventSetsUpdatedSince")).toBe(true);

    const synced = repo.state.events.filter((e) => e.matchId === gf.id);
    expect(synced).toHaveLength(1);
    expect(synced[0]).toMatchObject({ type: "SYNCED", actorId: null, source: "STARTGG" });
    expect(grandFinal(stageId).status).toBe("done");
    const points = Object.fromEntries(
      repo.state.predictions.map((p) => [p.winner === a ? "juste" : "faux", p.points]),
    );
    expect(points.juste).toBeGreaterThan(0);
    expect(points.faux).toBe(0);

    // Tout est fini : arrêt automatique, tâche retirée, cache vidé, audit sans auteur
    expect(record(id)).toMatchObject({ status: "finished", finalPassDone: true, nextRunAt: null });
    expect(scheduler.jobs.has(id)).toBe(false);
    expect(cache.entries.size).toBe(0);
    expect(audits("sync.finished")).toHaveLength(1);
    expect(audits("sync.finished")[0]!.actorId).toBeNull();
    // Une passe de plus n'écrit rien
    expect(await service.runPass(id)).toBe("disabled");
  });

  it("passe légère : set inconnu → passe complète à la place", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    await scheduler.tick();
    const firstFull = record(id).lastFullPassAt!;
    updatedSets([{ ...sourceNode(2014), id: 9999 }]);
    const calls = fake.calls.length;
    fakeClock.advance(MIN);
    expect(await service.runPass(id)).toBe("unchanged");
    expect(fake.calls.slice(calls).map((c) => c.operationName)).toContain("EventSets");
    expect(record(id).lastFullPassAt!.getTime()).toBeGreaterThan(firstFull.getTime());
  });

  it("résultat retiré par la source → VOIDED, match jamais rouvert", async () => {
    const { tournamentId: id, stageId } = await importLive();
    await enable(id);
    await scheduler.tick();
    const lf = matchesOf(stageId).find((m) => m.status === "done" && m.round === 7) ?? null;
    const losersFinal =
      lf ??
      matchesOf(stageId)
        .filter((m) => m.status === "done")
        .at(-1)!;
    const ref = [...imports.matchExternal.entries()].find(([mid]) => mid === losersFinal.id)![1];
    const node = sourceNode(Number(ref));
    Object.assign(node, { state: 2, winnerId: null, games: null });
    node.slots = (node.slots as Node[]).map((s) => ({ ...s, standing: null }));
    updatedSets([node]);
    fakeClock.advance(MIN);
    expect(await service.runPass(id)).toBe("applied");
    const last = repo.state.events.filter((e) => e.matchId === losersFinal.id).at(-1)!;
    expect(last).toMatchObject({ type: "VOIDED", actorId: null });
    const after = matchesOf(stageId).find((m) => m.id === losersFinal.id)!;
    expect(["live", "called"]).toContain(after.status);
    expect(after.startedAt).not.toBeNull();
    expect(record(id).warnings.map((w) => w.code)).toContain("result_voided_by_source");
  });

  it("set retiré à la source : match avec pronostics conservé, retrait signalé", async () => {
    const { tournamentId: id, stageId } = await importLive();
    const gf = grandFinal(stageId);
    await predict(gf.id, gf.slots[0]!.participantId!, "spectator");
    grandFinalPending((nodes) => nodes.filter((n) => n.id !== 2014));
    await enable(id);
    await scheduler.tick();
    expect(repo.state.matches.some((m) => m.id === gf.id)).toBe(true);
    expect(imports.matchRemoved.has(gf.id)).toBe(true);
    expect(repo.state.predictions).toHaveLength(1);
    expect(record(id).warnings.map((w) => w.code)).toContain("set_removed");
  });

  it("pseudo modifié à la source : mis à jour ; participant anonymisé : jamais renommé", async () => {
    const { tournamentId: id } = await importLive();
    const teamOf = (ref: string) => repo.teams.find((t) => imports.teamExternal.get(t.id) === ref)!;
    const anonymized = teamOf("507");
    const anon = await request(
      "POST",
      `/imported-tournaments/${id}/teams/${anonymized.id}/anonymize`,
    );
    expect(anon.statusCode).toBe(200);
    const anonName = teamOf("507").name;
    transport.transforms.EventEntrants = (body) => {
      const text = JSON.stringify(body)
        .replace(/"Joueur 8"/g, '"Pseudo modifié"')
        .replace(/"Joueur 7"/g, '"Nom revenu"');
      return JSON.parse(text) as unknown;
    };
    await enable(id);
    await scheduler.tick();
    expect(teamOf("508").name).toBe("Pseudo modifié");
    expect(teamOf("507").name).toBe(anonName);
  });

  it("match commencé : jamais rouvert ; début inconnu de la source → heure du serveur", async () => {
    const { tournamentId: id, stageId } = await importLive();
    await enable(id);
    await scheduler.tick();
    const gf = grandFinal(stageId);
    expect(gf.startedAt).toBeNull();

    // La source : finale en cours, sans heure de début
    const live = unplayed(sourceNode(2014));
    Object.assign(live, { state: 2, startAt: null, startedAt: null });
    updatedSets([live]);
    fakeClock.advance(MIN);
    expect(await service.runPass(id)).toBe("applied");
    const started = grandFinal(stageId);
    expect(started.status).toBe("live");
    expect(started.startedAt).toEqual(new Date(fakeClock.now()));

    // La source repasse la finale « à venir » : le match reste commencé (pronostics verrouillés)
    updatedSets([unplayed(sourceNode(2014))]);
    fakeClock.advance(MIN);
    await service.runPass(id);
    expect(grandFinal(stageId)).toMatchObject({ status: "live", startedAt: started.startedAt });
  });

  it("set terminé puis supprimé à la source : résultat retiré, points des pronostics à null", async () => {
    const { tournamentId: id, stageId } = await importLive();
    const done = matchesOf(stageId).find((m) => m.status === "done" && m.round === 1)!;
    const ref = imports.matchExternal.get(done.id)!;
    repo.state.predictions.push({
      id: "prono-1",
      matchId: done.id,
      userId: "u-1",
      winner: done.slots[0]!.participantId!,
      score: null,
      points: 3,
      createdAt: new Date(START - 60 * MIN),
      updatedAt: new Date(START - 60 * MIN),
    });
    grandFinalPending((nodes) => nodes.filter((n) => String(n.id) !== ref));
    await enable(id);
    await scheduler.tick();
    expect(imports.matchRemoved.has(done.id)).toBe(true);
    expect(repo.state.events.filter((e) => e.matchId === done.id).at(-1)).toMatchObject({
      type: "VOIDED",
      actorId: null,
    });
    expect(repo.state.predictions.find((p) => p.id === "prono-1")!.points).toBeNull();
    expect(record(id).warnings.map((w) => w.code)).toContain("set_removed");
  });

  it("disparition massive à la source : aucun retrait appliqué, alerte", async () => {
    const { tournamentId: id, stageId } = await importLive();
    grandFinalPending((nodes) => nodes.slice(0, 3));
    await enable(id);
    await scheduler.tick();
    expect(imports.matchRemoved.size).toBe(0);
    expect(matchesOf(stageId)).toHaveLength(14);
    expect(record(id).warnings.map((w) => w.code)).toContain("suspicious_removal");
  });

  it("jeton refusé : arrêt immédiat, audit, aucune nouvelle tentative, jeton jamais exposé", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    fake.queue("TournamentBySlug", simulate.unauthorized());
    await scheduler.tick();
    expect(record(id)).toMatchObject({ status: "token_rejected", lastErrorCode: "token_rejected" });
    expect(scheduler.jobs.has(id)).toBe(false);
    expect(audits("sync.token_rejected")).toHaveLength(1);
    const status = await request("GET", `/tournaments/${id}/sync`);
    expect(status.json().lastError).toEqual({
      code: "token_rejected",
      message: expect.stringContaining("STARTGG_API_TOKEN"),
    });
    // Réactivation par l'administrateur : reprise auditée
    expect((await enable(id)).json()).toMatchObject({ status: "running" });
    expect(audits("sync.resumed")).toHaveLength(1);
  });

  it("limite dépassée répétée : intervalle allongé, disjoncteur, sonde après 15 min", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    const failing = () => fake.queue("TournamentBySlug", ...Array(4).fill(simulate.rateLimited(1)));

    failing();
    await runDue(id);
    expect(record(id)).toMatchObject({
      status: "waiting_retry",
      consecutiveFailures: 1,
      intervalSeconds: 600,
    });
    expect(scheduler.jobs.get(id)!.everyMs).toBe(600_000);
    for (let i = 2; i <= 5; i++) {
      failing();
      await runDue(id);
    }
    expect(record(id)).toMatchObject({ status: "paused", consecutiveFailures: 5 });
    expect(record(id).circuitOpenedAt).not.toBeNull();
    expect(audits("sync.paused")).toHaveLength(1);
    expect((await request("GET", `/tournaments/${id}/sync`)).json().circuit).toBe("open");

    // Sonde (semi-ouvert) après le délai : la source répond, reprise automatique
    fakeClock.advance(15 * MIN);
    await runDue(id);
    expect(record(id)).toMatchObject({
      status: "running",
      consecutiveFailures: 0,
      circuitOpenedAt: null,
    });
    expect(audits("sync.resumed")).toHaveLength(1);
  });

  it("source introuvable : pause avec sonde ; format changé : pause sans sonde, reprise manuelle", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    fake.queue("TournamentBySlug", simulate.graphqlError());
    await scheduler.tick();
    expect(record(id)).toMatchObject({
      status: "paused",
      lastErrorCode: "schema_changed",
      nextRunAt: null,
    });
    expect(scheduler.jobs.has(id)).toBe(false);
    // Reprise manuelle : passe immédiate
    const run = await request("POST", `/tournaments/${id}/sync/run`);
    expect(run.statusCode).toBe(202);
    expect(audits("sync.resumed")).toHaveLength(1);
    updatedSets([]);
    expect(await scheduler.tick()).toBe(1);
    expect(record(id).status).toBe("running");
    expect(scheduler.jobs.get(id)!.nextAt).toBeGreaterThan(fakeClock.now());
  });

  it("chevauchement : une passe déjà en cours, la suivante est ignorée", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    const held = await t.app.get(SyncLock).acquire(id, 60_000);
    expect(held).not.toBeNull();
    const calls = fake.calls.length;
    expect(await service.runPass(id)).toBe("skipped");
    expect(fake.calls.length).toBe(calls);
  });

  it("reprise au démarrage : étalée, depuis l'état persistant", async () => {
    for (const id of ["a", "b", "c"]) {
      syncRepo.records.set(id, {
        tournamentId: id,
        ...newSyncRecord(300),
        enabled: true,
        status: "running",
      });
    }
    syncRepo.records.set("fini", {
      tournamentId: "fini",
      ...newSyncRecord(300),
      enabled: true,
      status: "finished",
    });
    expect(await service.resumeAll()).toBe(3);
    expect([...scheduler.jobs.entries()].map(([id, j]) => [id, j.nextAt - START])).toEqual([
      ["a", 0],
      ["b", 10_000],
      ["c", 20_000],
    ]);
  });

  it("tournoi purgé : cache vidé, la tâche se retire d'elle-même", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    await scheduler.tick();
    expect(cache.entries.size).toBeGreaterThan(0);
    expect((await request("DELETE", `/imported-tournaments/${id}`)).statusCode).toBe(200);
    expect(cache.entries.size).toBe(0);
    expect(await service.runPass(id)).toBe("gone");
    expect(scheduler.jobs.has(id)).toBe(false);
  });
});

describe("secrets et données personnelles", () => {
  it("jeton jamais dans les réponses, journaux, tâches ni cache ; pseudos jamais journalisés", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    await scheduler.tick();
    fake.queue("TournamentBySlug", simulate.unauthorized());
    await service.runPass(id);
    await request("GET", `/tournaments/${id}/sync`);

    const everything = [
      ...responses,
      ...logs.map((l) => l.text),
      JSON.stringify([...scheduler.jobs.entries()]),
      JSON.stringify([...cache.entries.entries()]),
      JSON.stringify([...syncRepo.records.values()]),
      JSON.stringify(t.prisma.auditRows),
    ].join("\n");
    expect(everything).not.toContain(token);
    expect(everything).not.toMatch(/Bearer/i);

    const syncLogs = logs.filter((l) =>
      ["StartggSync", "StartggClient", "SyncScheduler", "StartggLimiter"].includes(l.context),
    );
    expect(syncLogs.length).toBeGreaterThan(0);
    expect(syncLogs.map((l) => l.text).join("\n")).not.toMatch(/Joueur \d/);
    expect(JSON.stringify([...syncRepo.records.values()])).not.toMatch(/Joueur \d/);
    // Clés du cache : empreintes, sans variable en clair
    expect([...cache.entries.keys()].every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(network.attempts).toEqual([]);
  });
});

describe("pannes du planificateur et de la base", () => {
  it("reprise : base indisponible, planificateur absent, tâche refusée", async () => {
    syncRepo.records.set("a", {
      tournamentId: "a",
      ...newSyncRecord(300),
      enabled: true,
      status: "running",
    });
    const listActive = vi.spyOn(syncRepo, "listActive").mockRejectedValueOnce(new Error("base"));
    expect(await service.resumeAll()).toBe(0);
    listActive.mockRestore();
    vi.spyOn(scheduler, "schedule").mockRejectedValueOnce(new Error("redis"));
    expect(await service.resumeAll()).toBe(0);
    vi.spyOn(scheduler, "available").mockReturnValue(false);
    expect(await service.resumeAll()).toBe(0);
  });

  it("arrêt, verrou, fin et purge malgré un planificateur et un cache qui échouent", async () => {
    const { tournamentId: id } = await importLive();
    await enable(id);
    vi.spyOn(scheduler, "unschedule").mockRejectedValue(new Error("redis"));
    vi.spyOn(cache, "invalidate").mockRejectedValue(new Error("redis"));
    const off = await request("PUT", `/tournaments/${id}/sync`, { enabled: false });
    expect(off.json()).toMatchObject({ enabled: false });
    expect(await service.runPass(id)).toBe("disabled");
    expect(await service.runPass("inconnu")).toBe("gone");
    const lock = t.app.get(SyncLock);
    vi.spyOn(lock, "acquire").mockRejectedValueOnce(new Error("redis"));
    expect(await service.runPass(id)).toBe("skipped");
  });
});

describe("passe complète : changements à la source appliqués directement", () => {
  async function snapshot(id: string) {
    const { StartggConnector } = await import("../../src/connectors/startgg/startgg.connector");
    const { SyncApplier } = await import("../../src/sync/sync.apply");
    const info = await syncRepo.tournament(id);
    const data = await t.app.get(StartggConnector).fetchEvent(info!.sourceSlug!);
    return { data, applier: t.app.get(SyncApplier) };
  }

  it("nom, dates et lien du tournoi ; seed et retour d'un participant ; nouveau participant", async () => {
    const { tournamentId: id } = await importLive();
    const { data, applier } = await snapshot(id);
    const first = data.participants[0]!;
    first.seed = 99;
    data.tournamentName = "Tournoi renommé";
    data.sourceSlug = "tournament/renomme/event/principal";
    data.startsAt = new Date(START - 60 * MIN);
    data.endsAt = new Date(START - 120 * MIN); // fin avant le début : ignorée
    data.participants.push({ externalId: "nouveau-1", name: "Nouvelle Équipe", seed: null });
    const out = await applier.applySnapshot(id, data);
    expect(out.counts).toMatchObject({ teamsUpdated: 1, teamsCreated: 1 });
    expect(repo.teams.some((x) => x.seed === 99)).toBe(true);

    // Un participant retiré revient à la source : sa marque de retrait disparaît
    data.participants = data.participants.filter((p) => p.externalId !== first.externalId);
    const removed = await applier.applySnapshot(id, data);
    expect(removed.counts.teamsRemoved).toBe(1);
    data.participants.push(first);
    const back = await applier.applySnapshot(id, data);
    expect(back.counts.teamsUpdated).toBeGreaterThanOrEqual(1);
  });

  it("matchs : BO changé, set supprimé, format de phase changé, nouvelle phase", async () => {
    const { tournamentId: id } = await importLive();
    const { data, applier } = await snapshot(id);
    const stage = data.stages[0]!;
    const pending = stage.matches.find((m) => m.status === "scheduled")!;
    pending.bestOf = 5;
    await applier.applySnapshot(id, data);
    expect(repo.state.matches.some((m) => m.bestOf === 5)).toBe(true);

    stage.matches = stage.matches.filter((m) => m !== pending);
    const removed = await applier.applySnapshot(id, data);
    expect(removed.counts.matchesDeleted + removed.counts.matchesKept).toBe(1);

    stage.format =
      stage.format === "double_elimination" ? "single_elimination" : "double_elimination";
    data.stages.push({
      ...structuredClone(stage),
      externalId: "phase-2",
      order: 2,
      matches: [],
      groups: [],
    });
    const changed = await applier.applySnapshot(id, data);
    expect(changed.warnings.map((w) => w.code)).toContain("phase_format_changed");
    expect(changed.counts.stagesCreated).toBe(1);
  });

  it("passe légère : set inconnu ou inscrit inconnu, terminé sans résultat, résultat retiré", async () => {
    const { tournamentId: id } = await importLive();
    const { data, applier } = await snapshot(id);
    const done = data.stages[0]!.matches.find((m) => m.status === "done")!;
    const update = (over: object) => ({
      matches: [
        {
          externalId: done.externalId,
          groupRef: done.groupRef,
          bestOf: done.bestOf,
          status: done.status,
          scheduledAt: done.scheduledAt,
          startedAt: done.startedAt,
          participantRefs: done.slots.map((s) => s.participantRef) as [
            string | null,
            string | null,
          ],
          unknownEntrant: false,
          winnerRef: done.winnerRef,
          gamesWon: done.gamesWon,
          games: done.games,
          ...over,
        },
      ],
      characters: [],
      maps: [],
      warnings: [],
    });
    await expect(applier.applyUpdates(id, update({ externalId: "absent" }))).rejects.toThrow(
      /Passe complète/,
    );
    await expect(applier.applyUpdates(id, update({ unknownEntrant: true }))).rejects.toThrow(
      /Passe complète/,
    );
    const unreadable = await applier.applyUpdates(
      id,
      update({ winnerRef: null, gamesWon: null, games: [] }),
    );
    expect(unreadable.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["result_missing"]),
    );
    const voided = await applier.applyUpdates(
      id,
      update({ status: "live", winnerRef: null, gamesWon: null, games: [] }),
    );
    expect(voided.counts.voided).toBe(1);
  });

  it("passe sans retrait autorisé ; tournoi qui n'est plus importé : refus", async () => {
    const { tournamentId: id } = await importLive();
    const { data, applier } = await snapshot(id);
    data.participants = data.participants.slice(1);
    const out = await applier.applySnapshot(id, data, { allowRemovals: false });
    expect(out.counts.teamsRemoved).toBe(0);
    await expect(applier.applySnapshot("inconnu", data)).rejects.toBeDefined();
  });
});

describe("tournois importés : lecture et anonymisation refusées", () => {
  it("tournoi inconnu (404), interne (409), participant inconnu (404)", async () => {
    const anonymize = (id: string, teamId: string) =>
      request("POST", `/imported-tournaments/${id}/teams/${teamId}/anonymize`);
    expect((await anonymize("inconnu", "x")).statusCode).toBe(404);
    expect((await request("GET", "/imported-tournaments/inconnu")).statusCode).toBe(404);
    repo.tournaments.set("interne", {
      id: "interne",
      gameId: "jeu",
      source: "internal",
      readOnly: false,
    });
    expect((await anonymize("interne", "x")).statusCode).toBe(409);
    const { tournamentId: id } = await importLive();
    expect((await anonymize(id, "inconnu")).statusCode).toBe(404);
    const view = await request("GET", `/imported-tournaments/${id}`);
    expect(view.statusCode, view.body).toBe(200);
  });
});
