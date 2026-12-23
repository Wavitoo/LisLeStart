/**
 * Issue #44 : déclaration du résultat par les joueurs, double confirmation, litiges, preuves et
 * décision de l'administrateur. Application complète (gardes, validation, limitation de débit,
 * multipart, transactions simulées en mémoire), horloge et planificateur virtuels, stockage en
 * mémoire, images générées à l'exécution, comptes fictifs (example.test).
 */
import { createHash } from "node:crypto";
import net from "node:net";
import type { StatDefinitionInput } from "@lislestart/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { TournamentPurgeListeners } from "../src/connectors/import/source-data-hooks";
import { DEFAULT_DISPUTES_CONFIG, DISPUTES_CONFIG } from "../src/disputes/disputes.config";
import { DisputesStore } from "../src/disputes/disputes.store";
import { EVIDENCE_SCHEDULER, RETENTION_JOB } from "../src/disputes/evidence-retention.service";
import { EvidenceStorage, MemoryEvidenceStorage } from "../src/disputes/evidence/evidence-storage";
import { ForfeitsRepository } from "../src/forfeits/forfeits.repository";
import { MatchStartRepository } from "../src/matches/match-start.repository";
import { MatchesRepository, type StoredMatch } from "../src/matches/matches.repository";
import type { StageMatchesView } from "../src/matches/matches.service";
import type { MemorySyncScheduler } from "../src/sync/sync.ports";
import { FAKE_METADATA, fakeExe, html, makeJpeg, makePng, makeWebp, svg } from "./evidence-images";
import { MemoryDisputesStore } from "./memory-disputes";
import { MemoryForfeitsRepository } from "./memory-forfeits";
import { MemoryMatchStartRepository } from "./memory-match-start";
import { MemoryMatchesRepository } from "./memory-matches";
import { createTestApp, type TestApp } from "./support";

class TestClock extends Clock {
  time = new Date("2026-12-17T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
  advance(ms: number): void {
    this.time = new Date(this.time.getTime() + ms);
  }
}

const DAY = 24 * 3600 * 1000;
const MAX_BYTES = 64 * 1024;

const STATS: StatDefinitionInput[] = [
  { key: "kills", label: "Éliminations", kind: "NUMBER", choices: [] },
  { key: "carte", label: "Carte", kind: "CHOICE", choices: ["Dust2", "Mirage"] },
];

type Who = "admin" | "capA" | "memA" | "capB" | "capC" | "outsider";

let t: TestApp;
let repo: MemoryMatchesRepository;
let store: MemoryDisputesStore;
let storage: MemoryEvidenceStorage;
let clock: TestClock;
let cookies: Record<Who, string>;
let ids: Record<Who, string>;

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  store = new MemoryDisputesStore(repo);
  clock = new TestClock();
  storage = new MemoryEvidenceStorage(() => clock.now());
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [ForfeitsRepository, new MemoryForfeitsRepository(repo)],
    [MatchStartRepository, new MemoryMatchStartRepository(repo)],
    [DisputesStore, store],
    [EvidenceStorage, storage],
    [DISPUTES_CONFIG, { ...DEFAULT_DISPUTES_CONFIG, maxBytes: MAX_BYTES, maxDimension: 4096 }],
    [Clock, clock],
  ]);
  repo.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as Record<Who, string>;
  ids = {} as Record<Who, string>;
  const roles: Record<Who, "admin" | "player" | "spectator"> = {
    admin: "admin",
    capA: "player",
    memA: "player",
    capB: "player",
    capC: "player",
    outsider: "spectator",
  };
  for (const [who, role] of Object.entries(roles) as [Who, typeof roles.admin][]) {
    const user = await t.users.create({
      email: `${who.toLowerCase()}@example.test`,
      displayName: `Pseudo-${who}`,
      passwordHash,
      role,
    });
    ids[who] = user.id;
    cookies[who] = await t.sessions.create(user.id);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t.app.close();
});

const request = (
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  payload?: object,
  who: Who | null = "admin",
) => t.app.inject({ method, url, payload, cookies: who ? { sid: cookies[who] } : {} });

/** Tournoi interne fictif à 4 équipes, matchs générés ; A et B jouent le match (1, 1). */
async function setup(bestOf = 1, source: "internal" | "startgg" = "internal") {
  const tournamentId = repo.id("tournament");
  repo.tournaments.set(tournamentId, { id: tournamentId, gameId: "jeu", source, readOnly: false });
  repo.statistics.set("jeu", STATS);
  const stageId = repo.id("stage");
  repo.stages.set(stageId, {
    id: stageId,
    tournamentId,
    order: 1,
    format: "single_elimination",
    settings: { bestOf, seeding: "auto", stations: null, finalBestOf: null },
  });
  for (let i = 1; i <= 4; i++) {
    repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  const res = await request("POST", `/stages/${stageId}/matches/generate`);
  expect(res.statusCode, res.body).toBe(201);
  const match = matchAt(stageId, 1, 1);
  const [a, b] = match.slots.map((s) => s.participantId!) as [string, string];
  const other = matchAt(stageId, 1, 2).slots[0]!.participantId!;
  store.captains.set(a, ids.capA);
  store.captains.set(b, ids.capB);
  store.captains.set(other, ids.capC);
  repo.members.push(
    { teamId: a, userId: ids.capA },
    { teamId: a, userId: ids.memA },
    { teamId: b, userId: ids.capB },
    { teamId: other, userId: ids.capC },
  );
  return { tournamentId, stageId, matchId: match.id, a, b };
}

const matchAt = (stageId: string, round: number, number: number): StoredMatch =>
  repo.state.matches.find(
    (m) => m.stageId === stageId && m.round === round && m.number === number,
  )!;

const start = async (matchId: string) => {
  const res = await request("POST", `/matches/${matchId}/start`);
  expect(res.statusCode, res.body).toBe(200);
};

async function started(bestOf = 1) {
  const s = await setup(bestOf);
  await start(s.matchId);
  return s;
}

const game = (winner: 0 | 1, carte = "Dust2") => ({
  scores: winner === 0 ? [13, 7] : [7, 13],
  stats: { carte },
});

const declare = (matchId: string, who: Who | null, games: object[] = [game(0)]) =>
  request("PUT", `/matches/${matchId}/result-declaration`, { games }, who);
const confirm = (matchId: string, who: Who, declarationId: string) =>
  request("POST", `/matches/${matchId}/result-declaration/confirm`, { declarationId }, who);
const contest = (matchId: string, who: Who, body: object = {}) =>
  request("POST", `/matches/${matchId}/result-declaration/contest`, body, who);
const stateOf = async (matchId: string, who: Who = "admin") =>
  (await request("GET", `/matches/${matchId}/result-declaration`, undefined, who)).json();

const eventsOf = (matchId: string) => repo.state.events.filter((e) => e.matchId === matchId);
const auditOf = (action: string) => t.prisma.auditRows.filter((r) => r.action === action);
const disputes = () => store.state.disputes;

/** Corps multipart construit à la main (aucune dépendance de test). */
function multipart(parts: { name: string; filename?: string; type?: string; data: Buffer }[]) {
  const boundary = "----seedline-test-boundary";
  const chunks: Buffer[] = [];
  for (const p of parts) {
    const disposition = p.filename
      ? `form-data; name="${p.name}"; filename="${p.filename}"`
      : `form-data; name="${p.name}"`;
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: ${disposition}\r\n` +
          (p.type ? `Content-Type: ${p.type}\r\n` : "") +
          "\r\n",
        "utf8",
      ),
      p.data,
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const upload = (
  disputeId: string,
  data: Buffer,
  who: Who = "capA",
  filename = "capture.png",
  type = "image/png",
) => {
  const body = multipart([{ name: "file", filename, type, data }]);
  return t.app.inject({
    method: "POST",
    url: `/disputes/${disputeId}/evidence`,
    payload: body.payload,
    headers: body.headers,
    cookies: { sid: cookies[who] },
  });
};

/** Match en litige : A déclare sa victoire, B la sienne. */
async function disputed(bestOf = 1) {
  const s = await started(bestOf);
  const wins = (slot: 0 | 1) => Array.from({ length: Math.ceil(bestOf / 2) }, () => game(slot));
  expect((await declare(s.matchId, "capA", wins(0))).statusCode).toBe(200);
  const res = await declare(s.matchId, "capB", wins(1));
  expect(res.statusCode, res.body).toBe(200);
  const disputeId = res.json().dispute.id as string;
  return { ...s, disputeId };
}

// ---------------------------------------------------------------------------------------------

describe("déclaration d'un résultat (critère 1)", () => {
  it("le capitaine déclare ; l'autre camp la voit, le public seulement l'état", async () => {
    const { matchId, a } = await started();
    const res = await declare(matchId, "capA");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      state: "awaiting_confirmation",
      myTeamId: a,
      declarations: [{ teamId: a, status: "active", mine: true, winnerId: a, gamesWon: [1, 0] }],
      resultEventId: null,
    });
    const seen = await stateOf(matchId, "capB");
    expect(seen.declarations[0]).toMatchObject({ teamId: a, mine: false });
    const pub = await request(
      "GET",
      `/matches/${matchId}/result-declaration/status`,
      undefined,
      null,
    );
    expect(pub.statusCode).toBe(200);
    expect(pub.json()).toEqual({ matchId, state: "awaiting_confirmation" });
    // Aucune trace de résultat tant que l'autre camp n'a pas confirmé
    expect(eventsOf(matchId)).toHaveLength(0);
    expect(matchAt(repo.state.matches[0]!.stageId, 1, 1).status).toBe("live");
  });

  it("refuse un simple membre, un capitaine étranger au match, un spectateur et un anonyme", async () => {
    const { matchId } = await started();
    expect((await declare(matchId, "memA")).json()).toMatchObject({
      statusCode: 403,
      code: "not_captain",
    });
    expect((await declare(matchId, "capC")).json()).toMatchObject({ code: "not_a_side" });
    expect((await declare(matchId, "outsider")).statusCode).toBe(403);
    expect((await declare(matchId, "admin")).statusCode).toBe(403);
    expect((await declare(matchId, null)).statusCode).toBe(401);
    // Lecture réservée : un tiers reçoit 404, l'existence n'est pas révélée
    expect(
      (await request("GET", `/matches/${matchId}/result-declaration`, undefined, "capC"))
        .statusCode,
    ).toBe(404);
    expect(
      (await request("GET", `/matches/${matchId}/result-declaration`, undefined, "outsider"))
        .statusCode,
    ).toBe(404);
  });

  it("refuse un match non lancé, déjà terminé, gagné d'office ou importé (409)", async () => {
    const s = await setup();
    expect((await declare(s.matchId, "capA")).json()).toMatchObject({ code: "not_started" });

    await start(s.matchId);
    const entered = await request("POST", `/matches/${s.matchId}/result`, { games: [game(0)] });
    expect(entered.statusCode).toBe(201);
    expect((await declare(s.matchId, "capA")).json()).toMatchObject({ code: "already_decided" });

    // Gagné d'office : l'adversaire du match (1, 2) est disqualifié
    const other = matchAt(s.stageId, 1, 2);
    await start(other.id);
    const [c, d] = other.slots.map((x) => x.participantId!);
    store.captains.set(d!, ids.capB);
    repo.members.push({ teamId: d!, userId: ids.capB });
    const dq = await request("POST", `/tournaments/${s.tournamentId}/teams/${c}/disqualify`, {
      scope: "tournament",
      policy: "keep",
      reason: "motif fictif",
    });
    expect(dq.statusCode, dq.body).toBe(200);
    expect((await declare(other.id, "capB")).json()).toMatchObject({ code: "walkover" });
  });

  it("refuse un tournoi importé (409 imported)", async () => {
    const s = await started();
    repo.tournaments.get(s.tournamentId)!.source = "startgg";
    repo.tournaments.get(s.tournamentId)!.readOnly = true;
    expect((await declare(s.matchId, "capA")).json()).toMatchObject({
      statusCode: 409,
      code: "imported",
    });
  });

  it("applique les règles de la saisie de #35 (400 par champ, rien d'écrit)", async () => {
    const { matchId } = await started(3);
    const tie = await declare(matchId, "capA", [{ scores: [13, 13], stats: {} }]);
    expect(tie.statusCode).toBe(400);
    expect(tie.json().errors[0].message).toContain("égalité");
    const stat = await declare(matchId, "capA", [game(0, "Nuke"), game(0)]);
    expect(stat.statusCode).toBe(400);
    expect(stat.json().errors[0]).toMatchObject({ field: "games.0.stats" });
    expect(store.state.declarations).toHaveLength(0);
  });

  it("remplace ma déclaration, ignore un doublon et la retire", async () => {
    const { matchId } = await started();
    const first = (await declare(matchId, "capA", [game(0)])).json();
    const again = await declare(matchId, "capA", [game(0)]);
    expect(again.json().alreadyApplied).toBe(true);
    const replaced = (await declare(matchId, "capA", [game(0, "Mirage")])).json();
    expect(replaced.declarations.map((d: { status: string }) => d.status)).toEqual([
      "superseded",
      "active",
    ]);
    expect(replaced.declarations[0].id).toBe(first.declarations[0].id);

    const withdrawn = await request(
      "DELETE",
      `/matches/${matchId}/result-declaration`,
      undefined,
      "capA",
    );
    expect(withdrawn.statusCode).toBe(200);
    expect(withdrawn.json().state).toBe("none");
    const twice = await request(
      "DELETE",
      `/matches/${matchId}/result-declaration`,
      undefined,
      "capA",
    );
    expect(twice.json()).toMatchObject({ code: "no_declaration" });
    expect(auditOf("result.declaration.withdrawn")).toHaveLength(1);
  });
});

describe("double confirmation", () => {
  it("la confirmation enregistre le résultat par le chemin de #35 : arbre, pronostics", async () => {
    const { stageId, matchId, a } = await setup();
    // Pronostic posé avant le lancement (le verrou est testé par #54)
    repo.state.predictions.push({
      id: "prono-1",
      userId: ids.outsider,
      matchId,
      winner: a,
      score: "1-0",
      points: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    await start(matchId);
    const declared = (
      await declare(matchId, "capA", [{ scores: [13, 7], stats: { carte: "Dust2", kills: 21 } }])
    ).json();
    const res = await confirm(matchId, "capB", declared.declarations[0].id);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ state: "confirmed", alreadyApplied: false });
    expect(body.resultEventId).toEqual(expect.any(String));

    // Arbre : le vainqueur avance
    const view = (await request("GET", `/stages/${stageId}/matches`)).json<StageMatchesView>();
    const final = view.matches.find((m) => m.round === 2)!;
    expect(final.slots.map((s) => s.participantId)).toContain(a);
    expect(view.matches.find((m) => m.id === matchId)).toMatchObject({
      state: "done",
      winnerId: a,
    });
    // Pronostic résolu
    expect(repo.state.predictions.find((p) => p.id === "prono-1")!.points).toBeGreaterThan(0);

    // Un seul événement CONFIRMED, avec la référence des deux déclarations
    const events = eventsOf(matchId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "CONFIRMED", source: "INTERNAL", actorId: ids.capB });
    const payload = events[0]!.payload as Record<string, unknown>;
    expect(payload.declarationIds).toHaveLength(2);
    expect(auditOf("result.confirmed")).toHaveLength(1);
    expect(store.state.declarations.every((d) => d.status === "confirmed")).toBe(true);
  });

  it("même ResultEvent que la saisie de l'administrateur, à l'acteur et aux références près", async () => {
    const one = await started();
    await declare(one.matchId, "capA", [game(0)]);
    await declare(one.matchId, "capB", [game(0)]); // accord sans passer par /confirm
    const two = await started();
    await request("POST", `/matches/${two.matchId}/result`, { games: [game(0)] });
    const confirmed = eventsOf(one.matchId)[0]!;
    const entered = eventsOf(two.matchId)[0]!;
    const { declarationIds, ...payload } = confirmed.payload as Record<string, unknown>;
    expect(declarationIds).toHaveLength(2);
    expect(payload).toEqual(entered.payload);
    expect(confirmed.type).toBe("CONFIRMED");
    expect(entered.type).toBe("ENTERED");
  });

  it("confirmer deux fois n'enregistre qu'un résultat", async () => {
    const { matchId } = await started();
    const id = (await declare(matchId, "capA")).json().declarations[0].id;
    expect((await confirm(matchId, "capB", id)).statusCode).toBe(200);
    const again = await confirm(matchId, "capB", id);
    expect(again.statusCode).toBe(200);
    expect(again.json().alreadyApplied).toBe(true);
    expect(eventsOf(matchId)).toHaveLength(1);
  });

  it("refuse de confirmer une déclaration remplacée ou la sienne", async () => {
    const { matchId } = await started();
    const old = (await declare(matchId, "capA", [game(0)])).json().declarations[0].id;
    await declare(matchId, "capA", [game(0, "Mirage")]);
    expect((await confirm(matchId, "capB", old)).json()).toMatchObject({
      code: "declaration_changed",
    });
    const current = (await stateOf(matchId)).declarations.at(-1).id;
    expect((await confirm(matchId, "capA", current)).json()).toMatchObject({
      code: "own_declaration",
    });
    expect(eventsOf(matchId)).toHaveLength(0);
  });

  it("aucune confirmation tacite : le temps qui passe ne valide rien, la file l'affiche", async () => {
    const { tournamentId, matchId, a, b } = await started();
    await declare(matchId, "capA");
    clock.advance(30 * DAY);
    expect(eventsOf(matchId)).toHaveLength(0);
    const pending = await request(
      "GET",
      `/tournaments/${tournamentId}/result-declarations/pending`,
    );
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toEqual([
      expect.objectContaining({
        matchId,
        declaredTeamIds: [a],
        waitingTeamIds: [b],
        waitingSeconds: 30 * 24 * 3600,
      }),
    ]);
    expect(
      (
        await request(
          "GET",
          `/tournaments/${tournamentId}/result-declarations/pending`,
          undefined,
          "capA",
        )
      ).statusCode,
    ).toBe(403);
  });
});

describe("concurrence", () => {
  it("deux camps déclarent le même résultat au même instant : un seul résultat", async () => {
    const { matchId } = await started();
    const [x, y] = await Promise.all([declare(matchId, "capA"), declare(matchId, "capB")]);
    expect([x.statusCode, y.statusCode]).toEqual([200, 200]);
    expect(eventsOf(matchId)).toHaveLength(1);
    expect((await stateOf(matchId)).state).toBe("confirmed");
  });

  it("deux déclarations différentes simultanées : un seul litige", async () => {
    const { matchId } = await started();
    await Promise.all([declare(matchId, "capA", [game(0)]), declare(matchId, "capB", [game(1)])]);
    expect(disputes()).toHaveLength(1);
    expect(disputes()[0]!.status).toBe("open");
    expect(eventsOf(matchId)).toHaveLength(0);
  });

  it("confirmation et contestation simultanées : un seul état final cohérent", async () => {
    const { matchId } = await started();
    const id = (await declare(matchId, "capA")).json().declarations[0].id;
    const [c, d] = await Promise.all([
      confirm(matchId, "capB", id),
      contest(matchId, "capB", { statement: "Score faux." }),
    ]);
    const codes = [c.statusCode, d.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const confirmed = eventsOf(matchId).length === 1;
    const opened = disputes().length === 1;
    expect(confirmed !== opened).toBe(true);
  });
});

describe("litige (critère 2)", () => {
  it("s'ouvre automatiquement sur un conflit, avec les différences champ par champ", async () => {
    const { matchId, disputeId, a, b } = await disputed();
    const d = await request("GET", `/disputes/${disputeId}`, undefined, "capA");
    expect(d.statusCode).toBe(200);
    expect(d.json()).toMatchObject({
      status: "open",
      trigger: "conflict",
      teamIds: [a, b],
      differences: expect.arrayContaining([{ field: "winnerId", values: { [a]: a, [b]: b } }]),
    });
    expect(d.json().declarations).toHaveLength(2);
    const pub = await request(
      "GET",
      `/matches/${matchId}/result-declaration/status`,
      undefined,
      null,
    );
    expect(pub.json()).toEqual({ matchId, state: "disputed" });
    expect(JSON.stringify(pub.json())).not.toContain(a);
    expect(auditOf("dispute.opened")).toHaveLength(1);
  });

  it("s'ouvre par contestation, avec la déclaration écrite du camp", async () => {
    const { matchId } = await started();
    await declare(matchId, "capA");
    expect((await contest(matchId, "capB", {})).statusCode).toBe(200);
    const id = disputes()[0]!.id;
    const d = (await request("GET", `/disputes/${id}`, undefined, "capB")).json();
    expect(d).toMatchObject({ trigger: "contest", differences: [] });
    // Un seul litige ouvert par match ; plus de déclaration pendant le litige
    expect((await contest(matchId, "capA")).json()).toMatchObject({ code: "dispute_open" });
    expect((await declare(matchId, "capB")).json()).toMatchObject({ code: "dispute_open" });
    expect(
      (await request("DELETE", `/matches/${matchId}/result-declaration`, undefined, "capA")).json(),
    ).toMatchObject({ code: "dispute_open" });
  });

  it("rien à contester tant que l'autre camp n'a rien déclaré", async () => {
    const { matchId } = await started();
    expect((await contest(matchId, "capB")).json()).toMatchObject({ code: "nothing_to_contest" });
  });

  it("une déclaration écrite par camp, bornée et nettoyée", async () => {
    const { disputeId } = await disputed();
    const add = (text: string, who: Who = "capA") =>
      request("POST", `/disputes/${disputeId}/statements`, { text }, who);
    const ok = await add("  Score de fin\u0000 visible\u202E sur la capture.\r\n ");
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().statements[0].text).toBe("Score de fin visible sur la capture.");
    expect((await add("Encore")).json()).toMatchObject({ code: "statement_exists" });
    expect((await add("x".repeat(2001), "capB")).statusCode).toBe(400);
    expect((await add("\u0000\u0007", "capB")).statusCode).toBe(400);
    expect((await add("Texte", "memA")).statusCode).toBe(403);
    expect((await add("Texte", "capC")).statusCode).toBe(404);
  });

  it("lecture réservée aux camps et à l'administrateur, jamais publique", async () => {
    const { disputeId } = await disputed();
    for (const who of ["capA", "memA", "capB", "admin"] as const) {
      expect((await request("GET", `/disputes/${disputeId}`, undefined, who)).statusCode).toBe(200);
    }
    expect((await request("GET", `/disputes/${disputeId}`, undefined, "capC")).statusCode).toBe(
      404,
    );
    expect((await request("GET", `/disputes/${disputeId}`, undefined, "outsider")).statusCode).toBe(
      404,
    );
    expect((await request("GET", `/disputes/${disputeId}`, undefined, null)).statusCode).toBe(401);
  });
});

describe("preuves : sécurité des fichiers", () => {
  it("accepte PNG, JPEG et WebP ; métadonnées retirées, clé aléatoire, empreinte", async () => {
    const { disputeId } = await disputed();
    for (const [data, mime] of [
      [makePng({ metadata: true }), "image/png"],
      [makeJpeg({ metadata: true }), "image/jpeg"],
      [makeWebp({ metadata: true }), "image/webp"],
    ] as const) {
      clock.advance(1000); // ordre d'ajout sans ambiguïté
      const res = await upload(disputeId, data);
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().evidence.at(-1)).toMatchObject({ kind: "file", mime });
    }
    const rows = store.state.evidence;
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.storageKey).toMatch(/^[0-9a-f-]{36}$/);
      const stored = storage.objects.get(row.storageKey!)!.data;
      expect(stored.toString("latin1")).not.toContain(FAKE_METADATA);
      expect(row.sha256).toBe(createHash("sha256").update(stored).digest("hex"));
      expect(row.size).toBe(stored.length);
    }
    const audit = auditOf("dispute.evidence.added");
    expect(audit).toHaveLength(3);
    expect((audit[0]!.after as { sha256: string }).sha256).toBe(rows[0]!.sha256);
  });

  it("refuse un exécutable renommé en .png, un SVG et du HTML (415), quels que soient nom et type", async () => {
    const { disputeId } = await disputed();
    for (const [data, name] of [
      [fakeExe(), "capture.png"],
      [svg(), "image.svg"],
      [html(), "page.png"],
    ] as const) {
      const res = await upload(disputeId, data, "capA", name, "image/png");
      expect(res.statusCode, res.body).toBe(415);
      expect(res.json().code).toBe("unsupported_type");
    }
    expect(storage.objects.size).toBe(0);
    expect(store.state.evidence).toHaveLength(0);
  });

  it("les octets décident : un PNG annoncé comme HTML est un PNG", async () => {
    const { disputeId } = await disputed();
    const res = await upload(disputeId, makePng(), "capA", "page.html", "text/html");
    expect(res.statusCode).toBe(201);
    expect(res.json().evidence[0].mime).toBe("image/png");
  });

  it("refuse un fichier trop gros pendant la lecture (413), rien n'est stocké", async () => {
    const { disputeId } = await disputed();
    const big = makePng({ width: 300, height: 300 }); // pixels non compressibles ? non : on gonfle
    const padded = Buffer.concat([big, Buffer.alloc(MAX_BYTES + 1, 0x41)]);
    const res = await upload(disputeId, padded);
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe("file_too_large");
    expect(storage.objects.size).toBe(0);
  });

  it("refuse le 6e fichier d'un camp (5 maximum)", async () => {
    const { disputeId } = await disputed();
    for (let i = 0; i < 5; i++) {
      expect((await upload(disputeId, makePng({ width: i + 1 }))).statusCode).toBe(201);
    }
    const sixth = await upload(disputeId, makePng());
    expect(sixth.statusCode).toBe(409);
    expect(sixth.json().code).toBe("too_many_files");
    // L'autre camp a son propre quota
    expect((await upload(disputeId, makePng(), "capB")).statusCode).toBe(201);
  });

  it("neutralise les noms de fichier malveillants : jamais un chemin, jamais conservés", async () => {
    const { disputeId } = await disputed();
    const names = [
      "../../../etc/passwd.png",
      "a\u0000b.png",
      `${"x".repeat(300)}.png`,
      "photo.png.exe",
      "ℂ𝕒𝕡𝕥𝕦𝕣𝕖-é.png",
    ];
    for (const name of names) {
      const res = await upload(
        disputeId,
        makePng({ width: names.indexOf(name) + 1 }),
        "capA",
        name,
      );
      expect(res.statusCode, res.body).toBe(201);
    }
    const everything = JSON.stringify([
      store.state,
      t.prisma.auditRows,
      [...storage.objects.keys()],
    ]);
    for (const fragment of ["passwd", "photo", "xxxxxxxxxx", "pture", ".exe"]) {
      expect(everything).not.toContain(fragment);
    }
    for (const key of storage.objects.keys()) expect(key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("refuse un envoi qui n'est pas multipart (415) et un champ inattendu (400)", async () => {
    const { disputeId } = await disputed();
    const json = await request("POST", `/disputes/${disputeId}/evidence`, { file: "x" }, "capA");
    expect(json.statusCode).toBe(415);
    const body = multipart([
      { name: "autre", filename: "a.png", type: "image/png", data: makePng() },
    ]);
    const wrong = await t.app.inject({
      method: "POST",
      url: `/disputes/${disputeId}/evidence`,
      payload: body.payload,
      headers: body.headers,
      cookies: { sid: cookies.capA },
    });
    expect(wrong.statusCode).toBe(400);
  });

  it("refuse l'envoi d'un tiers (404), d'un simple membre (403), sur un litige clos (409)", async () => {
    const { disputeId } = await disputed();
    expect((await upload(disputeId, makePng(), "capC")).statusCode).toBe(404);
    expect((await upload(disputeId, makePng(), "memA")).statusCode).toBe(403);
    await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "REPLAY",
      note: "Rejouer.",
    });
    expect((await upload(disputeId, makePng())).statusCode).toBe(409);
    expect(storage.objects.size).toBe(0);
  });

  it("liens : https seulement, 3 par camp, jamais suivis (aucun accès réseau)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Réseau interdit dans ce test.");
    });
    const connectSpy = vi.spyOn(net.Socket.prototype, "connect").mockImplementation(() => {
      throw new Error("Réseau interdit dans ce test.");
    });
    const { disputeId } = await disputed();
    const link = (url: string, who: Who = "capA") =>
      request("POST", `/disputes/${disputeId}/evidence-links`, { url }, who);
    expect((await link("http://video.exemple.test/clip")).statusCode).toBe(400);
    expect((await link("javascript:alert(1)")).statusCode).toBe(400);
    expect((await link("https://user:pass@video.exemple.test/")).statusCode).toBe(400);
    for (let i = 0; i < 3; i++) {
      expect((await link(`https://video.exemple.test/clip/${i}`)).statusCode).toBe(201);
    }
    expect((await link("https://video.exemple.test/clip/4")).json().code).toBe("too_many_links");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
    const audit = JSON.stringify(auditOf("dispute.evidence.added"));
    expect(audit).not.toContain("video.exemple.test");
  });

  it("lecture : en-têtes de sécurité, réservée aux camps et à l'administrateur", async () => {
    const { disputeId } = await disputed();
    const evidenceId = (await upload(disputeId, makePng({ metadata: true }))).json().evidence[0].id;
    const url = `/disputes/${disputeId}/evidence/${evidenceId}`;
    const res = await request("GET", url, undefined, "capB");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-disposition"]).toMatch(
      /^attachment; filename="preuve-[\w-]+\.png"$/,
    );
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.rawPayload.toString("latin1")).not.toContain(FAKE_METADATA);
    expect((await request("GET", url, undefined, "admin")).statusCode).toBe(200);
    expect((await request("GET", url, undefined, "capC")).statusCode).toBe(404);
    expect((await request("GET", url, undefined, "outsider")).statusCode).toBe(404);
    expect((await request("GET", url, undefined, null)).statusCode).toBe(401);
    // Aucune route n'expose la clé de stockage
    const detail = JSON.stringify((await request("GET", `/disputes/${disputeId}`)).json());
    expect(detail).not.toContain(store.state.evidence[0]!.storageKey!);
  });

  it("retrait de ma preuve avant la décision ; refus pour l'autre camp et après", async () => {
    const { disputeId } = await disputed();
    const first = (await upload(disputeId, makePng())).json().evidence[0].id;
    const second = (await upload(disputeId, makePng({ width: 3 }))).json().evidence[1].id;
    const del = (id: string, who: Who) =>
      request("DELETE", `/disputes/${disputeId}/evidence/${id}`, undefined, who);
    expect((await del(first, "capB")).json()).toMatchObject({ code: "not_owner" });
    expect((await del(first, "capA")).statusCode).toBe(200);
    expect(storage.objects.size).toBe(1);
    expect(auditOf("dispute.evidence.removed")).toHaveLength(1);
    await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "REPLAY",
      note: "Rejouer.",
    });
    expect((await del(second, "capA")).json()).toMatchObject({ code: "dispute_closed" });
    expect(storage.objects.size).toBe(1);
  });

  it("limitation de débit sur les ajouts (429)", async () => {
    const { disputeId } = await disputed();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await request(
        "POST",
        `/disputes/${disputeId}/evidence-links`,
        { url: `https://video.exemple.test/${i}` },
        "capA",
      );
      codes.push(res.statusCode);
    }
    expect(codes.at(-1)).toBe(429);
  });
});

describe("décision de l'administrateur (critère 3)", () => {
  it("ACCEPT_DECLARATION : résultat du camp retenu, arbre, référence du litige, audit", async () => {
    const { stageId, matchId, disputeId, b } = await disputed();
    const res = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "ACCEPT_DECLARATION",
      teamId: b,
      note: "Capture vérifiée : victoire de l'équipe B.",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: "resolved",
      decision: "ACCEPT_DECLARATION",
      decidedTeamId: b,
      resolutionNote: "Capture vérifiée : victoire de l'équipe B.",
    });
    const events = eventsOf(matchId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "ENTERED", actorId: ids.admin });
    expect((events[0]!.payload as { disputeId: string }).disputeId).toBe(disputeId);
    expect(res.json().resultEventId).toBe(events[0]!.id);
    const view = (await request("GET", `/stages/${stageId}/matches`)).json<StageMatchesView>();
    expect(view.matches.find((m) => m.id === matchId)).toMatchObject({ winnerId: b });
    const audit = auditOf("dispute.resolved");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: ids.admin, target: `dispute:${disputeId}` });
    expect(JSON.stringify(audit)).not.toContain("Capture vérifiée");
    expect(store.state.declarations.every((d) => d.status === "superseded")).toBe(true);
  });

  it("SET_RESULT : mêmes règles que #35 (400 sans rien écrire), puis enregistré", async () => {
    const { matchId, disputeId, a } = await disputed(3);
    const bad = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "SET_RESULT",
      games: [{ scores: [2, 0], stats: {} }],
      note: "Lu sur la rediffusion.",
    });
    expect(bad.statusCode).toBe(400);
    expect(disputes()[0]!.status).toBe("open");
    const ok = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "SET_RESULT",
      games: [game(0), game(1), game(0)],
      note: "Lu sur la rediffusion.",
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const payload = eventsOf(matchId)[0]!.payload as { winnerId: string; gamesWon: number[] };
    expect(payload).toMatchObject({ winnerId: a, gamesWon: [2, 1] });
  });

  it("FORFEIT : chemin de #45, avec la référence du litige", async () => {
    const { matchId, disputeId, a, b } = await disputed();
    const res = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "FORFEIT",
      forfeitingTeamId: b,
      note: "Absent au rappel.",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(repo.state.matches.find((m) => m.id === matchId)!.status).toBe("forfeit");
    expect(eventsOf(matchId)[0]!.payload).toMatchObject({
      outcome: "forfeit",
      forfeitingId: b,
      winnerId: a,
      disputeId,
    });
    expect(auditOf("match.forfeit")).toHaveLength(1);
    expect(JSON.stringify(eventsOf(matchId))).not.toContain("Absent au rappel");
  });

  it("REPLAY : déclarations archivées, le match se redéclare et se confirme", async () => {
    const { matchId, disputeId } = await disputed();
    const res = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "REPLAY",
      note: "Coupure du serveur.",
    });
    expect(res.statusCode).toBe(200);
    expect(store.state.declarations.map((d) => d.status)).toEqual(["archived", "archived"]);
    expect(repo.state.matches.find((m) => m.id === matchId)!.status).toBe("live");
    expect(eventsOf(matchId)).toHaveLength(0);
    await declare(matchId, "capA", [game(1)]);
    expect((await declare(matchId, "capB", [game(1)])).json().state).toBe("confirmed");
    expect(eventsOf(matchId)).toHaveLength(1);
  });

  it("note obligatoire, décision connue ; réservé aux administrateurs", async () => {
    const { disputeId, a } = await disputed();
    const url = `/disputes/${disputeId}/resolve`;
    expect((await request("POST", url, { decision: "REPLAY" })).statusCode).toBe(400);
    expect((await request("POST", url, { decision: "REPLAY", note: "   " })).statusCode).toBe(400);
    expect((await request("POST", url, { decision: "ANNULER", note: "x" })).statusCode).toBe(400);
    const body = { decision: "ACCEPT_DECLARATION", teamId: a, note: "x" };
    expect((await request("POST", url, body, "capA")).statusCode).toBe(403);
    expect((await request("POST", url, body, null)).statusCode).toBe(401);
    expect(disputes()[0]!.status).toBe("open");
  });

  it("atomicité : une panne à mi-parcours n'écrit rien", async () => {
    const { matchId, disputeId, a } = await disputed();
    const auditBefore = t.prisma.auditRows.length;
    store.failOnResultEventLink = true;
    const res = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "ACCEPT_DECLARATION",
      teamId: a,
      note: "x",
    });
    expect(res.statusCode).toBe(500);
    expect(disputes()[0]!.status).toBe("open");
    expect(eventsOf(matchId)).toHaveLength(0);
    expect(store.state.declarations.every((d) => d.status === "active")).toBe(true);
    expect(t.prisma.auditRows.length).toBe(auditBefore);
    store.failOnResultEventLink = false;
    expect(
      (
        await request("POST", `/disputes/${disputeId}/resolve`, {
          decision: "ACCEPT_DECLARATION",
          teamId: a,
          note: "x",
        })
      ).statusCode,
    ).toBe(200);
  });

  it("double appel : la même décision est idempotente, une autre est refusée (409)", async () => {
    const { matchId, disputeId, a } = await disputed();
    const body = { decision: "ACCEPT_DECLARATION", teamId: a, note: "Vérifié." };
    expect((await request("POST", `/disputes/${disputeId}/resolve`, body)).statusCode).toBe(200);
    const again = await request("POST", `/disputes/${disputeId}/resolve`, body);
    expect(again.statusCode).toBe(200);
    expect(again.json().alreadyApplied).toBe(true);
    const other = await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "REPLAY",
      note: "x",
    });
    expect(other.json()).toMatchObject({ statusCode: 409, code: "dispute_closed" });
    expect(eventsOf(matchId)).toHaveLength(1);
    expect(auditOf("dispute.resolved")).toHaveLength(1);
  });

  it("saisie directe par #35 pendant une déclaration : déclarations clôturées, réponse inchangée", async () => {
    const { matchId } = await started();
    await declare(matchId, "capA");
    const res = await request("POST", `/matches/${matchId}/result`, { games: [game(1)] });
    expect(res.statusCode).toBe(201);
    expect(Object.keys(res.json()).sort()).toEqual(["match", "updated"]);
    expect(store.state.declarations[0]!.status).toBe("superseded");
    expect(auditOf("result.declaration.superseded")).toHaveLength(1);
    expect(eventsOf(matchId)[0]!.type).toBe("ENTERED");
  });

  it("saisie directe par #35 pendant un litige : litige SUPERSEDED, preuves programmées", async () => {
    const { matchId, disputeId } = await disputed();
    await upload(disputeId, makePng());
    const res = await request("POST", `/matches/${matchId}/result`, { games: [game(0)] });
    expect(res.statusCode).toBe(201);
    expect(disputes()[0]).toMatchObject({ status: "superseded", resolvedById: ids.admin });
    expect(auditOf("dispute.superseded")).toHaveLength(1);
    expect(store.state.evidence[0]!.expiresAt!.getTime()).toBe(clock.now().getTime() + 90 * DAY);
    expect((await contest(matchId, "capA")).json()).toMatchObject({ code: "already_decided" });
  });

  it("journal : chaque action tracée, sans pseudo, texte libre ni nom de fichier", async () => {
    const { matchId, disputeId, a } = await disputed();
    await request(
      "POST",
      `/disputes/${disputeId}/statements`,
      { text: "Texte-libre-secret" },
      "capA",
    );
    await upload(disputeId, makePng(), "capA", "nom-de-fichier-secret.png");
    await request(
      "POST",
      `/disputes/${disputeId}/evidence-links`,
      { url: "https://lien-secret.exemple.test/" },
      "capB",
    );
    await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "ACCEPT_DECLARATION",
      teamId: a,
      note: "Note-secrete",
    });
    const actions = new Set(t.prisma.auditRows.map((r) => r.action));
    for (const action of [
      "result.declared",
      "dispute.opened",
      "dispute.statement.added",
      "dispute.evidence.added",
      "dispute.resolved",
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const all = JSON.stringify(t.prisma.auditRows);
    for (const secret of [
      "Pseudo-",
      "Texte-libre-secret",
      "nom-de-fichier",
      "lien-secret",
      "Note-secrete",
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(all).toContain(matchId);
  });
});

describe("files de l'administrateur", () => {
  it("litiges filtrés par statut, avec leur âge", async () => {
    const { tournamentId, disputeId } = await disputed();
    clock.advance(15 * 60 * 1000);
    const open = await request("GET", `/tournaments/${tournamentId}/disputes?status=open`);
    expect(open.statusCode).toBe(200);
    expect(open.json()).toEqual([
      expect.objectContaining({
        id: disputeId,
        status: "open",
        ageSeconds: 900,
        differenceCount: 3,
      }),
    ]);
    expect(
      (await request("GET", `/tournaments/${tournamentId}/disputes?status=resolved`)).json(),
    ).toEqual([]);
    expect(
      (await request("GET", `/tournaments/${tournamentId}/disputes?status=autre`)).statusCode,
    ).toBe(400);
    expect(
      (await request("GET", `/tournaments/${tournamentId}/disputes`, undefined, "capA")).statusCode,
    ).toBe(403);
    expect((await request("GET", `/tournaments/inconnu/disputes`)).statusCode).toBe(404);
  });
});

describe("conservation des preuves", () => {
  const scheduler = () => t.app.get<MemorySyncScheduler>(EVIDENCE_SCHEDULER, { strict: false });

  it("la tâche est planifiée au démarrage (reprise après redémarrage)", () => {
    expect(scheduler().jobs.has(RETENTION_JOB)).toBe(true);
  });

  it("supprime fichier et ligne après la durée de conservation, idempotente", async () => {
    const { disputeId, a } = await disputed();
    await upload(disputeId, makePng());
    await request(
      "POST",
      `/disputes/${disputeId}/evidence-links`,
      { url: "https://exemple.test/x" },
      "capA",
    );
    await request("POST", `/disputes/${disputeId}/resolve`, {
      decision: "ACCEPT_DECLARATION",
      teamId: a,
      note: "x",
    });
    clock.advance(89 * DAY);
    await scheduler().tick();
    expect(store.state.evidence).toHaveLength(2);
    clock.advance(2 * DAY);
    await scheduler().tick();
    expect(store.state.evidence).toHaveLength(0);
    expect(storage.objects.size).toBe(0);
    expect(auditOf("dispute.evidence.expired")).toHaveLength(2);
    clock.advance(DAY);
    await scheduler().tick();
    expect(auditOf("dispute.evidence.expired")).toHaveLength(2);
  });

  it("supprime les fichiers orphelins anciens, garde un envoi récent ; aussi après une purge", async () => {
    await storage.put("00000000-0000-4000-8000-000000000001", makePng());
    clock.advance(2 * 3600 * 1000);
    await storage.put("00000000-0000-4000-8000-000000000002", makePng());
    await t.app.get(TournamentPurgeListeners).notify("tournoi-purge");
    expect([...storage.objects.keys()]).toEqual(["00000000-0000-4000-8000-000000000002"]);
    clock.advance(2 * 3600 * 1000);
    await scheduler().tick();
    expect(storage.objects.size).toBe(0);
  });
});

describe("contrat OpenAPI", () => {
  it("contient toutes les routes, leurs codes et le multipart", () => {
    const doc = createOpenApiDocument(t.app);
    const routes: [string, "get" | "put" | "post" | "delete"][] = [
      ["/matches/{id}/result-declaration", "put"],
      ["/matches/{id}/result-declaration", "get"],
      ["/matches/{id}/result-declaration", "delete"],
      ["/matches/{id}/result-declaration/confirm", "post"],
      ["/matches/{id}/result-declaration/contest", "post"],
      ["/matches/{id}/result-declaration/status", "get"],
      ["/disputes/{id}", "get"],
      ["/disputes/{id}/statements", "post"],
      ["/disputes/{id}/evidence", "post"],
      ["/disputes/{id}/evidence-links", "post"],
      ["/disputes/{id}/evidence/{evidenceId}", "get"],
      ["/disputes/{id}/evidence/{evidenceId}", "delete"],
      ["/disputes/{id}/resolve", "post"],
      ["/tournaments/{id}/disputes", "get"],
      ["/tournaments/{id}/result-declarations/pending", "get"],
    ];
    for (const [path, method] of routes) {
      expect(doc.paths[path]?.[method], `${method} ${path}`).toBeDefined();
    }
    const uploadOp = doc.paths["/disputes/{id}/evidence"]!.post!;
    for (const code of ["201", "400", "401", "403", "404", "409", "413", "415", "429"]) {
      expect(uploadOp.responses[code], code).toBeDefined();
    }
    expect(Object.keys(uploadOp.requestBody as object)).toContain("content");
    expect(JSON.stringify(uploadOp.requestBody)).toContain("multipart/form-data");
  });
});

describe("décision d'un litige : cas refusés", () => {
  const resolve = (disputeId: string, body: object) =>
    request("POST", `/disputes/${disputeId}/resolve`, body);

  it("litige inconnu, équipe étrangère, équipe sans déclaration, forfait d'une équipe étrangère", async () => {
    expect((await resolve("inconnu", { decision: "REPLAY", note: "x" })).statusCode).toBe(404);
    expect(
      (await request("GET", "/tournaments/inconnu/result-declarations/pending")).statusCode,
    ).toBe(404);
    const { disputeId, tournamentId, a, b } = await disputed();
    const other = repo.teams.find(
      (x) => x.tournamentId === tournamentId && x.id !== a && x.id !== b,
    )!.id;
    const codeOf = async (body: object) => (await resolve(disputeId, body)).json().code;
    expect(await codeOf({ decision: "ACCEPT_DECLARATION", teamId: other, note: "x" })).toBe(
      "unknown_team",
    );
    expect(await codeOf({ decision: "FORFEIT", forfeitingTeamId: other, note: "x" })).toBe(
      "unknown_team",
    );
  });

  it("équipe du match sans déclaration ; décision rejouée sur un litige clos", async () => {
    const s = await started();
    expect((await declare(s.matchId, "capA")).statusCode).toBe(200);
    const contested = await contest(s.matchId, "capB", { statement: "Score faux." });
    expect(contested.statusCode, contested.body).toBe(200);
    const disputeId = contested.json().dispute.id as string;
    const noDecl = await resolve(disputeId, {
      decision: "ACCEPT_DECLARATION",
      teamId: s.b,
      note: "x",
    });
    expect(noDecl.json().code).toBe("no_declaration");
    const decision = { decision: "ACCEPT_DECLARATION", teamId: s.a, note: "x" };
    expect((await resolve(disputeId, decision)).statusCode).toBe(200);
    expect((await resolve(disputeId, decision)).json()).toMatchObject({ alreadyApplied: true });
    expect((await resolve(disputeId, { decision: "REPLAY", note: "x" })).json().code).toBe(
      "dispute_closed",
    );
  });

  it("l'administrateur ne s'exprime pas au nom d'un camp", async () => {
    const { disputeId } = await disputed();
    const res = await request("POST", `/disputes/${disputeId}/statements`, { text: "Avis" });
    expect(res.statusCode).toBe(403);
  });
});

describe("preuves : cas restants", () => {
  it("preuve inconnue (404) ; un lien ne se télécharge pas (404) ; retrait d'une preuve inconnue", async () => {
    const { disputeId } = await disputed();
    const url = (id: string) => `/disputes/${disputeId}/evidence/${id}`;
    expect((await request("GET", url("inconnue"))).statusCode).toBe(404);
    expect((await request("DELETE", url("inconnue"), undefined, "capA")).statusCode).toBe(404);
    const link = await request(
      "POST",
      `/disputes/${disputeId}/evidence-links`,
      { url: "https://exemple.test/video" },
      "capA",
    );
    expect(link.statusCode, link.body).toBe(201);
    expect((await request("GET", url(link.json().id))).statusCode).toBe(404);
  });
});
