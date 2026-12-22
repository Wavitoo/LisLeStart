/**
 * Routes des connecteurs et import start.gg de bout en bout (#56) : API complète (gardes,
 * validation, OpenAPI) sur le faux transport de #58 et des dépôts en mémoire. 100 % hors ligne,
 * temps virtuel, faux jeton généré à l'exécution.
 */
import fs, { readFileSync, readdirSync, statSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import { validateMatchGameStats } from "@lislestart/engine";
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../../src/app.setup";
import { hashPassword } from "../../src/auth/password";
import { Clock } from "../../src/common/clock";
import { SecretToken, STARTGG_CONFIG, type StartggConfig } from "../../src/config";
import { ConnectorRegistry } from "../../src/connectors/connector.registry";
import type { ImportedTournament, TournamentConnector } from "../../src/connectors/connector.types";
import { STARTGG_RUNTIME, type StartggRuntime } from "../../src/connectors/connectors.module";
import { ImportRepository } from "../../src/connectors/import/import.repository";
import { MatchStartRepository } from "../../src/matches/match-start.repository";
import { MatchesRepository } from "../../src/matches/matches.repository";
import { StageRecomputeService } from "../../src/matches/stage-recompute.service";
import { MatchPredictionsRepository } from "../../src/predictions/match-predictions.repository";
import { MemoryMatchPredictionsRepository } from "../memory-match-predictions";
import { MemoryMatchStartRepository } from "../memory-match-start";
import { MemoryMatchesRepository } from "../memory-matches";
import { FakeClock, FakeStartggTransport, simulate } from "../startgg/fake-transport";
import { useNoNetwork } from "../startgg/no-network";
import { createTestApp, type TestApp } from "../support";
import {
  EVENT_REFERENCE,
  FakeSleeper,
  FIXTURE_PAGE_SIZES,
  fakeToken,
  TransformingTransport,
} from "./helpers";
import { MemoryImportRepository } from "./memory-import";

useNoNetwork();

/** Horloge du serveur fixée par le test. */
class TestClock extends Clock {
  time = new Date("2026-12-14T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

const URL = `https://www.start.gg/${EVENT_REFERENCE}`;
const NAMES = Array.from({ length: 8 }, (_, i) => `Joueur ${i + 1}`);

let t: TestApp;
let repo: MemoryMatchesRepository;
let imports: MemoryImportRepository;
let clock: TestClock;
let fake: FakeStartggTransport;
let transport: TransformingTransport;
let sleeper: FakeSleeper;
let token: string;
let cookies: Record<Role, string>;
/** Toutes les réponses HTTP du test (corps et en-têtes), pour chercher une fuite du jeton. */
let responses: string[];

async function boot(config: StartggConfig) {
  repo = new MemoryMatchesRepository();
  imports = new MemoryImportRepository(repo);
  clock = new TestClock();
  const fakeClock = new FakeClock();
  sleeper = new FakeSleeper(fakeClock);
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
    [Clock, clock],
    [STARTGG_CONFIG, config],
    [STARTGG_RUNTIME, runtime],
  ]);
  repo.auditSink = t.prisma;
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
  responses = [];
}

beforeEach(async () => {
  token = fakeToken();
  await boot({ token: new SecretToken(token) });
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

const doImport = (reference = EVENT_REFERENCE) =>
  request("POST", "/connectors/startgg/import", { reference });

async function imported() {
  const res = await doImport();
  expect(res.statusCode).toBe(201);
  const body = res.json() as { tournamentId: string };
  const stage = [...repo.stages.values()].find((s) => s.tournamentId === body.tournamentId)!;
  return { body: res.json(), tournamentId: body.tournamentId, stageId: stage.id };
}

const matchesOf = (stageId: string) => repo.state.matches.filter((m) => m.stageId === stageId);
const ROUTES: [string, string][] = [
  ["GET", "/connectors"],
  ["GET", "/connectors/startgg/search?name=Exemple"],
  ["POST", "/connectors/startgg/resolve"],
  ["POST", "/connectors/startgg/import"],
  ["GET", "/imported-tournaments/x"],
  ["DELETE", "/imported-tournaments/x"],
  ["POST", "/imported-tournaments/x/teams/y/anonymize"],
];

describe("permissions", () => {
  it.each(ROUTES)(
    "401 sans session, 403 pour un joueur ou un spectateur : %s %s",
    async (m, url) => {
      const method = m as "GET" | "POST" | "DELETE";
      expect((await request(method, url, {}, null)).statusCode).toBe(401);
      expect((await request(method, url, {}, "player")).statusCode).toBe(403);
      expect((await request(method, url, {}, "spectator")).statusCode).toBe(403);
      expect(fake.calls).toEqual([]);
    },
  );
});

describe("configuration et secrets", () => {
  it("liste les connecteurs sans jamais révéler le jeton", async () => {
    const res = await request("GET", "/connectors");
    expect(res.json()).toEqual([
      { id: "startgg", label: "start.gg", homepage: "https://www.start.gg", configured: true },
    ]);
  });

  it("le jeton n'apparaît dans aucune réponse, aucune erreur, aucun journal", async () => {
    const logged: string[] = [];
    for (const level of ["log", "warn", "error", "debug", "verbose", "fatal"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
      vi.spyOn(Logger, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    for (const level of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    fake.queue("SearchTournaments", simulate.unauthorized(), simulate.graphqlError());
    fake.queue("TournamentBySlug", simulate.rateLimited(1), simulate.malformed("pas du JSON"));
    expect((await request("GET", "/connectors/startgg/search?name=Exemple")).statusCode).toBe(502);
    expect((await request("GET", "/connectors/startgg/search?name=Exemple")).statusCode).toBe(502);
    expect((await request("POST", "/connectors/startgg/resolve", { url: URL })).statusCode).toBe(
      502,
    );
    await imported();
    await doImport();
    await request("GET", "/connectors");
    expect(logged.length).toBeGreaterThan(0); // les refus sont bien journalisés…
    const everything = [...responses, ...logged, JSON.stringify(t.prisma.auditRows)].join("\n");
    expect(everything).not.toContain(token); // … sans le jeton
    expect(JSON.stringify(new SecretToken(token))).not.toContain(token);
    expect(String(new SecretToken(token))).not.toContain(token);
  });

  it("le fichier .env.example ne contient aucune valeur pour STARTGG_API_TOKEN", () => {
    const example = readFileSync(join(__dirname, "../../../../.env.example"), "utf8");
    const line = example.split("\n").find((l) => l.startsWith("STARTGG_API_TOKEN"));
    expect(line).toBe("STARTGG_API_TOKEN=");
  });

  describe("sans jeton", () => {
    beforeEach(async () => {
      await t.app.close();
      await boot({ token: null });
    });

    it("503 en français sur la recherche, l'aperçu et l'import ; aucune requête", async () => {
      for (const res of [
        await request("GET", "/connectors/startgg/search?name=Exemple"),
        await request("POST", "/connectors/startgg/resolve", { url: URL }),
        await doImport(),
      ]) {
        expect(res.statusCode).toBe(503);
        expect(res.json().message).toMatch(/n'est pas configuré.*jeton absent/);
      }
      expect(fake.calls).toEqual([]);
    });

    it("les autres routes fonctionnent normalement", async () => {
      expect((await request("GET", "/connectors")).json()[0].configured).toBe(false);
      expect((await request("GET", "/health", undefined, null)).statusCode).toBe(200);
      expect((await request("GET", "/imported-tournaments/inconnu")).statusCode).toBe(404);
    });
  });
});

describe("recherche par nom", () => {
  const search = (query: string) => request("GET", `/connectors/startgg/search?${query}`);

  it("résultats paginés : nom, dates, participants, lien public, référence", async () => {
    const res = await search("name=Exemple");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ page: 1, perPage: 10 });
    expect(body.results.length).toBe(2);
    for (const r of body.results) {
      expect(r.reference).toMatch(/^tournament\//);
      expect(r.url).toBe(`https://www.start.gg/${r.reference}`);
      expect(Object.keys(r).sort()).toEqual(
        ["endsAt", "name", "participants", "reference", "startsAt", "url"].sort(),
      );
    }
  });

  it("requête nettoyée : Unicode normalisé, caractères de contrôle et espaces retirés", async () => {
    expect((await search(`name=${encodeURIComponent("  Exemple​\u0007 ")}`)).statusCode).toBe(200);
    expect(fake.calls[0]!.variables).toEqual({ name: "Exemple", page: 1, perPage: 10 });
  });

  it.each([
    ["nom absent", ""],
    ["nom trop court", "name=a"],
    ["nom trop long", `name=${"x".repeat(61)}`],
    ["page nulle", "name=Exemple&page=0"],
    ["page non entière", "name=Exemple&page=deux"],
    ["page trop grande", "name=Exemple&page=51"],
  ])("400 en français : %s", async (_, query) => {
    const res = await search(query);
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].message).toMatch(/[àéèç]|entre|page/);
    expect(fake.calls).toEqual([]);
  });

  it("page vide et pagination", async () => {
    transport.intercept = (req) =>
      req.operationName === "SearchTournaments" && req.variables.page === 2
        ? {
            status: 200,
            headers: {},
            body: {
              data: {
                tournaments: {
                  pageInfo: { total: 2, totalPages: 1, page: 2, perPage: 10 },
                  nodes: [],
                },
              },
            },
            latencyMs: 0,
          }
        : null;
    const res = await search("name=Exemple&page=2");
    expect(res.json()).toMatchObject({ page: 2, total: 2, totalPages: 1, results: [] });
    expect(transport.requests[0]!.variables).toMatchObject({ page: 2 });
  });

  it("limite dépassée puis succès (attente virtuelle)", async () => {
    fake.queue("SearchTournaments", simulate.rateLimited(3));
    const res = await search("name=Exemple");
    expect(res.statusCode).toBe(200);
    expect(sleeper.waits).toEqual([3_000]);
  });

  it.each([
    ["jeton refusé", simulate.unauthorized(), /jeton/],
    ["erreur GraphQL", simulate.graphqlError(), /erreur/],
    ["réponse mal formée", simulate.malformed("<html>pas du JSON</html>"), /illisible/],
  ])("%s : 502 sans aucune valeur sensible", async (_, failure, message) => {
    fake.queue("SearchTournaments", failure);
    const res = await search("name=Exemple");
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toMatch(message);
    expect(res.body).not.toContain(token);
    expect(res.body).not.toMatch(/Invalid authentication|Cannot query|html/);
  });

  it("AUCUNE écriture en base ni dans un fichier pendant une recherche", async () => {
    const spies = [
      vi.spyOn(fs, "writeFileSync"),
      vi.spyOn(fs, "appendFileSync"),
      vi.spyOn(fs, "createWriteStream"),
      vi.spyOn(fsp, "writeFile"),
      vi.spyOn(fsp, "appendFile"),
    ];
    syncBuiltinESMExports();
    const before = JSON.stringify(repo.state);
    await search("name=Exemple");
    expect(JSON.stringify(repo.state)).toBe(before);
    expect(imports.tournaments.size).toBe(0);
    expect(imports.games.size).toBe(0);
    expect(t.prisma.auditRows).toEqual([]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });
});

describe("aperçu par URL ou référence (rien n'est écrit)", () => {
  it("URL d'un événement : tournoi, événements et détail de l'événement visé", async () => {
    const res = await request("POST", "/connectors/startgg/resolve", { url: URL });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.tournament).toMatchObject({
      name: "Tournoi Exemple",
      reference: "tournament/tournoi-exemple",
    });
    expect(body.events).toHaveLength(3);
    expect(body.selected).toMatchObject({
      event: { reference: EVENT_REFERENCE, externalId: "10", game: "Jeu Exemple", participants: 8 },
      phases: 1,
      supportedPhases: [{ name: "Tableau final", format: "double_elimination" }],
      unsupportedPhases: [],
      alreadyImportedTournamentId: null,
    });
    expect(fake.calls.map((c) => c.operationName)).toEqual(["TournamentBySlug", "EventPhases"]);
    expect(imports.tournaments.size).toBe(0);
    expect(t.prisma.auditRows).toEqual([]);
  });

  it("URL d'un tournoi à plusieurs événements : l'administrateur choisit", async () => {
    const res = await request("POST", "/connectors/startgg/resolve", {
      reference: "tournament/tournoi-exemple",
    });
    expect(res.json().selected).toBeNull();
    expect(res.json().warnings.map((w: { code: string }) => w.code)).toContain("choose_event");
  });

  it("signale un événement déjà importé", async () => {
    const { tournamentId } = await imported();
    const res = await request("POST", "/connectors/startgg/resolve", { url: URL });
    expect(res.json().selected.alreadyImportedTournamentId).toBe(tournamentId);
  });

  it.each([
    [{}, /soit un lien/],
    [{ url: URL, reference: EVENT_REFERENCE }, /soit un lien/],
    [{ url: "https://start.gg.example.com/tournament/x" }, /start\.gg/],
    [{ url: "javascript:alert(1)" }, /http/],
  ])("400 en français : %j", async (body, message) => {
    const res = await request("POST", "/connectors/startgg/resolve", body);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(message);
  });

  it("404 : tournoi introuvable, événement introuvable, connecteur inconnu", async () => {
    expect(
      (
        await request("POST", "/connectors/startgg/resolve", {
          reference: "tournament/tournoi-inexistant",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request("POST", "/connectors/startgg/resolve", {
          reference: "tournament/tournoi-exemple/event/absent",
        })
      ).statusCode,
    ).toBe(404);
    expect((await request("POST", "/connectors/inconnu/resolve", { url: URL })).statusCode).toBe(
      404,
    );
  });
});

describe("import d'un événement", () => {
  it("crée le tournoi en lecture seule avec phases, équipes, matchs, manches et résultats", async () => {
    const { body, tournamentId, stageId } = await imported();
    expect(body).toMatchObject({
      tournamentId,
      source: "startgg",
      sourceUrl: URL,
      attribution: "Données provenant de start.gg",
      counts: { stages: 1, participants: 8, matches: 14, games: 38, results: 14 },
    });
    const row = imports.tournaments.get(tournamentId)!;
    expect(row).toMatchObject({
      source: "STARTGG",
      externalId: "10",
      sourceSlug: EVENT_REFERENCE,
      readOnly: true,
      isPublic: true,
      capacity: 8,
      location: "ONSITE",
      teamSize: 1,
      name: "Tournoi Exemple – Simple 1c1",
    });
    expect(repo.stages.get(stageId)).toMatchObject({ format: "double_elimination", order: 1 });

    // Équipes : noms tels que reçus et têtes de série ; aucun utilisateur ni membre
    const teams = repo.teams.filter((x) => x.tournamentId === tournamentId);
    expect(teams.map((x) => [x.name, x.seed])).toEqual(NAMES.map((n, i) => [n, i + 1]));
    expect(t.users.users).toHaveLength(3);
    expect(repo.members).toEqual([]);

    // Matchs : tous terminés, fermés aux pronostics (heure du serveur faute de date à la source)
    const matches = matchesOf(stageId);
    expect(matches).toHaveLength(14);
    expect(matches.every((m) => m.status === "done")).toBe(true);
    expect(matches.every((m) => m.startedAt?.getTime() === clock.time.getTime())).toBe(true);
    expect(matches.reduce((n, m) => n + m.games.length, 0)).toBe(38);
    const first = matches.find((m) => imports.matchExternal.get(m.id) === "2001")!;
    expect(first.slots.map((s) => s.score)).toEqual([2, 0]);
    expect(first.games[0]!.stats).toEqual({
      personnage_1: "Personnage Alpha",
      personnage_2: "Personnage Delta",
      carte: "Carte Nord",
    });

    // Événements de résultat : IMPORTED / STARTGG, acteur = l'admin, charge utile normalisée
    expect(repo.state.events).toHaveLength(14);
    for (const e of repo.state.events) {
      expect(e).toMatchObject({ type: "IMPORTED", source: "STARTGG", createdAt: clock.time });
      expect(e.actorId).toBe(t.users.users.find((u) => u.role === "admin")!.id);
      expect(Object.keys(e.payload as object).sort()).toEqual([
        "games",
        "gamesWon",
        "participants",
        "winnerId",
      ]);
    }
    expect(NAMES.some((n) => JSON.stringify(repo.state.events).includes(`"${n}"`))).toBe(false);
  });

  it("jeu créé avec ses statistiques CHOICE ; manches validables par ces définitions", async () => {
    const { stageId } = await imported();
    const [game] = [...imports.games.values()];
    expect(game!.name).toBe("Jeu Exemple");
    const defs = repo.statistics.get(game!.id)!;
    expect(defs.map((d) => [d.key, d.kind, d.choices.length])).toEqual([
      ["personnage_1", "CHOICE", 4],
      ["personnage_2", "CHOICE", 4],
      ["carte", "CHOICE", 3],
    ]);
    for (const m of matchesOf(stageId)) {
      for (const g of m.games) expect(validateMatchGameStats(defs, g.stats, [])).toEqual([]);
    }
  });

  it("connecteur tiers sans plafond : le service refuse trop d'inscrits ou de sets (413)", async () => {
    const { DEFAULT_IMPORT_LIMITS } = await import("../../src/connectors/import.limits");
    const base: ImportedTournament = {
      source: "FILE_IMPORT",
      externalId: "gros-1",
      sourceSlug: null,
      tournamentName: "Gros tournoi",
      eventName: "Gros",
      game: { name: "Jeu Gros", characters: [], maps: [] },
      startsAt: null,
      endsAt: null,
      location: null,
      teamSize: 1,
      participants: [],
      standings: [],
      warnings: [],
      stages: [],
    };
    const register = (id: string, event: ImportedTournament) =>
      t.app.get(ConnectorRegistry).register({
        id,
        label: id,
        source: "FILE_IMPORT",
        homepage: "https://example.test",
        isConfigured: () => true,
        search: async () => ({ page: 1, perPage: 10, total: 0, totalPages: 0, results: [] }),
        resolve: async () => {
          throw new Error("non utilisé");
        },
        fetchEvent: async () => structuredClone(event),
        sourceUrl: () => null,
      });
    register("trop-inscrits", {
      ...base,
      participants: Array.from({ length: DEFAULT_IMPORT_LIMITS.maxParticipants + 1 }, (_, i) => ({
        externalId: `p${i}`,
        name: `P${i}`,
        seed: i + 1,
      })),
    });
    const many = await request("POST", "/connectors/trop-inscrits/import", { reference: "x" });
    expect(many.statusCode).toBe(413);
    const match: ImportedTournament["stages"][number]["matches"][number] = {
      externalId: "m",
      groupRef: "g",
      round: 1,
      number: 1,
      bracket: null,
      bestOf: 1,
      status: "scheduled",
      scheduledAt: null,
      startedAt: null,
      slots: [
        { participantRef: null, seed: null, isBye: true, from: null, fromResult: null },
        { participantRef: null, seed: null, isBye: true, from: null, fromResult: null },
      ],
      winnerRef: null,
      gamesWon: null,
      games: [],
    };
    register("trop-de-sets", {
      ...base,
      stages: [
        {
          externalId: "s",
          name: "Phase",
          order: 1,
          format: "single_elimination",
          winnersRoundCount: null,
          groups: [],
          matches: Array.from({ length: DEFAULT_IMPORT_LIMITS.maxMatches + 1 }, (_, i) => ({
            ...match,
            externalId: `m${i}`,
          })),
        },
      ],
    });
    const sets = await request("POST", "/connectors/trop-de-sets/import", { reference: "x" });
    expect(sets.statusCode).toBe(413);
    expect(imports.tournaments.size).toBe(0);
  });

  it("réutilise un jeu existant de même nom (casse ignorée)", async () => {
    imports.games.set("jeu-1", { id: "jeu-1", name: "jeu exemple" });
    await imported();
    expect([...imports.games.keys()]).toEqual(["jeu-1"]);
    expect(repo.statistics.get("jeu-1")!.map((d) => d.key)).toContain("carte");
  });

  it("audit « tournament.imported » avec des comptes, sans aucun pseudo", async () => {
    const { tournamentId } = await imported();
    const rows = t.prisma.auditRows.filter((r) => r.action === "tournament.imported");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: `tournament:${tournamentId}` });
    expect(rows[0]!.after).toMatchObject({ source: "STARTGG", externalId: "10" });
    const text = JSON.stringify(t.prisma.auditRows);
    expect(NAMES.some((n) => text.includes(n))).toBe(false);
  });

  it("déjà importé : 409 avec l'identifiant du tournoi existant", async () => {
    const { tournamentId } = await imported();
    const res = await doImport();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ tournamentId });
    expect(imports.tournaments.size).toBe(1);
  });

  it("deux imports simultanés du même événement : un seul réussit", async () => {
    const [a, b] = await Promise.all([doImport(), doImport()]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect(imports.tournaments.size).toBe(1);
    expect(repo.state.events).toHaveLength(14);
  });

  it("atomicité : une panne à mi-parcours n'écrit rien", async () => {
    imports.failOn = "createMatches";
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const res = await doImport();
    expect(res.statusCode).toBe(500);
    expect(imports.tournaments.size).toBe(0);
    expect(imports.games.size).toBe(0);
    expect(repo.stages.size).toBe(0);
    expect(repo.teams).toEqual([]);
    expect(repo.state).toEqual({ matches: [], events: [], predictions: [] });
    expect(t.prisma.auditRows).toEqual([]);
    imports.failOn = null;
    expect((await doImport()).statusCode).toBe(201);
  });

  it("taille maximale : 413 en français, avant de tout télécharger", async () => {
    transport.transforms = {
      TournamentBySlug: (body) => {
        const b = body as {
          data: { tournament: { events: { id: number; numEntrants: number }[] } };
        };
        b.data.tournament.events.find((e) => e.id === 10)!.numEntrants = 5000;
        return b;
      },
    };
    const res = await doImport();
    expect(res.statusCode).toBe(413);
    expect(res.json().message).toMatch(/trop grand.*5000 inscrits.*1024/);
    expect(fake.calls.map((c) => c.operationName)).toEqual(["TournamentBySlug"]);
  });

  it("taille maximale découverte à la pagination (total des sets) : 413", async () => {
    transport.transforms = {
      EventSets: (body) => {
        const b = body as { data: { event: { sets: { pageInfo: { total: number } } } } };
        b.data.event.sets.pageInfo.total = 9999;
        return b;
      },
    };
    expect((await doImport()).statusCode).toBe(413);
    expect(imports.tournaments.size).toBe(0);
  });

  it("disqualification et set sans détail des manches : importés et fermés aux pronostics", async () => {
    transport.transforms = {
      EventSets: (body) => {
        const b = body as { data: { event: { sets: { nodes: Record<string, unknown>[] } } } };
        for (const n of b.data.event.sets.nodes) {
          if (n.id === 2001) {
            // Le joueur de l'emplacement 2 est disqualifié (score -1), sans manche
            n.games = null;
            n.slots = (n.slots as Record<string, unknown>[]).map((slot, i) => ({
              ...slot,
              standing: { stats: { score: { value: i === 0 ? 0 : -1 } } },
            }));
          }
          if (n.id === 2003) n.games = null; // score connu, manches non détaillées
        }
        return b;
      },
    };
    const { body, stageId } = await imported();
    expect(body.counts).toMatchObject({ matches: 14, results: 14, games: 34 });
    const byExternal = (id: string) =>
      matchesOf(stageId).find((m) => imports.matchExternal.get(m.id) === id)!;
    const dq = byExternal("2001");
    expect(dq).toMatchObject({ status: "forfeit", games: [], startedAt: clock.time });
    expect(dq.slots.map((x) => x.score)).toEqual([0, 0]);
    expect(byExternal("2003")).toMatchObject({ status: "done", games: [] });
    expect(byExternal("2003").slots.map((x) => x.score)).toEqual([2, 0]);
    const res = await request(
      "PUT",
      `/matches/${dq.id}/prediction`,
      { winnerId: dq.slots[0]!.participantId },
      "spectator",
    );
    expect(res.statusCode).toBe(409);
  });

  it("référence sans événement : 400", async () => {
    const res = await doImport("tournament/tournoi-exemple");
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Choisis un événement/);
  });
});

/** Grande finale (set 2014) encore à jouer à la source, prévue dans une heure. */
function grandFinalPending(at: Date) {
  transport.transforms = {
    EventSets: (body) => {
      const b = body as { data: { event: { sets: { nodes: Record<string, unknown>[] } } } };
      const gf = b.data.event.sets.nodes.find((n) => n.id === 2014);
      if (gf) {
        Object.assign(gf, { state: 1, winnerId: null, games: null, startAt: at.getTime() / 1000 });
        gf.slots = (gf.slots as Record<string, unknown>[]).map((s) => ({ ...s, standing: null }));
      }
      return b;
    },
  };
}

describe("lecture seule et pronostics", () => {
  it("écriture de résultat, correction, génération et lancement : 409", async () => {
    const { stageId } = await imported();
    const [m] = matchesOf(stageId);
    const game = { scores: [2, 0], stats: {} };
    for (const [method, url, payload] of [
      ["POST", `/matches/${m!.id}/result`, { games: [game, game] }],
      ["POST", `/matches/${m!.id}/result/correct`, { games: [game, game], reason: "Essai" }],
      ["POST", `/stages/${stageId}/matches/generate`, {}],
      ["POST", `/matches/${m!.id}/start`, {}],
    ] as const) {
      const res = await request(method, url, payload);
      expect(res.statusCode, url).toBe(409);
      expect(res.json().message).toMatch(/import|lecture seule/);
    }
  });

  it("le recalcul manuel ne régénère jamais l'arbre importé (idempotent)", async () => {
    const { stageId } = await imported();
    const before = structuredClone(matchesOf(stageId));
    const res = await request("POST", `/stages/${stageId}/recompute`);
    expect(res.statusCode).toBe(200);
    expect(res.json().changed).toEqual([]);
    expect(matchesOf(stageId)).toEqual(before);
  });

  it("pronostic refusé sur un match terminé à la source", async () => {
    const { stageId } = await imported();
    const [m] = matchesOf(stageId);
    const res = await request(
      "PUT",
      `/matches/${m!.id}/prediction`,
      {
        winnerId: m!.slots[0]!.participantId,
      },
      "spectator",
    );
    expect(res.statusCode).toBe(409);
  });

  it("pronostic accepté avant le début d'un match importé, refusé ensuite", async () => {
    const start = new Date(clock.time.getTime() + 3_600_000);
    grandFinalPending(start);
    const { stageId } = await imported();
    const gf = matchesOf(stageId).find((m) => m.round === 8)!;
    expect(gf).toMatchObject({ status: "scheduled", startedAt: null, scheduledAt: start });
    const body = { winnerId: gf.slots[0]!.participantId, score: [3, 1] };
    expect(
      (await request("PUT", `/matches/${gf.id}/prediction`, body, "spectator")).statusCode,
    ).toBe(200);
    clock.time = new Date(start.getTime() + 1);
    const late = await request("PUT", `/matches/${gf.id}/prediction`, body, "player");
    expect(late.statusCode).toBe(409);
  });

  it("points attribués sur un résultat importé, par le recalcul habituel", async () => {
    grandFinalPending(new Date(clock.time.getTime() + 3_600_000));
    const { stageId } = await imported();
    const gf = matchesOf(stageId).find((m) => m.round === 8)!;
    const [a, b] = gf.slots.map((s) => s.participantId!) as [string, string];
    await request(
      "PUT",
      `/matches/${gf.id}/prediction`,
      { winnerId: a, score: [3, 1] },
      "spectator",
    );
    await request("PUT", `/matches/${gf.id}/prediction`, { winnerId: b }, "player");
    expect(repo.state.predictions.map((p) => p.points)).toEqual([null, null]);

    // Ce que fera la synchronisation (#57) : un événement IMPORTED, puis le même recalcul
    const recomputer = t.app.get(StageRecomputeService);
    const adminId = t.users.users.find((u) => u.role === "admin")!.id;
    await repo.transaction(async (tx) => {
      await tx.lockStage(stageId);
      await tx.createResultEvent({
        matchId: gf.id,
        actorId: adminId,
        type: "IMPORTED",
        source: "STARTGG",
        createdAt: clock.now(),
        payload: { winnerId: a, gamesWon: [3, 1], games: [], participants: [a, b] },
      });
      await recomputer.recompute(tx, stageId, "double_elimination", {
        actorId: adminId,
        eventId: null,
      });
    });
    const points = Object.fromEntries(
      repo.state.predictions.map((p) => [p.winner === a ? "juste" : "faux", p.points]),
    );
    expect(points.juste).toBeGreaterThan(0);
    expect(points.faux).toBe(0);
    expect(matchesOf(stageId).find((m) => m.id === gf.id)!.status).toBe("done");
  });
});

describe("lien vers la source et attribution", () => {
  it("phases et matchs importés : source, sourceUrl et attribution", async () => {
    const { stageId } = await imported();
    const stage = (await request("GET", `/stages/${stageId}/matches`)).json();
    expect(stage).toMatchObject({
      format: "double_elimination",
      source: "startgg",
      sourceUrl: URL,
      attribution: "Données provenant de start.gg",
      championId: expect.any(String),
    });
    expect(stage.matches).toHaveLength(14);
    const match = (await request("GET", `/matches/${stage.matches[0].id}`)).json();
    expect(match).toMatchObject({
      source: "startgg",
      sourceUrl: URL,
      attribution: expect.any(String),
    });
  });

  it("tournoi, phases et classement importés", async () => {
    const { tournamentId } = await imported();
    const res = await request("GET", `/imported-tournaments/${tournamentId}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const attribution = {
      source: "startgg",
      sourceUrl: URL,
      attribution: "Données provenant de start.gg",
    };
    expect(body).toMatchObject({ ...attribution, readOnly: true, externalId: "10" });
    expect(body.stages[0]).toMatchObject({ ...attribution, name: "Tableau final" });
    expect(body.standings).toHaveLength(8);
    expect(body.standings[0]).toMatchObject({ ...attribution, name: "Joueur 1", placement: 1 });
  });

  it("une étape interne ne reçoit aucun de ces champs (rétrocompatible)", async () => {
    repo.tournaments.set("interne", {
      id: "interne",
      gameId: "g",
      source: "internal",
      readOnly: false,
    });
    repo.stages.set("etape-interne", {
      id: "etape-interne",
      tournamentId: "interne",
      order: 1,
      format: "single_elimination",
      settings: { bestOf: 1 },
    });
    const body = (await request("GET", "/stages/etape-interne/matches")).json();
    expect(body).not.toHaveProperty("source");
    expect(body).not.toHaveProperty("attribution");
  });
});

describe("purge et anonymisation", () => {
  it("purge : supprime tout en une transaction, audit sans pseudo", async () => {
    grandFinalPending(new Date(clock.time.getTime() + 3_600_000));
    const { tournamentId, stageId } = await imported();
    const gf = matchesOf(stageId).find((m) => m.round === 8)!;
    await request(
      "PUT",
      `/matches/${gf.id}/prediction`,
      { winnerId: gf.slots[0]!.participantId },
      "spectator",
    );
    const res = await request("DELETE", `/imported-tournaments/${tournamentId}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().deleted).toEqual({
      stages: 1,
      teams: 8,
      matches: 14,
      games: 34,
      resultEvents: 13,
      predictions: 1,
      pickemQuestions: 0,
    });
    expect(imports.tournaments.size).toBe(0);
    expect(repo.stages.size).toBe(0);
    expect(repo.teams).toEqual([]);
    expect(repo.state).toEqual({ matches: [], events: [], predictions: [] });
    const purged = t.prisma.auditRows.filter((r) => r.action === "tournament.purged");
    expect(purged).toHaveLength(1);
    const text = JSON.stringify(t.prisma.auditRows);
    expect(NAMES.some((n) => text.includes(n))).toBe(false);
    expect((await request("DELETE", `/imported-tournaments/${tournamentId}`)).statusCode).toBe(404);
    // L'événement peut être importé de nouveau après la purge
    expect((await doImport()).statusCode).toBe(201);
  });

  it("purge refusée pour un tournoi interne (409)", async () => {
    repo.tournaments.set("interne", {
      id: "interne",
      gameId: "g",
      source: "internal",
      readOnly: false,
    });
    expect((await request("DELETE", "/imported-tournaments/interne")).statusCode).toBe(409);
  });

  it("anonymisation : pseudo remplacé partout, audit sans nom, idempotente", async () => {
    const { tournamentId } = await imported();
    const team = repo.teams.find((x) => x.tournamentId === tournamentId && x.name === "Joueur 1")!;
    const url = `/imported-tournaments/${tournamentId}/teams/${team.id}/anonymize`;
    const res = await request("POST", url);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ teamId: team.id, name: "Participant anonymisé 1" });
    // Le pseudo n'apparaît plus nulle part : équipes, matchs, événements, audit, lectures
    const everywhere = JSON.stringify([
      repo.teams,
      repo.state,
      [...repo.stages.values()],
      t.prisma.auditRows,
      (await request("GET", `/imported-tournaments/${tournamentId}`)).json(),
    ]);
    expect(everywhere).not.toMatch(/"Joueur 1"/);
    expect((await request("POST", url)).statusCode).toBe(200);
    expect(t.prisma.auditRows.filter((r) => r.action === "participant.anonymized")).toHaveLength(1);
    expect(
      (await request("POST", `/imported-tournaments/${tournamentId}/teams/inconnue/anonymize`))
        .statusCode,
    ).toBe(404);
  });
});

describe("architecture en connecteurs", () => {
  it("un second connecteur (faux, défini ici) s'enregistre et passe par le service d'import", async () => {
    const event: ImportedTournament = {
      source: "FILE_IMPORT",
      externalId: "fichier-1",
      sourceSlug: null,
      tournamentName: "Tournoi Fichier",
      eventName: "Finale",
      game: { name: "Jeu Fichier", characters: [], maps: [] },
      startsAt: null,
      endsAt: null,
      location: "ONLINE",
      teamSize: 1,
      participants: [
        { externalId: "a", name: "Participant 1", seed: 1 },
        { externalId: "b", name: "Participant 2", seed: 2 },
      ],
      standings: [],
      warnings: [],
      stages: [
        {
          externalId: "p1",
          name: "Finale",
          order: 1,
          format: "single_elimination",
          winnersRoundCount: 1,
          groups: [{ externalId: "g1", label: "1", participantRefs: ["a", "b"] }],
          matches: [
            {
              externalId: "m1",
              groupRef: "g1",
              round: 1,
              number: 1,
              bracket: null,
              bestOf: 1,
              status: "done",
              scheduledAt: null,
              startedAt: null,
              slots: [
                { participantRef: "a", seed: 1, isBye: false, from: null, fromResult: null },
                { participantRef: "b", seed: 2, isBye: false, from: null, fromResult: null },
              ],
              winnerRef: "b",
              gamesWon: [0, 1],
              games: [{ number: 1, scores: [0, 1], winnerSlot: 1, stats: {} }],
            },
          ],
        },
      ],
    };
    const second: TournamentConnector = {
      id: "fichier-test",
      label: "Fichier de test",
      source: "FILE_IMPORT",
      homepage: "https://example.test",
      isConfigured: () => true,
      search: async () => ({ page: 1, perPage: 10, total: 0, totalPages: 0, results: [] }),
      resolve: async () => {
        throw new Error("non utilisé");
      },
      fetchEvent: async (_ref, options) => {
        await options?.onIdentified?.(event.externalId);
        return structuredClone(event);
      },
      sourceUrl: () => null,
    };
    t.app.get(ConnectorRegistry).register(second);
    expect((await request("GET", "/connectors")).json().map((c: { id: string }) => c.id)).toEqual([
      "fichier-test",
      "startgg",
    ]);
    const res = await request("POST", "/connectors/fichier-test/import", {
      reference: "fichier-1",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      source: "file_import",
      attribution: "Données provenant de Fichier de test",
      counts: { stages: 1, participants: 2, matches: 1, results: 1 },
    });
    expect(repo.state.events[0]).toMatchObject({ type: "IMPORTED", source: "FILE_IMPORT" });
    expect(fake.calls).toEqual([]);
  });
});

describe("poules importées (aucune fixture start.gg : faux connecteur)", () => {
  it("structure gardée telle quelle, résultats et classement de la source", async () => {
    const ids = ["a", "b", "c"];
    const pairs: [string, string, string][] = [
      ["m1", "a", "b"],
      ["m2", "b", "c"],
      ["m3", "a", "c"],
    ];
    const event: ImportedTournament = {
      source: "FILE_IMPORT",
      externalId: "poules-1",
      sourceSlug: null,
      tournamentName: "Tournoi Poules",
      eventName: "Poule unique",
      game: { name: "Jeu Poules", characters: [], maps: [] },
      startsAt: null,
      endsAt: null,
      location: "ONLINE",
      teamSize: 1,
      participants: ids.map((id, i) => ({
        externalId: id,
        name: `Participant ${i + 1}`,
        seed: i + 1,
      })),
      standings: ids.map((id, i) => ({ participantRef: id, placement: i + 1 })),
      warnings: [],
      stages: [
        {
          externalId: "p1",
          name: "Poule A",
          order: 1,
          format: "round_robin",
          winnersRoundCount: null,
          groups: [{ externalId: "g1", label: "A", participantRefs: ids }],
          matches: pairs.map(([externalId, x, y], i) => ({
            externalId,
            groupRef: "g1",
            round: i + 1,
            number: 1,
            bracket: null,
            bestOf: 1,
            status: i < 2 ? ("done" as const) : ("scheduled" as const),
            scheduledAt: i < 2 ? null : new Date(clock.time.getTime() + 60_000),
            startedAt: null,
            slots: [
              { participantRef: x, seed: null, isBye: false, from: null, fromResult: null },
              { participantRef: y, seed: null, isBye: false, from: null, fromResult: null },
            ],
            winnerRef: i < 2 ? x : null,
            gamesWon: i < 2 ? ([1, 0] as [number, number]) : null,
            games:
              i < 2
                ? [{ number: 1, scores: [1, 0] as [number, number], winnerSlot: 0, stats: {} }]
                : [],
          })),
        },
      ],
    };
    t.app.get(ConnectorRegistry).register({
      id: "poules-test",
      label: "Poules de test",
      source: "FILE_IMPORT",
      homepage: "https://example.test",
      isConfigured: () => true,
      search: async () => ({ page: 1, perPage: 10, total: 0, totalPages: 0, results: [] }),
      resolve: async () => {
        throw new Error("non utilisé");
      },
      fetchEvent: async () => structuredClone(event),
      sourceUrl: () => null,
    });
    const res = await request("POST", "/connectors/poules-test/import", { reference: "poules-1" });
    expect(res.statusCode).toBe(201);
    const stageId = [...repo.stages.values()].find(
      (x) => x.tournamentId === res.json().tournamentId,
    )!.id;
    const view = (await request("GET", `/stages/${stageId}/matches`)).json();
    expect(view.format).toBe("round_robin");
    expect(view.matches.map((m: { status: string }) => m.status)).toEqual([
      "done",
      "done",
      "scheduled",
    ]);
    expect(view.championId).toBeNull();
    const pending = view.matches[2];
    const body = { winnerId: pending.slots[0].participantId };
    expect(
      (await request("PUT", `/matches/${pending.id}/prediction`, body, "spectator")).statusCode,
    ).toBe(200);
  });
});

describe("contrat et périmètre", () => {
  it("le document OpenAPI contient toutes les routes ajoutées, avec leurs codes", () => {
    const doc = createOpenApiDocument(t.app);
    const expected: [string, string, string[]][] = [
      ["/connectors", "get", ["200", "401", "403"]],
      ["/connectors/{id}/search", "get", ["200", "400", "401", "403", "404", "502", "503"]],
      ["/connectors/{id}/resolve", "post", ["200", "400", "401", "403", "404", "502", "503"]],
      [
        "/connectors/{id}/import",
        "post",
        ["201", "400", "401", "403", "404", "409", "413", "502", "503"],
      ],
      ["/imported-tournaments/{id}", "get", ["200", "401", "403", "404"]],
      ["/imported-tournaments/{id}", "delete", ["200", "401", "403", "404", "409"]],
      [
        "/imported-tournaments/{id}/teams/{teamId}/anonymize",
        "post",
        ["200", "401", "403", "404", "409"],
      ],
    ];
    for (const [path, method, codes] of expected) {
      const op = (doc.paths[path] as Record<string, { responses: object; tags: string[] }>)?.[
        method
      ];
      expect(op, `${method} ${path}`).toBeDefined();
      expect(Object.keys(op!.responses).sort()).toEqual([...codes].sort());
      expect(op!.tags).toEqual(["connecteurs"]);
    }
  });

  it("aucune route d'export en masse des données importées", () => {
    const doc = createOpenApiDocument(t.app);
    const paths = Object.keys(doc.paths).filter((p) => /connectors|imported/.test(p));
    expect(paths.sort()).toEqual([
      "/connectors",
      "/connectors/{id}/import",
      "/connectors/{id}/resolve",
      "/connectors/{id}/search",
      "/imported-tournaments/{id}",
      "/imported-tournaments/{id}/teams/{teamId}/anonymize",
    ]);
    expect(Object.keys(doc.paths).filter((p) => /export|dump|bulk/i.test(p))).toEqual([]);
  });

  it("aucune tâche planifiée ni file de tâches déclarée par le module", () => {
    const dir = join(__dirname, "../../src/connectors");
    const files = (function walk(d: string): string[] {
      return readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
      });
    })(dir);
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      expect(code, file).not.toMatch(
        /setInterval|@Cron|@Interval|@Timeout|@nestjs\/schedule|bullmq|new Queue|new Worker/,
      );
    }
  });
});
