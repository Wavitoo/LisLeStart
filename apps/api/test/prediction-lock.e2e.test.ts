/**
 * Issue #54 : verrouillage des pronostics sur l'horloge du serveur (match et phase), lancement
 * d'un match par l'administrateur, aucune confiance dans l'heure du client.
 * API complète (gardes, validation, transactions simulées), horloge du serveur fixée : aucune
 * attente réelle. La concurrence sur un vrai PostgreSQL est dans `prediction-lock.postgres.test.ts`.
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { MatchStartRepository } from "../src/matches/match-start.repository";
import { MatchesRepository, type StoredMatch } from "../src/matches/matches.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchStartRepository } from "./memory-match-start";
import { MemoryMatchesRepository } from "./memory-matches";
import { createTestApp, type TestApp } from "./support";

/** Horloge du serveur fixée par le test. */
class TestClock extends Clock {
  time = new Date("2026-12-14T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

const NOW = new Date("2026-12-14T18:00:00.000Z");
const ms = (offset: number) => new Date(NOW.getTime() + offset);

let t: TestApp;
let repo: MemoryMatchesRepository;
let clock: TestClock;
let cookies: Record<Role, string>;

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  clock = new TestClock();
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [MatchStartRepository, new MemoryMatchStartRepository(repo)],
    [Clock, clock],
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
});

afterEach(async () => {
  await t.app.close();
});

/** Étape à élimination simple générée par l'API ; matchs par « tour.numéro ». */
async function seedStage({
  teams = 4,
  isPublic = true,
  readOnly = false,
}: { teams?: number; isPublic?: boolean; readOnly?: boolean } = {}) {
  const tournamentId = repo.id("tournament");
  repo.tournaments.set(tournamentId, {
    id: tournamentId,
    gameId: "jeu",
    source: "internal",
    readOnly: false,
    isPublic,
  });
  const stageId = repo.id("stage");
  repo.stages.set(stageId, {
    id: stageId,
    tournamentId,
    order: 1,
    format: "single_elimination",
    settings: { bestOf: 3 },
  });
  for (let i = 1; i <= teams; i++) {
    repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  const res = await request("POST", `/stages/${stageId}/matches/generate`, undefined, "admin");
  expect(res.statusCode, res.body).toBe(201);
  if (readOnly) {
    repo.tournaments.set(tournamentId, {
      ...repo.tournaments.get(tournamentId)!,
      source: "startgg",
      readOnly: true,
    });
  }
  return { stageId, match: (key: string) => matchAt(stageId, key) };
}

function matchAt(stageId: string, key: string): StoredMatch {
  const [round, number] = key.split(".").map(Number);
  return repo.state.matches.find(
    (m) => m.stageId === stageId && m.round === round && m.number === number,
  )!;
}

/** Le match tel qu'en base, relu (chaque transaction validée remplace l'état). */
const current = (m: StoredMatch) => repo.state.matches.find((x) => x.id === m.id)!;

function patch(m: StoredMatch, changes: Partial<StoredMatch>): void {
  Object.assign(current(m), changes);
}

const participants = (m: StoredMatch) => m.slots.map((s) => s.participantId!) as [string, string];

function request(
  method: "GET" | "PUT" | "POST",
  url: string,
  payload?: object,
  role: Role | null = "spectator",
  headers: Record<string, string> = {},
  extraCookies: Record<string, string> = {},
) {
  return t.app.inject({
    method,
    url,
    payload,
    headers,
    cookies: { ...(role ? { sid: cookies[role] } : {}), ...extraCookies },
  });
}

const put = (matchId: string, body: object) =>
  request("PUT", `/matches/${matchId}/prediction`, body);
const start = (matchId: string, role: Role | null = "admin", body?: object) =>
  request("POST", `/matches/${matchId}/start`, body, role);
const stageLock = (stageId: string) => request("GET", `/stages/${stageId}/prediction-lock`);
const rows = () => repo.state.predictions;

describe("critère 1 et 3 : refus dès le début du match, aux bornes (écriture)", () => {
  it.each([
    ["startedAt", "DEBUT_REEL", "Pronostic fermé : le match a commencé."],
    [
      "scheduledAt",
      "HEURE_PREVUE_ATTEINTE",
      "Pronostic fermé : l'heure prévue du début du match est passée.",
    ],
  ] as const)(
    "%s : accepté à -1 ms, refusé (409) à l'instant exact et à +1 ms",
    async (field, code, message) => {
      const { match } = await seedStage();
      const m = match("1.1");
      const [a, b] = participants(m);
      patch(m, { [field]: NOW });

      clock.time = ms(-1);
      expect((await put(m.id, { winnerId: a })).statusCode).toBe(200);

      for (const offset of [0, 1]) {
        clock.time = ms(offset);
        const res = await put(m.id, { winnerId: b });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ statusCode: 409, message, code, lockAt: NOW.toISOString() });
      }
      expect(rows()).toHaveLength(1);
      expect(rows()[0]!.winner).toBe(a); // la ligne n'a pas changé
    },
  );

  it("les deux dates : le plus tôt gagne (scheduledAt avant startedAt)", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { scheduledAt: NOW, startedAt: ms(60_000) });
    clock.time = ms(-1);
    expect((await put(m.id, { winnerId: participants(m)[0] })).statusCode).toBe(200);
    clock.time = NOW;
    const res = await put(m.id, { winnerId: participants(m)[1] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("HEURE_PREVUE_ATTEINTE");
  });

  it("match retardé : heure prévue dépassée sans début réel, toujours refusé", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { scheduledAt: ms(-3_600_000) });
    const res = await put(m.id, { winnerId: participants(m)[0] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "HEURE_PREVUE_ATTEINTE" });
    expect(rows()).toHaveLength(0);
  });

  it("refuse après POST /matches/:id/start ; la modification d'un pronostic existant aussi", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [a, b] = participants(m);
    expect((await put(m.id, { winnerId: a, score: [2, 0] })).statusCode).toBe(200);
    const before = structuredClone(rows()[0]);

    expect((await start(m.id)).statusCode).toBe(200);
    const res = await put(m.id, { winnerId: b, score: [0, 2] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "MATCH_EN_DIRECT" });
    expect(rows()).toEqual([before]); // ligne strictement inchangée (updatedAt compris)
  });

  it("refuse un match terminé", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const res = await request(
      "POST",
      `/matches/${m.id}/result`,
      {
        games: [
          { scores: [13, 7], stats: {} },
          { scores: [13, 7], stats: {} },
        ],
      },
      "admin",
    );
    expect(res.statusCode, res.body).toBe(201);
    const closed = await put(m.id, { winnerId: participants(m)[0] });
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toMatchObject({ code: "MATCH_TERMINE" });
  });
});

describe("critère 3 : bornes sur les routes de lecture d'état", () => {
  it("GET /matches/:id/prediction et /predictions/me : ouvert à -1 ms, fermé à 0 et +1 ms", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { scheduledAt: NOW });
    clock.time = ms(-10);
    expect((await put(m.id, { winnerId: participants(m)[0] })).statusCode).toBe(200);

    const expected = [
      [-1, { open: true, reason: null, code: "OUVERT" }],
      [0, { open: false, reason: "started", code: "HEURE_PREVUE_ATTEINTE" }],
      [1, { open: false, reason: "started", code: "HEURE_PREVUE_ATTEINTE" }],
    ] as const;
    for (const [offset, lock] of expected) {
      clock.time = ms(offset);
      const one = await request("GET", `/matches/${m.id}/prediction`);
      expect(one.json().lock).toEqual({ ...lock, locksAt: null, lockAt: NOW.toISOString() });
      const mine = await request("GET", "/predictions/me");
      expect(mine.json().predictions[0].lock).toEqual(one.json().lock);
    }
  });

  it("GET /stages/:stageId/prediction-lock : début au plus tôt, bornes à la milliseconde", async () => {
    const { stageId, match } = await seedStage();
    patch(match("1.1"), { scheduledAt: ms(3_600_000) });
    patch(match("1.2"), { scheduledAt: NOW });
    const expected = [
      [-1, true, "OUVERT"],
      [0, false, "PHASE_COMMENCEE"],
      [1, false, "PHASE_COMMENCEE"],
    ] as const;
    for (const [offset, open, reason] of expected) {
      clock.time = ms(offset);
      const res = await stageLock(stageId);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        stageId,
        open,
        reason,
        lockAt: NOW.toISOString(),
        serverTime: ms(offset).toISOString(),
      });
    }
  });

  it("phase : sans date, ouverte ; un match lancé la ferme ; les exempts ne comptent pas", async () => {
    const { stageId, match } = await seedStage({ teams: 3 }); // 1.1 est un exempt (terminé d'office)
    expect((await stageLock(stageId)).json()).toMatchObject({
      open: true,
      reason: "OUVERT",
      lockAt: null,
    });
    expect((await start(match("1.2").id)).statusCode).toBe(200);
    expect((await stageLock(stageId)).json()).toMatchObject({
      open: false,
      reason: "PHASE_COMMENCEE",
      lockAt: NOW.toISOString(),
    });
  });

  it("phase : 404 si inconnue ou sur invitation, 401 sans session", async () => {
    const hidden = await seedStage({ isPublic: false });
    expect((await stageLock("inconnue")).statusCode).toBe(404);
    expect((await stageLock(hidden.stageId)).json()).toMatchObject({
      statusCode: 404,
      message: "Phase introuvable.",
    });
    const res = await request("GET", `/stages/${hidden.stageId}/prediction-lock`, undefined, null);
    expect(res.statusCode).toBe(401);
  });
});

describe("critère 2 : aucune confiance dans l'heure du client", () => {
  const past = "Mon, 01 Jan 2020 00:00:00 GMT";
  const future = "Fri, 01 Jan 2100 00:00:00 GMT";
  const falsified: {
    name: string;
    headers?: Record<string, string>;
    query?: string;
    cookies?: Record<string, string>;
  }[] = [
    { name: "en-tête Date passé", headers: { date: past } },
    { name: "en-tête Date futur", headers: { date: future } },
    { name: "en-tête Date invalide", headers: { date: "pas une date" } },
    { name: "X-Request-Time passé", headers: { "x-request-time": "2020-01-01T00:00:00.000Z" } },
    { name: "X-Request-Time futur", headers: { "x-request-time": "2100-01-01T00:00:00.000Z" } },
    { name: "X-Request-Time invalide", headers: { "x-request-time": "hier" } },
    {
      name: "X-Forwarded-*",
      headers: {
        "x-forwarded-for": "203.0.113.7",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "ailleurs.example",
      },
    },
    { name: "paramètre time passé", query: "?time=2020-01-01T00:00:00.000Z" },
    {
      name: "paramètres now et time futurs",
      query: "?now=2100-01-01T00:00:00Z&time=4102444800000",
    },
    { name: "paramètre time invalide", query: "?time=n%27importe%20quoi" },
    { name: "cookie d'heure", cookies: { now: "2020-01-01T00:00:00.000Z", clientTime: "0" } },
  ];

  async function send(matchId: string, winnerId: string, f: (typeof falsified)[number]) {
    return t.app.inject({
      method: "PUT",
      url: `/matches/${matchId}/prediction${f.query ?? ""}`,
      payload: { winnerId },
      headers: f.headers ?? {},
      cookies: { sid: cookies.spectator, ...(f.cookies ?? {}) },
    });
  }

  it.each(falsified)("$name : n'ouvre pas un pronostic verrouillé", async (f) => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { scheduledAt: NOW });
    const plain = await put(m.id, { winnerId: participants(m)[0] });
    const forged = await send(m.id, participants(m)[0], f);
    expect(forged.statusCode).toBe(409);
    expect(forged.json()).toEqual(plain.json());
    expect(rows()).toHaveLength(0);
  });

  it.each(falsified)("$name : ne ferme pas un pronostic ouvert", async (f) => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { scheduledAt: ms(1) });
    const forged = await send(m.id, participants(m)[0], f);
    expect(forged.statusCode).toBe(200);
    expect(forged.json().lock).toEqual({
      open: true,
      reason: null,
      locksAt: null,
      code: "OUVERT",
      lockAt: ms(1).toISOString(),
    });
  });

  it.each(falsified)("$name : sans effet sur l'état d'une phase et d'un match lu", async (f) => {
    const { stageId, match } = await seedStage();
    const m = match("1.1");
    patch(m, { scheduledAt: NOW });
    clock.time = ms(-1);
    await put(m.id, { winnerId: participants(m)[0] });
    clock.time = NOW;
    for (const url of [`/stages/${stageId}/prediction-lock`, `/matches/${m.id}/prediction`]) {
      const plain = await request("GET", url);
      const forged = await t.app.inject({
        method: "GET",
        url: `${url}${f.query ?? ""}`,
        headers: f.headers ?? {},
        cookies: { sid: cookies.spectator, ...(f.cookies ?? {}) },
      });
      expect(forged.statusCode).toBe(200);
      expect(forged.json()).toEqual(plain.json());
    }
  });

  it.each([
    ["now", "2020-01-01T00:00:00.000Z"],
    ["submittedAt", "2100-01-01T00:00:00.000Z"],
    ["clientTime", 0],
    ["timestamp", "invalide"],
  ])(
    "corps avec %s : refusé (400), aucune ligne écrite, que le match soit ouvert ou fermé",
    async (field, value) => {
      const { match } = await seedStage();
      const m = match("1.1");
      for (const scheduledAt of [ms(60_000), NOW]) {
        patch(m, { scheduledAt });
        const res = await put(m.id, { winnerId: participants(m)[0], [field]: value });
        expect(res.statusCode).toBe(400);
        expect(res.json().errors).toEqual([{ field, message: "Champ inconnu." }]);
      }
      expect(rows()).toHaveLength(0);
    },
  );
});

describe("POST /matches/:id/start", () => {
  it("lance le match : statut en direct, startedAt = horloge du serveur, audit match.started", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const res = await request("POST", `/matches/${m.id}/start`, undefined, "admin", {
      date: "Mon, 01 Jan 2020 00:00:00 GMT",
      "x-request-time": "2020-01-01T00:00:00.000Z",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ matchId: m.id, status: "live", startedAt: NOW.toISOString() });
    expect(current(m)).toMatchObject({ status: "live", startedAt: NOW });
    expect(t.prisma.auditRows).toMatchObject([
      {
        action: "match.started",
        target: `match:${m.id}`,
        before: { status: "scheduled", startedAt: null },
        after: { status: "live", startedAt: NOW.toISOString() },
      },
    ]);
    expect(t.prisma.auditRows[0]!.actorId).toBeTruthy();
  });

  it("un second appel renvoie 409 sans modifier startedAt ni écrire d'audit", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    expect((await start(m.id)).statusCode).toBe(200);
    clock.time = ms(60_000);
    const again = await start(m.id);
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toBe("Ce match a déjà commencé.");
    expect(current(m).startedAt).toEqual(NOW);
    expect(t.prisma.auditRows).toHaveLength(1);
  });

  it.each([
    ["terminé", "done", "Ce match est déjà terminé."],
    ["forfait", "forfeit", "Ce match est déjà terminé."],
    ["en litige", "disputed", "Ce match est en litige : il a déjà commencé."],
    ["en direct", "live", "Ce match a déjà commencé."],
  ] as const)("409 pour un match %s", async (_, status, message) => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { status });
    const res = await start(m.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe(message);
    expect(current(m).startedAt).toBeNull();
  });

  it("409 si un participant est inconnu, pour un exempt et pour un tournoi importé", async () => {
    const four = await seedStage();
    expect((await start(four.match("2.1").id)).json()).toMatchObject({
      statusCode: 409,
      message: "Ce match attend encore un participant : il ne peut pas commencer.",
    });
    const three = await seedStage({ teams: 3 });
    expect((await start(three.match("1.1").id)).json()).toMatchObject({
      statusCode: 409,
      message: "Ce match est un exempt : il ne se joue pas.",
    });
    const imported = await seedStage({ readOnly: true });
    expect((await start(imported.match("1.1").id)).statusCode).toBe(409);
    expect(t.prisma.auditRows).toHaveLength(0);
  });

  it("404 inconnu, 401 sans session, 403 pour un joueur ou un spectateur", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    expect((await start("inconnu")).json()).toMatchObject({
      statusCode: 404,
      message: "Match introuvable.",
    });
    expect((await start(m.id, null)).statusCode).toBe(401);
    expect((await start(m.id, "spectator")).statusCode).toBe(403);
    expect((await start(m.id, "player")).statusCode).toBe(403);
    expect(current(m).status).toBe("scheduled");
  });

  it("refuse une heure envoyée dans le corps (400) : le match n'est pas lancé", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const res = await start(m.id, "admin", { startedAt: "2020-01-01T00:00:00.000Z" });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([{ field: "startedAt", message: "Champ inconnu." }]);
    expect(current(m)).toMatchObject({ status: "scheduled", startedAt: null });
  });

  it("startedAt est strictement après le dernier pronostic écrit (même milliseconde)", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    expect((await put(m.id, { winnerId: participants(m)[0] })).statusCode).toBe(200);
    const written = rows()[0]!.updatedAt.getTime();
    clock.time = new Date(written); // le démarrage tombe dans la même milliseconde
    const res = await start(m.id);
    expect(res.statusCode).toBe(200);
    expect(Date.parse(res.json().startedAt)).toBe(written + 1);
  });
});

describe("concurrence : démarrage et pronostic en parallèle (transactions sérialisées)", () => {
  it("50 tentatives : aucun pronostic n'a updatedAt >= startedAt, aucune erreur 500", async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const { match } = await seedStage();
      const m = match("1.1");
      clock.time = new Date(Date.now()); // horloge du serveur proche des updatedAt simulés
      const order = attempt % 2 === 0;
      const calls = [
        () => start(m.id),
        () => put(m.id, { winnerId: participants(m)[attempt % 2] }),
      ];
      const [first, second] = order ? calls : [...calls].reverse();
      const [a, b] = await Promise.all([first!(), second!()]);
      for (const res of [a, b]) expect([200, 409]).toContain(res.statusCode);
      const started = current(m).startedAt!;
      expect(started).not.toBeNull();
      for (const p of rows().filter((r) => r.matchId === m.id)) {
        expect(p.updatedAt.getTime()).toBeLessThan(started.getTime());
      }
    }
  });

  it("deux démarrages simultanés : un seul 200 et un 409", async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const { match } = await seedStage();
      const m = match("1.1");
      const codes = (await Promise.all([start(m.id), start(m.id)])).map((r) => r.statusCode);
      expect(codes.sort()).toEqual([200, 409]);
    }
    expect(t.prisma.auditRows).toHaveLength(20);
  });
});

describe("OpenAPI", () => {
  it("documente les routes ajoutées, un code par réponse", () => {
    const doc = createOpenApiDocument(t.app);
    const routes = {
      "/matches/{id}/start": { post: ["200", "400", "401", "403", "404", "409"] },
      "/stages/{stageId}/prediction-lock": { get: ["200", "401", "404"] },
      "/matches/{id}/prediction": { put: ["200", "400", "401", "404", "409"] },
    } as const;
    for (const [path, methods] of Object.entries(routes)) {
      for (const [method, codes] of Object.entries(methods)) {
        const operation = (doc.paths[path] as Record<string, { responses: object }>)[method];
        expect(operation, `${method} ${path}`).toBeDefined();
        expect(Object.keys(operation!.responses).sort()).toEqual([...codes].sort());
      }
    }
    const lock = (doc.components?.schemas?.PredictionLockDto ?? {}) as {
      properties?: Record<string, unknown>;
    };
    expect(Object.keys(lock.properties ?? {})).toEqual(
      expect.arrayContaining(["open", "reason", "locksAt", "code", "lockAt"]),
    );
  });
});
