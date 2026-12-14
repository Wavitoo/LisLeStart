/**
 * Issue #52 : pronostics match par match (vainqueur, score exact facultatif, modifiable jusqu'au
 * début du match) et points attribués par le recalcul de #49 avec le barème de #55.
 * API complète (gardes, validation, transactions simulées), horloge du serveur fixée.
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { MatchesRepository, type StoredMatch } from "../src/matches/matches.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchesRepository } from "./memory-matches";
import { createTestApp, type TestApp } from "./support";

/** Horloge du serveur fixée par le test : aucune attente réelle. */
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
let ids: Record<Role, string>;

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  clock = new TestClock();
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [Clock, clock],
  ]);
  repo.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as Record<Role, string>;
  ids = {} as Record<Role, string>;
  for (const role of ["admin", "player", "spectator"] as const) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: `Compte ${role}`,
      passwordHash,
      role,
    });
    ids[role] = user.id;
    cookies[role] = await t.sessions.create(user.id);
  }
});

afterEach(async () => {
  await t.app.close();
});

interface StageOptions {
  teams?: number;
  settings?: Record<string, unknown>;
  isPublic?: boolean;
  source?: "internal" | "startgg";
}

/** Étape à élimination simple générée par l'API ; renvoie les matchs par « tour.numéro ». */
async function seedStage({
  teams = 4,
  settings = { bestOf: 3 },
  isPublic = true,
  source = "internal",
}: StageOptions = {}) {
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
    settings,
  });
  for (let i = 1; i <= teams; i++) {
    repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  const res = await request("POST", `/stages/${stageId}/matches/generate`, undefined, "admin");
  expect(res.statusCode, res.body).toBe(201);
  if (source !== "internal") {
    // Tournoi importé : lecture seule pour les résultats, mais pronostiquable
    repo.tournaments.set(tournamentId, {
      ...repo.tournaments.get(tournamentId)!,
      source,
      readOnly: true,
    });
  }
  return { tournamentId, stageId, match: (key: string) => matchAt(stageId, key) };
}

/** Le match tel qu'en base (modifiable par le test). */
function matchAt(stageId: string, key: string): StoredMatch {
  const [round, number] = key.split(".").map(Number);
  return repo.state.matches.find(
    (m) => m.stageId === stageId && m.round === round && m.number === number,
  )!;
}

/** Modifie le match dans l'état courant (chaque transaction validée remplace l'état). */
function patch(m: StoredMatch, changes: Partial<StoredMatch>): void {
  Object.assign(
    repo.state.matches.find((x) => x.id === m.id)!,
    changes,
  );
}

const participants = (m: StoredMatch) => m.slots.map((s) => s.participantId!) as [string, string];

function request(
  method: "GET" | "PUT" | "POST",
  url: string,
  payload?: object,
  role: Role | null = "spectator",
) {
  return t.app.inject({ method, url, payload, cookies: role ? { sid: cookies[role] } : {} });
}

const put = (matchId: string, body: object, role: Role | null = "spectator") =>
  request("PUT", `/matches/${matchId}/prediction`, body, role);

const rows = () => repo.state.predictions;

/** Manches gagnées par emplacement → manches dans l'ordre (le perdant marque d'abord). */
function games([a, b]: [number, number]) {
  const list: { scores: [number, number]; stats: Record<string, never> }[] = [];
  for (let i = 0; i < Math.min(a, b); i++) {
    list.push({ scores: [13, 7], stats: {} }, { scores: [7, 13], stats: {} });
  }
  for (let i = 0; i < Math.abs(a - b); i++) {
    list.push({ scores: a > b ? [13, 7] : [7, 13], stats: {} });
  }
  return list;
}

const enter = (matchId: string, gamesWon: [number, number]) =>
  request("POST", `/matches/${matchId}/result`, { games: games(gamesWon) }, "admin");

describe("critère 1 : vainqueur et score exact facultatif", () => {
  it("accepte le vainqueur seul, score absent ou null", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [a, b] = participants(m);

    const res = await put(m.id, { winnerId: a });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      matchId: m.id,
      winnerId: a,
      score: null,
      points: null,
      lock: { open: true, reason: null, locksAt: null },
    });
    expect((await put(m.id, { winnerId: b, score: null })).json().score).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it("accepte un score valide en BO3 et en BO5, dans l'ordre des emplacements", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [a, b] = participants(m);

    const bo3 = await put(m.id, { winnerId: b, score: [1, 2] });
    expect(bo3.statusCode, bo3.body).toBe(200);
    expect(bo3.json().score).toEqual([1, 2]);
    expect(rows()[0]!.score).toBe("1-2");

    patch(m, { bestOf: 5 });
    const bo5 = await put(m.id, { winnerId: a, score: [3, 2] });
    expect(bo5.statusCode, bo5.body).toBe(200);
    expect(rows()[0]!.score).toBe("3-2");
  });

  it("accepte un BO1, avec ou sans score", async () => {
    const { match } = await seedStage({ settings: { bestOf: 1 } });
    const m = match("1.1");
    const [a] = participants(m);
    expect((await put(m.id, { winnerId: a })).statusCode).toBe(200);
    expect((await put(m.id, { winnerId: a, score: [1, 0] })).statusCode).toBe(200);
    const res = await put(m.id, { winnerId: a, score: [2, 0] });
    expect(res.statusCode).toBe(400);
  });

  it("refuse un vainqueur absent ou qui ne joue pas le match (400)", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const other = participants(match("1.2"))[0];

    const missing = await put(m.id, { score: [2, 0] });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().errors[0].field).toBe("winnerId");

    const stranger = await put(m.id, { winnerId: other });
    expect(stranger.statusCode).toBe(400);
    expect(stranger.json().errors).toEqual([
      { field: "winnerId", message: "Ce participant ne joue pas ce match." },
    ]);
    expect(rows()).toHaveLength(0);
  });

  it.each([
    ["égalité", [1, 1]],
    ["3-0 en BO3", [3, 0]],
    ["aucun gagnant", [1, 0]],
  ])("refuse un score impossible : %s (400)", async (_, score) => {
    const { match } = await seedStage();
    const m = match("1.1");
    const res = await put(m.id, { winnerId: participants(m)[0], score });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].field).toBe("score");
    expect(res.json().errors[0].message).toMatch(/impossible en BO3/);
  });

  it.each([
    ["texte libre", "2-1"],
    ["un seul nombre", [2]],
    ["nombre négatif", [2, -1]],
    ["nombre décimal", [2, 0.5]],
  ])("refuse un score mal formé : %s (400)", async (_, score) => {
    const { match } = await seedStage();
    const m = match("1.1");
    const res = await put(m.id, { winnerId: participants(m)[0], score });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].field).toMatch(/^score/);
  });

  it("refuse un score qui donne la victoire à l'autre participant (400)", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const res = await put(m.id, { winnerId: participants(m)[0], score: [1, 2] });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0]).toMatchObject({ field: "score" });
    expect(res.json().errors[0].message).toMatch(/l'autre participant/);
  });

  it("refuse un champ inconnu, et n'utilise jamais une heure envoyée par le client", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { startedAt: ms(0) }); // verrouillé à l'heure du serveur
    const res = await put(m.id, {
      winnerId: participants(m)[0],
      now: "2020-01-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([{ field: "now", message: "Champ inconnu." }]);

    // Un en-tête Date du client est sans effet : toujours verrouillé
    const withHeader = await t.app.inject({
      method: "PUT",
      url: `/matches/${m.id}/prediction`,
      payload: { winnerId: participants(m)[0] },
      headers: { date: "Mon, 01 Jan 2020 00:00:00 GMT" },
      cookies: { sid: cookies.spectator },
    });
    expect(withHeader.statusCode).toBe(409);
  });
});

describe("critère 2 : modifiable jusqu'au début du match", () => {
  it("modifie vainqueur et score avant le début : une seule ligne, createdAt identique", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { startedAt: ms(60_000) });
    const [a, b] = participants(m);

    const first = (await put(m.id, { winnerId: a, score: [2, 0] })).json();
    const second = await put(m.id, { winnerId: b, score: [1, 2] });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({
      winnerId: b,
      score: [1, 2],
      createdAt: first.createdAt,
      lock: { open: true, locksAt: ms(60_000).toISOString() },
    });
    expect(Date.parse(second.json().updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ winner: b, score: "1-2" });
  });

  it("accepte une milliseconde avant startedAt, refuse à l'instant exact et après (409)", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [a, b] = participants(m);
    patch(m, { startedAt: ms(1) });
    expect((await put(m.id, { winnerId: a })).statusCode).toBe(200);

    patch(m, { startedAt: ms(0) });
    const exact = await put(m.id, { winnerId: b });
    expect(exact.statusCode).toBe(409);
    expect(exact.json().message).toBe("Pronostic fermé : le match a commencé.");

    clock.time = ms(5_000);
    expect((await put(m.id, { winnerId: b })).statusCode).toBe(409);
    expect(rows()[0]!.winner).toBe(a); // rien n'a changé
  });

  it.each([
    ["live", "en cours, en litige ou terminé"],
    ["done", "en cours, en litige ou terminé"],
    ["forfeit", "en cours, en litige ou terminé"],
    ["disputed", "en cours, en litige ou terminé"],
  ] as const)("refuse un match %s, même sans startedAt (409)", async (status, message) => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { status: status });
    patch(m, { startedAt: null });
    const res = await put(m.id, { winnerId: participants(m)[0] });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain(message);
  });

  it("accepte un match appelé (called) pas encore commencé", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    patch(m, { status: "called" });
    expect((await put(m.id, { winnerId: participants(m)[0] })).statusCode).toBe(200);
  });

  it("refuse un match dont un adversaire est inconnu (409)", async () => {
    const { match } = await seedStage();
    const final = match("2.1");
    const res = await put(final.id, { winnerId: "t1" });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/adversaire n'est pas encore connu/);
  });

  it("refuse un exempt (409)", async () => {
    const { match } = await seedStage({ teams: 3 });
    const bye = [match("1.1"), match("1.2")].find((m) => m.slots.some((s) => s.isBye))!;
    const present = bye.slots.find((s) => s.participantId)!.participantId!;
    const res = await put(bye.id, { winnerId: present });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/exempt/);
  });

  it("ferme le match dès la saisie du résultat", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    expect((await enter(m.id, [2, 0])).statusCode).toBe(201);
    expect((await put(m.id, { winnerId: participants(m)[0] })).statusCode).toBe(409);
  });
});

describe("isolation et accès", () => {
  it("répond 401 sans session, sur les trois routes", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    expect((await put(m.id, { winnerId: participants(m)[0] }, null)).statusCode).toBe(401);
    expect((await request("GET", `/matches/${m.id}/prediction`, undefined, null)).statusCode).toBe(
      401,
    );
    expect((await request("GET", "/predictions/me", undefined, null)).statusCode).toBe(401);
  });

  it("laisse pronostiquer les trois rôles", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    for (const role of ["admin", "player", "spectator"] as const) {
      expect((await put(m.id, { winnerId: participants(m)[0] }, role)).statusCode).toBe(200);
    }
    expect(rows().map((r) => r.userId)).toEqual([ids.admin, ids.player, ids.spectator]);
  });

  it("ne montre ni ne modifie le pronostic d'un autre utilisateur", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [a, b] = participants(m);
    await put(m.id, { winnerId: a, score: [2, 1] }, "player");

    // Le spectateur ne voit rien du pronostic du joueur
    const mine = await request("GET", `/matches/${m.id}/prediction`, undefined, "spectator");
    expect(mine.statusCode).toBe(404);
    expect((await request("GET", "/predictions/me")).json().predictions).toEqual([]);

    // Son PUT crée SA ligne, sans toucher à celle du joueur
    await put(m.id, { winnerId: b }, "spectator");
    const player = rows().find((r) => r.userId === ids.player)!;
    expect(player).toMatchObject({ winner: a, score: "2-1" });
    expect(rows()).toHaveLength(2);
    const seen = await request("GET", `/matches/${m.id}/prediction`, undefined, "player");
    expect(seen.json()).toMatchObject({ winnerId: a, score: [2, 1] });
  });

  it("répond 404 pour un match inconnu ou d'un tournoi sur invitation", async () => {
    expect((await put("nope", { winnerId: "t1" })).statusCode).toBe(404);
    expect((await request("GET", "/matches/nope/prediction")).statusCode).toBe(404);
    const { match } = await seedStage({ isPublic: false });
    const m = match("1.1");
    const res = await put(m.id, { winnerId: participants(m)[0] });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe("Match introuvable.");
  });

  it("accepte un pronostic sur un tournoi importé, en lecture seule", async () => {
    const { match } = await seedStage({ source: "startgg" });
    const m = match("1.1");
    const res = await put(m.id, { winnerId: participants(m)[0], score: [2, 0] });
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe("idempotence et concurrence", () => {
  it("deux requêtes identiques : une seule ligne, seul updatedAt change", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const body = { winnerId: participants(m)[0], score: [2, 1] };
    const first = (await put(m.id, body)).json();
    const second = (await put(m.id, body)).json();
    expect({ ...second, updatedAt: null }).toEqual({ ...first, updatedAt: null });
    expect(rows()).toHaveLength(1);
  });

  it("deux requêtes simultanées : une seule ligne, aucune erreur 500", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [a, b] = participants(m);
    const responses = await Promise.all([
      put(m.id, { winnerId: a }),
      put(m.id, { winnerId: b, score: [0, 2] }),
      put(m.id, { winnerId: a, score: [2, 1] }),
    ]);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(rows()).toHaveLength(1);
  });

  it("un pronostic et une saisie simultanés : le pronostic passe avant ou est refusé", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    const [res, result] = await Promise.all([
      put(m.id, { winnerId: participants(m)[0] }),
      enter(m.id, [2, 0]),
    ]);
    expect(result.statusCode).toBe(201);
    expect([200, 409]).toContain(res.statusCode);
    // S'il est passé, il a été compté par le recalcul (vainqueur seul : 10 points)
    if (res.statusCode === 200) expect(rows()[0]!.points).toBe(10);
  });
});

describe("points attribués par le recalcul", () => {
  async function predictAll(m: StoredMatch) {
    const [a, b] = participants(m);
    await put(m.id, { winnerId: a, score: [2, 1] }, "admin"); // vainqueur et score justes
    await put(m.id, { winnerId: a }, "player"); // vainqueur seul
    await put(m.id, { winnerId: b, score: [1, 2] }, "spectator"); // faux
  }
  const pointsOf = (matchId: string) =>
    Object.fromEntries(
      rows()
        .filter((r) => r.matchId === matchId)
        .map((r) => [Object.entries(ids).find(([, id]) => id === r.userId)![0], r.points]),
    );

  it("calcule les points à la saisie : score exact, vainqueur seul, faux", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    await predictAll(m);
    expect(pointsOf(m.id)).toEqual({ admin: null, player: null, spectator: null });

    expect((await enter(m.id, [2, 1])).statusCode).toBe(201);
    // Barème par défaut, tour 1 : 10 points, +5 de bonus pour le score exact
    expect(pointsOf(m.id)).toEqual({ admin: 15, player: 10, spectator: 0 });
    const mine = (await request("GET", `/matches/${m.id}/prediction`, undefined, "admin")).json();
    expect(mine).toMatchObject({ points: 15, lock: { open: false, reason: "status" } });
  });

  it("progression par tour et barème personnalisé", async () => {
    const scoring = {
      winnerPoints: 3,
      exactScoreBonus: 2,
      progression: { type: "multiplier", factor: 3 },
    };
    const { match } = await seedStage({ settings: { bestOf: 3, predictionScoring: scoring } });
    await enter(match("1.1").id, [2, 0]);
    await enter(match("1.2").id, [2, 0]);
    const final = match("2.1");
    const [a] = participants(final);
    await put(final.id, { winnerId: a, score: [2, 0] }, "player");
    await put(final.id, { winnerId: a, score: [2, 1] }, "spectator");
    await enter(final.id, [2, 0]);
    // Tour 2 : 3 × 3 = 9 points, bonus 2
    expect(pointsOf(final.id)).toEqual({ player: 11, spectator: 9 });
  });

  it("barème par défaut : la finale d'un arbre de 4 vaut 15 points", async () => {
    const { match } = await seedStage();
    await enter(match("1.1").id, [2, 0]);
    await enter(match("1.2").id, [2, 0]);
    const final = match("2.1");
    await put(final.id, { winnerId: participants(final)[1] }, "player");
    await enter(final.id, [0, 2]);
    expect(pointsOf(final.id)).toEqual({ player: 15 });
  });

  it("une correction qui change le vainqueur recalcule les points et remet à null les invalidés", async () => {
    const { match } = await seedStage();
    const m = match("1.1");
    await predictAll(m);
    await enter(m.id, [2, 1]);
    await enter(match("1.2").id, [2, 0]);
    const final = match("2.1");
    await put(final.id, { winnerId: participants(final)[0] }, "player");
    await enter(final.id, [2, 0]);
    expect(pointsOf(final.id)).toEqual({ player: 15 });

    const res = await request(
      "POST",
      `/matches/${m.id}/result/correct`,
      { games: games([1, 2]), reason: "Erreur de saisie", confirmInvalidation: true },
      "admin",
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(pointsOf(m.id)).toEqual({ admin: 0, player: 0, spectator: 15 });
    // La finale n'oppose plus les mêmes participants : son résultat est invalidé
    expect(pointsOf(final.id)).toEqual({ player: null });
  });

  it("un pronostic sur un match non résolu garde points null", async () => {
    const { match } = await seedStage();
    const m = match("1.2");
    await put(m.id, { winnerId: participants(m)[0] }, "player");
    await enter(match("1.1").id, [2, 0]);
    expect(pointsOf(m.id)).toEqual({ player: null });
  });

  it("refuse la saisie si le barème de l'étape est invalide (409), sans rien écrire", async () => {
    const { match } = await seedStage({
      settings: { bestOf: 3, predictionScoring: { winnerPoints: -1 } },
    });
    const m = match("1.1");
    await put(m.id, { winnerId: participants(m)[0] }, "player");
    const res = await enter(m.id, [2, 0]);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Barème des pronostics invalide/);
    expect(repo.state.events).toHaveLength(0);
  });
});

describe("GET /predictions/me", () => {
  it("liste mes pronostics triés par date du match, avec verrouillage et points", async () => {
    const one = await seedStage();
    const two = await seedStage();
    const [m1, m2, m3, m4] = [
      one.match("1.1"),
      one.match("1.2"),
      two.match("1.1"),
      two.match("1.2"),
    ];
    patch(m2, { startedAt: ms(60_000) });
    patch(m4, { scheduledAt: ms(7_200_000) }); // sans début réel : heure planifiée
    // m3 : sans date, en dernier
    await put(m3.id, { winnerId: participants(m3)[0] });
    await put(m4.id, { winnerId: participants(m4)[0] });
    await put(m1.id, { winnerId: participants(m1)[0], score: [2, 0] });
    await put(m2.id, { winnerId: participants(m2)[1] });
    await put(m1.id, { winnerId: participants(m1)[0] }, "player"); // pas à moi
    await enter(m1.id, [2, 0]);
    // La saisie date le début avec l'heure réelle : on le fixe pour un tri déterministe
    patch(m1, { startedAt: ms(3_600_000) });

    clock.time = ms(120_000); // m2 verrouillé par l'heure
    const res = await request("GET", "/predictions/me");
    expect(res.statusCode).toBe(200);
    const { serverTime, predictions } = res.json();
    expect(serverTime).toBe(ms(120_000).toISOString());
    expect(predictions.map((p: { matchId: string }) => p.matchId)).toEqual([
      m2.id,
      m1.id,
      m4.id,
      m3.id,
    ]);
    expect(predictions[0]).toMatchObject({
      tournamentId: one.tournamentId,
      points: null,
      lock: { open: false, reason: "started" },
      matchDate: ms(60_000).toISOString(),
    });
    // m1 résolu : 15 points (vainqueur et score exact)
    expect(predictions[1]).toMatchObject({
      points: 15,
      status: "done",
      bestOf: 3,
      lock: { open: false, reason: "status" },
    });
    expect(predictions[2]).toMatchObject({
      matchDate: ms(7_200_000).toISOString(),
      lock: { open: true, locksAt: null },
    });
    expect(predictions[3]).toMatchObject({
      tournamentId: two.tournamentId,
      matchDate: null,
      lock: { open: true },
      participantIds: participants(m3),
    });
    expect(predictions).toHaveLength(4); // aucun pronostic du joueur
  });

  it("filtre par tournoi", async () => {
    const one = await seedStage();
    const two = await seedStage();
    await put(one.match("1.1").id, { winnerId: participants(one.match("1.1"))[0] });
    await put(two.match("1.1").id, { winnerId: participants(two.match("1.1"))[0] });
    const res = await request("GET", `/predictions/me?tournamentId=${two.tournamentId}`);
    expect(res.json().predictions.map((p: { tournamentId: string }) => p.tournamentId)).toEqual([
      two.tournamentId,
    ]);
    expect((await request("GET", "/predictions/me?userId=autre")).statusCode).toBe(400);
  });
});

describe("contrat OpenAPI", () => {
  it("décrit les trois routes avec tous leurs codes", () => {
    const doc = createOpenApiDocument(t.app);
    const routes = {
      "/matches/{id}/prediction": {
        put: ["200", "400", "401", "404", "409"],
        get: ["200", "401", "404"],
      },
      "/predictions/me": { get: ["200", "400", "401"] },
    } as const;
    for (const [path, methods] of Object.entries(routes)) {
      for (const [method, codes] of Object.entries(methods)) {
        const operation = doc.paths[path]?.[method as "get" | "put"];
        expect(operation, `${method} ${path}`).toBeDefined();
        expect(Object.keys(operation!.responses).sort()).toEqual([...codes].sort());
        expect(operation!.summary).toBeTruthy();
        expect(operation!.tags).toEqual(["pronostics"]);
      }
    }
    expect(doc.paths["/matches/{id}/prediction"]?.put?.requestBody).toBeDefined();
    expect(doc.components?.schemas?.MyPredictionDto).toBeDefined();
  });
});
