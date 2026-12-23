/**
 * Issue #53 : pronostics d'arbre complet et choix du mode par phase. API complète (gardes,
 * validation, transactions simulées), horloge du serveur fixée, aucune base réelle.
 */
import type { MyBracketPrediction, Role, SimulatedBracketMatch } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import {
  MatchesRepository,
  type StageFormatName,
  type StoredMatch,
  type StoredSlot,
} from "../src/matches/matches.repository";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { bracketsOf, MemoryMatchesRepository } from "./memory-matches";
import { createTestApp, type TestApp } from "./support";

/** Horloge du serveur fixée par le test : aucune attente réelle. */
class TestClock extends Clock {
  time = new Date("2026-12-14T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

const NOW = new Date("2026-12-14T18:00:00.000Z");
/** Début prévu des matchs : la phase se verrouille à cet instant. */
const START = new Date(NOW.getTime() + 3_600_000);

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
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(repo)],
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

function request(
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  payload?: object,
  role: Role | null = "spectator",
  headers: Record<string, string> = {},
) {
  return t.app.inject({
    method,
    url,
    payload,
    headers,
    cookies: role ? { sid: cookies[role] } : {},
  });
}

interface StageOptions {
  teams?: number;
  format?: StageFormatName;
  settings?: Record<string, unknown>;
  isPublic?: boolean;
  generate?: boolean;
  source?: "internal" | "startgg";
}

/** Étape générée par l'API, matchs planifiés à START (verrou de la phase). */
async function seedStage({
  teams = 4,
  format = "single_elimination",
  settings = { bestOf: 3 },
  isPublic = true,
  generate = true,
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
  repo.stages.set(stageId, { id: stageId, tournamentId, order: 1, format, settings });
  for (let i = 1; i <= teams; i++) {
    repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  if (generate) {
    const res = await request("POST", `/stages/${stageId}/matches/generate`, undefined, "admin");
    expect(res.statusCode, res.body).toBe(201);
    for (const m of repo.state.matches) {
      if (m.stageId === stageId && !m.slots.some((s) => s.isBye)) m.scheduledAt = START;
    }
  }
  if (source !== "internal") {
    repo.tournaments.set(tournamentId, {
      ...repo.tournaments.get(tournamentId)!,
      source,
      readOnly: true,
    });
  }
  return { tournamentId, stageId, match: (key: string) => matchAt(stageId, key) };
}

function matchAt(stageId: string, key: string): StoredMatch {
  const [round, number] = key.split(".").map(Number);
  return repo.state.matches.find(
    (m) => m.stageId === stageId && m.round === round && m.number === number,
  )!;
}

const participants = (m: StoredMatch) => m.slots.map((s) => s.participantId!) as [string, string];

const setMode = (stageId: string, mode: string, role: Role | null = "admin") =>
  request("PUT", `/stages/${stageId}/prediction-mode`, { mode }, role);

const putBracket = (stageId: string, picks: object[], role: Role | null = "spectator") =>
  request("PUT", `/stages/${stageId}/bracket-prediction`, { picks }, role);

const getBracket = (stageId: string, role: Role = "spectator") =>
  request("GET", `/stages/${stageId}/bracket-prediction`, undefined, role);

/** Meilleure tête de série (« t1 » < « t2 »…). */
const favourite = (m: SimulatedBracketMatch) => {
  const [a, b] = m.participants as [string, string];
  return Number(a.slice(1)) < Number(b.slice(1)) ? a : b;
};

/** Remplit tout l'arbre, tour après tour, avec `picker`, par l'API. */
async function fillBracket(
  stageId: string,
  picker: (m: SimulatedBracketMatch) => string = favourite,
  role: Role = "spectator",
): Promise<MyBracketPrediction> {
  let picks: { matchId: string; winnerTeamId: string }[] = [];
  for (;;) {
    const res = await putBracket(stageId, picks, role);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<MyBracketPrediction>();
    const open = body.bracket.filter((m) => m.state === "open");
    if (open.length === 0) return body;
    picks = [...picks, ...open.map((m) => ({ matchId: m.matchId, winnerTeamId: picker(m) }))];
  }
}

/** Manches gagnées par emplacement → manches dans l'ordre. */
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

const bracketRow = (role: Role, stageId: string) =>
  bracketsOf(repo.state).find((p) => p.userId === ids[role] && p.stageId === stageId);

describe("mode de pronostic d'une phase (critère 2)", () => {
  it("MATCH par défaut, lecture publique", async () => {
    const { stageId } = await seedStage();
    const res = await request("GET", `/stages/${stageId}/prediction-mode`, undefined, null);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      stageId,
      mode: "MATCH",
      format: "single_elimination",
      bracketAvailable: true,
      lock: { open: true, reason: "OUVERT", lockAt: START.toISOString() },
      serverTime: NOW.toISOString(),
    });
  });

  it("l'administrateur change le mode ; entrée d'audit ; même mode : rien de plus", async () => {
    const { stageId } = await seedStage();
    const res = await setMode(stageId, "BRACKET");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().mode).toBe("BRACKET");
    expect((await setMode(stageId, "BRACKET")).statusCode).toBe(200);
    expect((await setMode(stageId, "BOTH")).json().mode).toBe("BOTH");
    const audit = t.prisma.auditRows.filter((r) => r.action === "stage.predictionMode.changed");
    expect(audit).toMatchObject([
      {
        actorId: ids.admin,
        target: `stage:${stageId}`,
        before: { mode: "MATCH" },
        after: { mode: "BRACKET" },
      },
      { before: { mode: "BRACKET" }, after: { mode: "BOTH" } },
    ]);
    const read = await request("GET", `/stages/${stageId}/prediction-mode`);
    expect(read.json().mode).toBe("BOTH");
  });

  it("401 sans session, 403 pour un joueur ou un spectateur", async () => {
    const { stageId } = await seedStage();
    expect((await setMode(stageId, "BRACKET", null)).statusCode).toBe(401);
    expect((await setMode(stageId, "BRACKET", "player")).statusCode).toBe(403);
    expect((await setMode(stageId, "BRACKET", "spectator")).statusCode).toBe(403);
    expect((await request("GET", `/stages/${stageId}/prediction-mode`)).json().mode).toBe("MATCH");
  });

  it("409 PHASE_COMMENCEE à l'instant du verrou, permis une milliseconde avant", async () => {
    const { stageId } = await seedStage();
    clock.time = new Date(START.getTime() - 1);
    expect((await setMode(stageId, "BRACKET")).statusCode).toBe(200);
    clock.time = START;
    const res = await setMode(stageId, "BOTH");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "PHASE_COMMENCEE", lockAt: START.toISOString() });
    expect(
      t.prisma.auditRows.filter((r) => r.action === "stage.predictionMode.changed"),
    ).toHaveLength(1);
  });

  it("409 FORMAT_SANS_ARBRE pour BRACKET et BOTH ; MATCH reste permis", async () => {
    const { stageId } = await seedStage({ format: "swiss", generate: false });
    for (const mode of ["BRACKET", "BOTH"]) {
      const res = await setMode(stageId, mode);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("FORMAT_SANS_ARBRE");
    }
    expect((await setMode(stageId, "MATCH")).statusCode).toBe(200);
  });

  it("409 PHASE_NON_GENEREE quand les matchs n'existent pas encore", async () => {
    const { stageId } = await seedStage({ generate: false });
    const res = await setMode(stageId, "BRACKET");
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("PHASE_NON_GENEREE");
    expect(
      (await request("GET", `/stages/${stageId}/prediction-mode`)).json().bracketAvailable,
    ).toBe(false);
  });

  it("409 PRONOSTICS_EXISTANTS si le mode exclut une source déjà utilisée", async () => {
    const { stageId, match } = await seedStage();
    const m = match("1.1");
    await request("PUT", `/matches/${m.id}/prediction`, { winnerId: participants(m)[0] });
    const res = await setMode(stageId, "BRACKET");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "PRONOSTICS_EXISTANTS" });
    expect(res.json().message).toMatch(/1 pronostic\(s\) match par match/);
    expect((await setMode(stageId, "BOTH")).statusCode).toBe(200);
    await fillBracket(stageId);
    const back = await setMode(stageId, "MATCH");
    expect(back.statusCode).toBe(409);
    expect(back.json().message).toMatch(/pronostic\(s\) d'arbre/);
  });

  it("tournoi importé (lecture seule) : changement de mode autorisé", async () => {
    const { stageId } = await seedStage({ source: "startgg" });
    expect((await setMode(stageId, "BOTH")).statusCode).toBe(200);
  });

  it("404 pour une phase inconnue ; tournoi sur invitation : 404 en lecture", async () => {
    expect((await setMode("inconnue", "BRACKET")).statusCode).toBe(404);
    const { stageId } = await seedStage({ isPublic: false });
    expect((await request("GET", `/stages/${stageId}/prediction-mode`)).statusCode).toBe(404);
  });

  it("le mode est appliqué côté serveur aux deux sortes de pronostics", async () => {
    const { stageId, match } = await seedStage();
    const m = match("1.1");
    const matchPick = () =>
      request("PUT", `/matches/${m.id}/prediction`, { winnerId: participants(m)[0] });
    const bracketPick = () =>
      putBracket(stageId, [{ matchId: m.id, winnerTeamId: participants(m)[0] }]);

    // MATCH (défaut) : arbre refusé
    const refused = await bracketPick();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe("MODE_MATCH");
    expect((await matchPick()).statusCode).toBe(200);

    // BOTH : les deux acceptés
    expect((await setMode(stageId, "BOTH")).statusCode).toBe(200);
    expect((await matchPick()).statusCode).toBe(200);
    expect((await bracketPick()).statusCode).toBe(200);

    // BRACKET (sur une autre phase sans pronostic de match) : pronostic de match refusé
    const other = await seedStage();
    expect((await setMode(other.stageId, "BRACKET")).statusCode).toBe(200);
    const om = other.match("1.1");
    const res = await request("PUT", `/matches/${om.id}/prediction`, {
      winnerId: participants(om)[0],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("MODE_ARBRE");
    expect(repo.state.predictions.filter((p) => p.matchId === om.id)).toHaveLength(0);
  });
});

describe("barème des pronostics d'une phase (#175)", () => {
  const setScoring = (stageId: string, body: object, role: Role | null = "admin") =>
    request("PUT", `/stages/${stageId}/prediction-scoring`, body, role);
  const fixed = { winnerPoints: 3, exactScoreBonus: 1, progression: { type: "none" } };

  it("l'administrateur règle le barème : enregistré dans les réglages, inscrit à l'audit", async () => {
    const { stageId } = await seedStage();
    const res = await setScoring(stageId, fixed);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual(fixed);
    expect(repo.stages.get(stageId)?.settings).toMatchObject({ predictionScoring: fixed });
    expect(
      t.prisma.auditRows.filter((r) => r.action === "stage.predictionScoring.changed"),
    ).toMatchObject([
      {
        actorId: ids.admin,
        target: `stage:${stageId}`,
        before: { winnerPoints: 10, exactScoreBonus: 5 },
        after: fixed,
      },
    ]);
  });

  it("400 pour un barème invalide (message en français), rien n'est enregistré", async () => {
    const { stageId } = await seedStage();
    const res = await setScoring(stageId, { winnerPoints: -1, exactScoreBonus: 5 });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/winnerPoints/);
    expect(repo.stages.get(stageId)?.settings).not.toHaveProperty("predictionScoring");
  });

  it("401 sans session, 403 pour un joueur ou un spectateur, 404 pour une phase inconnue", async () => {
    const { stageId } = await seedStage();
    expect((await setScoring(stageId, fixed, null)).statusCode).toBe(401);
    expect((await setScoring(stageId, fixed, "player")).statusCode).toBe(403);
    expect((await setScoring(stageId, fixed, "spectator")).statusCode).toBe(403);
    expect((await setScoring("inconnue", fixed)).statusCode).toBe(404);
  });

  it("409 une fois la phase verrouillée : des points acquis ne changent pas de règle", async () => {
    const { stageId } = await seedStage();
    clock.time = START;
    const res = await setScoring(stageId, fixed);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "PHASE_COMMENCEE" });
  });
});

describe("saisie d'un arbre complet (critère 1)", () => {
  async function bracketStage(options: StageOptions = {}) {
    const stage = await seedStage(options);
    expect((await setMode(stage.stageId, "BRACKET")).statusCode).toBe(200);
    return stage;
  }

  it("enregistre tout l'arbre d'un coup, avec l'arbre simulé et le champion", async () => {
    const { stageId, match } = await bracketStage({ teams: 8 });
    const body = await fillBracket(stageId);
    expect(body.completeness).toEqual({
      picked: 7,
      expected: 7,
      complete: true,
      missingMatchIds: [],
    });
    expect(body.championId).toBe("t1");
    expect(body.picks).toHaveLength(7);
    const final = body.bracket.find((m) => m.matchId === match("3.1").id)!;
    expect(final).toMatchObject({
      participants: ["t1", "t2"],
      state: "picked",
      roundIndex: 3,
      roundPoints: 20,
    });
    expect(body.points).toEqual({ total: null, max: 90, breakdown: [] });
    expect(body.warnings).toEqual([]);
  });

  it("remplacement complet et idempotent ; createdAt ne change jamais", async () => {
    const { stageId, match } = await bracketStage();
    const m1 = match("1.1");
    const m2 = match("1.2");
    const first = [{ matchId: m1.id, winnerTeamId: participants(m1)[0] }];
    const a = (await putBracket(stageId, first)).json<MyBracketPrediction>();
    const b = (await putBracket(stageId, first)).json<MyBracketPrediction>();
    expect(b.picks).toEqual(a.picks);
    expect(b.createdAt).toBe(a.createdAt);
    const second = [{ matchId: m2.id, winnerTeamId: participants(m2)[1] }];
    const c = (await putBracket(stageId, second)).json<MyBracketPrediction>();
    expect(c.picks).toEqual(second);
    expect(bracketsOf(repo.state)).toHaveLength(1);
  });

  it("saisie partielle acceptée, complétude exacte", async () => {
    const { stageId, match } = await bracketStage({ teams: 8 });
    const m = match("1.1");
    const res = await putBracket(stageId, [{ matchId: m.id, winnerTeamId: participants(m)[0] }]);
    expect(res.statusCode).toBe(200);
    const { completeness } = res.json<MyBracketPrediction>();
    expect(completeness).toMatchObject({ picked: 1, expected: 7, complete: false });
    expect(completeness.missingMatchIds).toHaveLength(6);
    expect(completeness.missingMatchIds).not.toContain(m.id);
  });

  it("400 avec la liste des choix invalides, rien n'est enregistré", async () => {
    const { stageId, match } = await bracketStage({ teams: 3 }); // t1 exempté au tour 1
    const bye = match("1.1");
    const m = match("1.2");
    const final = match("2.1");
    const res = await putBracket(stageId, [
      { matchId: "inconnu", winnerTeamId: "t1" },
      { matchId: bye.id, winnerTeamId: "t1" },
      { matchId: m.id, winnerTeamId: "t1" },
      { matchId: m.id, winnerTeamId: "t2" },
      { matchId: m.id, winnerTeamId: "t3" },
      { matchId: final.id, winnerTeamId: "t2" },
    ]);
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.message).toMatch(/Pronostic d'arbre refusé/);
    expect(body.picks.map((p: { index: number; code: string }) => [p.index, p.code])).toEqual([
      [0, "unknown_match"],
      [1, "bye_match"],
      [2, "team_not_in_match"],
      [3, "duplicate_pick"],
      [4, "duplicate_pick"],
      // Le choix refusé ne propage pas : la finale attend encore un participant
      [5, "participants_unknown"],
    ]);
    expect(bracketsOf(repo.state)).toHaveLength(0);
  });

  it("choix contradictoires refusés (équipe éliminée plus tôt d'après mes choix)", async () => {
    const { stageId, match } = await bracketStage();
    const [m1, m2, final] = [match("1.1"), match("1.2"), match("2.1")];
    const res = await putBracket(stageId, [
      { matchId: m1.id, winnerTeamId: participants(m1)[1] },
      { matchId: m2.id, winnerTeamId: participants(m2)[0] },
      { matchId: final.id, winnerTeamId: participants(m1)[0] },
    ]);
    expect(res.statusCode).toBe(400);
    expect(res.json().picks).toMatchObject([
      { index: 2, code: "team_not_in_match", matchId: final.id },
    ]);
  });

  it("corps mal formé ou heure du client : 400, champ inconnu refusé", async () => {
    const { stageId } = await bracketStage();
    const res = await request("PUT", `/stages/${stageId}/bracket-prediction`, {
      picks: [],
      now: "2020-01-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([{ field: "now", message: "Champ inconnu." }]);
    expect(
      (await request("PUT", `/stages/${stageId}/bracket-prediction`, { picks: [{}] })).statusCode,
    ).toBe(400);
  });

  it("verrou de la phase : permis 1 ms avant, 409 à l'instant exact ; en-têtes ignorés", async () => {
    const { stageId, match } = await bracketStage();
    const m = match("1.1");
    const picks = [{ matchId: m.id, winnerTeamId: participants(m)[0] }];
    clock.time = new Date(START.getTime() - 1);
    expect((await putBracket(stageId, picks)).statusCode).toBe(200);
    clock.time = START;
    const res = await request(
      "PUT",
      `/stages/${stageId}/bracket-prediction`,
      { picks: [] },
      "spectator",
      { date: "Mon, 14 Dec 2026 17:00:00 GMT", "x-request-time": NOW.toISOString() },
    );
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "PHASE_COMMENCEE", lockAt: START.toISOString() });
    expect(bracketRow("spectator", stageId)!.picks).toEqual(picks);
  });

  it("un match lancé verrouille aussi la phase", async () => {
    const { stageId, match } = await bracketStage();
    repo.state.matches.find((m) => m.id === match("1.2").id)!.status = "live";
    expect((await putBracket(stageId, [])).json().code).toBe("PHASE_COMMENCEE");
  });

  it("suppression avant le verrou (204), refusée après (409), absente (404)", async () => {
    const { stageId } = await bracketStage();
    await fillBracket(stageId, favourite, "player");
    await fillBracket(stageId, favourite, "spectator");
    expect((await request("DELETE", `/stages/${stageId}/bracket-prediction`)).statusCode).toBe(204);
    expect((await request("DELETE", `/stages/${stageId}/bracket-prediction`)).statusCode).toBe(404);
    clock.time = START;
    const res = await request(
      "DELETE",
      `/stages/${stageId}/bracket-prediction`,
      undefined,
      "player",
    );
    expect(res.statusCode).toBe(409);
    expect(bracketRow("player", stageId)).toBeDefined();
  });

  it("chacun ne voit et ne modifie que son pronostic, avant comme après le verrou", async () => {
    const { stageId } = await bracketStage();
    const mine = await fillBracket(stageId, favourite, "player");
    expect((await getBracket(stageId, "spectator")).statusCode).toBe(404);
    await putBracket(stageId, [], "spectator");
    expect(bracketRow("player", stageId)!.picks).toEqual(mine.picks);
    const spectator = (await getBracket(stageId, "spectator")).json<MyBracketPrediction>();
    expect(spectator.picks).toEqual([]);
    // Aucune route de l'issue ne prend d'identifiant d'utilisateur ni ne liste les autres
    const mode = await request("GET", `/stages/${stageId}/prediction-mode`, undefined, null);
    expect(JSON.stringify(mode.json())).not.toContain("picks");
    expect((await getBracket(stageId, "admin")).statusCode).toBe(404);
  });

  it("401 sans session ; 404 pour un tournoi sur invitation", async () => {
    const { stageId } = await bracketStage();
    expect((await putBracket(stageId, [], null)).statusCode).toBe(401);
    expect(
      (await request("GET", `/stages/${stageId}/bracket-prediction`, undefined, null)).statusCode,
    ).toBe(401);
    const hidden = await seedStage({ isPublic: false });
    expect((await setMode(hidden.stageId, "BRACKET")).statusCode).toBe(200);
    expect((await putBracket(hidden.stageId, [])).statusCode).toBe(404);
  });

  it("élimination double : reset attendu seulement si le vainqueur de la grande finale vient des perdants", async () => {
    const { stageId } = await bracketStage({ format: "double_elimination" });
    const favourites = await fillBracket(stageId);
    const reset = favourites.bracket.find((m) => m.isReset)!;
    expect(reset.state).toBe("skipped");
    expect(favourites.completeness.complete).toBe(true);
    expect(favourites.completeness.expected).toBe(6);

    const underdog = await fillBracket(stageId, (m) =>
      m.bracket === "grand_final" ? m.participants[1]! : favourite(m),
    );
    const played = underdog.bracket.find((m) => m.isReset)!;
    expect(played.state).toBe("picked");
    expect(underdog.completeness).toMatchObject({ expected: 7, complete: true });
    expect(underdog.championId).toBe(played.pickedWinnerId);
  });
});

describe("attribution des points (recalcul)", () => {
  /** 4 équipes, mode BRACKET, le spectateur choisit les favoris partout (t1 champion). */
  async function scoredStage(mode = "BRACKET") {
    const stage = await seedStage();
    expect((await setMode(stage.stageId, mode)).statusCode).toBe(200);
    await fillBracket(stage.stageId);
    return stage;
  }

  it("résultat saisi → points d'arbre attribués dans la même transaction", async () => {
    const { stageId, match } = await scoredStage();
    expect((await enter(match("1.1").id, [2, 0])).statusCode).toBe(201);
    expect(bracketRow("spectator", stageId)!.points).toBe(10);
    await enter(match("1.2").id, [0, 2]); // t3 bat t2 : choix faux
    await enter(match("2.1").id, [2, 1]); // t1 bat t3 en finale : juste malgré l'adversaire
    const body = (await getBracket(stageId)).json<MyBracketPrediction>();
    expect(body.points.total).toBe(10 + 0 + 15);
    expect(body.points.breakdown.map((b) => b.status)).toEqual(["correct", "wrong", "correct"]);
    expect(body.summary).toEqual({ matchPoints: null, bracketPoints: 25, total: 25 });
  });

  it("correction → points recalculés ; invalidation → points retirés", async () => {
    const { stageId, match } = await scoredStage();
    const semi = match("1.1");
    await enter(semi.id, [2, 0]);
    await enter(match("1.2").id, [2, 0]);
    await enter(match("2.1").id, [2, 0]);
    expect(bracketRow("spectator", stageId)!.points).toBe(10 + 10 + 15);

    const res = await request(
      "POST",
      `/matches/${semi.id}/result/correct`,
      { games: games([0, 2]), reason: "Erreur de saisie", confirmInvalidation: true },
      "admin",
    );
    expect(res.statusCode, res.body).toBe(201);
    const row = bracketRow("spectator", stageId)!;
    // Demie 1 fausse (0), demie 2 juste (10), finale invalidée (pending, 0)
    expect(row.points).toBe(10);
    expect(row.pointsBreakdown!.map((b) => b.status)).toEqual(["wrong", "correct", "pending"]);
  });

  it("mode BOTH : deux sources indépendantes, additionnées dans le résumé", async () => {
    const { stageId, match } = await seedStage();
    await setMode(stageId, "BOTH");
    const semi = match("1.1");
    await request("PUT", `/matches/${semi.id}/prediction`, {
      winnerId: participants(semi)[0],
      score: [2, 0],
    });
    await fillBracket(stageId);
    await enter(semi.id, [2, 0]);
    const body = (await getBracket(stageId)).json<MyBracketPrediction>();
    expect(body.summary).toEqual({ matchPoints: 15, bracketPoints: 10, total: 25 });
  });

  it("atomicité : une panne à l'écriture des points d'arbre n'écrit rien", async () => {
    const { stageId, match } = await scoredStage();
    repo.failOnBracketPoints = true;
    const res = await enter(match("1.1").id, [2, 0]);
    expect(res.statusCode).toBe(500);
    expect(repo.state.events).toHaveLength(0);
    expect(match("1.1").status).toBe("scheduled");
    expect(bracketRow("spectator", stageId)!.points).toBeNull();
    repo.failOnBracketPoints = false;
    expect((await enter(match("1.1").id, [2, 0])).statusCode).toBe(201);
    expect(bracketRow("spectator", stageId)!.points).toBe(10);
  });

  it("recalcul idempotent : relancé, il ne réécrit aucun pronostic d'arbre", async () => {
    const { stageId, match } = await scoredStage();
    await enter(match("1.1").id, [2, 0]);
    const before = structuredClone(bracketRow("spectator", stageId));
    const res = await request("POST", `/stages/${stageId}/recompute`, undefined, "admin");
    expect(res.statusCode).toBe(200);
    expect(bracketRow("spectator", stageId)).toEqual(before);
  });
});

describe("tournoi importé et synchronisé", () => {
  const slot = (participantId: string | null, from: StoredSlot["from"] = null): StoredSlot => ({
    participantId,
    seed: null,
    isBye: false,
    from,
    fromResult: from ? "winner" : null,
    score: null,
  });

  /** Arbre start.gg de 4 inscrits, décrit par ses liens (jamais régénéré par le moteur). */
  function importedStage() {
    const tournamentId = repo.id("tournament");
    repo.tournaments.set(tournamentId, {
      id: tournamentId,
      gameId: "jeu",
      source: "startgg",
      readOnly: true,
    });
    const stageId = repo.id("stage");
    repo.stages.set(stageId, {
      id: stageId,
      tournamentId,
      order: 1,
      format: "single_elimination",
      settings: { bestOf: 1, winnersRoundCount: 2 },
      predictionMode: "BRACKET",
    });
    const base = {
      stageId,
      bestOf: 1,
      status: "scheduled" as const,
      scheduledAt: START,
      startedAt: null,
      games: [],
    };
    const matches: StoredMatch[] = [
      { ...base, id: "set-a", round: 1, number: 1, slots: [slot("e1"), slot("e4")] },
      { ...base, id: "set-b", round: 1, number: 2, slots: [slot("e2"), slot("e3")] },
      {
        ...base,
        id: "set-f",
        round: 2,
        number: 1,
        slots: [slot(null, { round: 1, number: 1 }), slot(null, { round: 1, number: 2 })],
      },
    ];
    repo.state.matches.push(...matches);
    return stageId;
  }

  const synced = (matchId: string, winnerId: string, players: [string, string], at: Date) => ({
    id: repo.id("event"),
    matchId,
    type: "SYNCED" as const,
    source: "STARTGG" as const,
    actorId: null,
    createdAt: at,
    payload: {
      winnerId,
      gamesWon: winnerId === players[0] ? [1, 0] : [0, 1],
      games: [],
      participants: players,
    },
  });

  it("simulation par les liens, puis points attribués par le recalcul d'un résultat synchronisé", async () => {
    const stageId = importedStage();
    const body = await fillBracket(stageId, (m) => m.participants[0]!);
    expect(body.completeness.complete).toBe(true);
    expect(body.championId).toBe("e1");

    clock.time = new Date(START.getTime() + 1000);
    repo.state.events.push(synced("set-a", "e1", ["e1", "e4"], clock.time));
    repo.state.events.push(synced("set-b", "e3", ["e2", "e3"], new Date(clock.time.getTime() + 1)));
    const res = await request("POST", `/stages/${stageId}/recompute`, undefined, "admin");
    expect(res.statusCode, res.body).toBe(200);
    const after = (await getBracket(stageId)).json<MyBracketPrediction>();
    expect(after.points.total).toBe(10);
    expect(after.points.breakdown.map((b) => b.status)).toEqual(["correct", "wrong", "pending"]);
  });

  it("structure modifiée par la source : choix invalides signalés, rien n'est supprimé", async () => {
    const stageId = importedStage();
    const saved = await fillBracket(stageId, (m) => m.participants[0]!);
    // La source retire le set B (gardé, marqué) et change un inscrit du set A
    const setB = repo.state.matches.find((m) => m.id === "set-b")!;
    setB.sourceRemovedAt = NOW;
    setB.number = -1;
    repo.state.matches.find((m) => m.id === "set-a")!.slots[0] = slot("e5");

    const res = await getBracket(stageId);
    expect(res.statusCode).toBe(200);
    const body = res.json<MyBracketPrediction>();
    expect(body.picks).toEqual(saved.picks);
    expect(bracketRow("spectator", stageId)!.picks).toEqual(saved.picks);
    expect(body.warnings.map((w) => [w.matchId, w.code])).toEqual([
      ["set-a", "team_not_in_match"],
      ["set-b", "match_removed"],
      // e1 n'est plus inscrit nulle part dans la phase
      ["set-f", "team_not_in_match"],
    ]);
    expect(body.completeness.complete).toBe(false);
  });
});

describe("contrat OpenAPI", () => {
  it("décrit les routes ajoutées avec tous leurs codes", () => {
    const doc = createOpenApiDocument(t.app);
    const routes = {
      "/stages/{stageId}/prediction-mode": {
        get: ["200", "404"],
        put: ["200", "400", "401", "403", "404", "409"],
      },
      "/stages/{stageId}/bracket-prediction": {
        put: ["200", "400", "401", "403", "404", "409"],
        get: ["200", "401", "403", "404"],
        delete: ["204", "401", "403", "404", "409"],
      },
    } as const;
    for (const [path, methods] of Object.entries(routes)) {
      for (const [method, codes] of Object.entries(methods)) {
        const operation = doc.paths[path]?.[method as "get" | "put" | "delete"];
        expect(operation, `${method} ${path}`).toBeDefined();
        expect(Object.keys(operation!.responses).sort()).toEqual([...codes].sort());
        expect(operation!.summary).toBeTruthy();
        expect(operation!.tags).toEqual(["pronostics"]);
      }
    }
    expect(doc.paths["/stages/{stageId}/bracket-prediction"]?.put?.requestBody).toBeDefined();
    expect(doc.components?.schemas?.MyBracketPredictionDto).toBeDefined();
    const stageDto = doc.components?.schemas?.StageMatchesDto as { properties?: object };
    expect(stageDto.properties).toHaveProperty("predictionMode");
  });
});
