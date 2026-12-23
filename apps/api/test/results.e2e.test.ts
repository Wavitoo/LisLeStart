/**
 * Issue #49 : résultats en événements, recalcul depuis l'historique et correction en cascade.
 * API complète (gardes, validation, transactions simulées) sur le dépôt en mémoire.
 */
import type { StatDefinitionInput } from "@lislestart/engine";
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { AuditService } from "../src/audit/audit.service";
import { hashPassword } from "../src/auth/password";
import { MatchesRepository, type StageFormatName } from "../src/matches/matches.repository";
import type { MatchView, StageMatchesView } from "../src/matches/matches.service";
import { MemoryMatchesRepository } from "./memory-matches";
import { createTestApp, type TestApp } from "./support";

let t: TestApp;
let repo: MemoryMatchesRepository;
let cookies: Record<Role, string>;
let adminId: string;

const STATS: StatDefinitionInput[] = [
  { key: "kills", label: "Éliminations", kind: "NUMBER", choices: [] },
  { key: "carte", label: "Carte", kind: "CHOICE", choices: ["Dust2", "Mirage"] },
];

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  t = await createTestApp([], {}, [[MatchesRepository, repo]]);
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
    if (role === "admin") adminId = user.id;
    repo.displayNames.set(user.id, user.displayName);
    cookies[role] = await t.sessions.create(user.id);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t.app.close();
});

/** Tournoi interne fictif : équipes « Équipe 1…n » (seed = numéro). */
function seedStage(teams: number, format: StageFormatName = "single_elimination"): string {
  const tournamentId = repo.id("tournament");
  const gameId = repo.id("game");
  repo.tournaments.set(tournamentId, {
    id: tournamentId,
    gameId,
    source: "internal",
    readOnly: false,
  });
  repo.statistics.set(gameId, STATS);
  const stageId = repo.id("stage");
  repo.stages.set(stageId, {
    id: stageId,
    tournamentId,
    order: 1,
    format,
    settings: { bestOf: 1 },
  });
  for (let i = 1; i <= teams; i++) {
    repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  return stageId;
}

const request = (
  method: "GET" | "POST",
  url: string,
  payload?: object,
  role: Role | null = "admin",
) => t.app.inject({ method, url, payload, cookies: role ? { sid: cookies[role] } : {} });

async function generate(stageId: string): Promise<StageMatchesView> {
  const res = await request("POST", `/stages/${stageId}/matches/generate`);
  expect(res.statusCode).toBe(201);
  return res.json();
}

const view = async (stageId: string): Promise<StageMatchesView> =>
  (await request("GET", `/stages/${stageId}/matches`)).json();

const game = (winner: 0 | 1, carte = "Dust2") => ({
  scores: winner === 0 ? [13, 7] : [7, 13],
  stats: { carte },
});

const enter = (matchId: string, winner: 0 | 1) =>
  request("POST", `/matches/${matchId}/result`, { games: [game(winner)] });

const correct = (matchId: string, body: object, role: Role | null = "admin") =>
  request("POST", `/matches/${matchId}/result/correct`, body, role);

const find = (v: StageMatchesView, round: number, number: number) =>
  v.matches.find((m) => m.round === round && m.number === number)!;

/** Le plus petit seed gagne. */
const favourite = (m: MatchView): 0 | 1 =>
  (m.slots[0]!.seed ?? 99) < (m.slots[1]!.seed ?? 99) ? 0 : 1;

/** Joue les matchs prêts tant que `until` le permet ; `pick` choisit l'emplacement vainqueur. */
async function play(
  stageId: string,
  until: (m: MatchView) => boolean = () => true,
  pick: (m: MatchView) => 0 | 1 = favourite,
): Promise<StageMatchesView> {
  for (let guard = 0; guard < 100; guard++) {
    const v = await view(stageId);
    const ready = v.matches.find((m) => m.state === "ready" && until(m));
    if (!ready) return v;
    const res = await enter(ready.id, pick(ready));
    expect(res.statusCode, res.body).toBe(201);
  }
  throw new Error("Étape jamais terminée");
}

/** État dérivé, comparable entre deux calculs. */
const derived = () =>
  repo.state.matches
    .map(({ id, status, slots, games }) => ({ id, status, slots, games }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));

const audit = (action: string) => t.prisma.auditRows.filter((r) => r.action === action);

describe("critère 1 : chaque résultat est un ResultEvent horodaté avec sa source", () => {
  it("la saisie enregistre type, source, auteur, date et résultat complet", async () => {
    const stageId = seedStage(4);
    const [m1] = (await generate(stageId)).matches;
    const res = await request("POST", `/matches/${m1!.id}/result`, {
      games: [game(0, "Mirage"), { scores: [3, 13], stats: { kills: 4 } }, game(0)],
    });
    expect(res.statusCode).toBe(400); // BO1 : manche après la victoire
    expect((await enter(m1!.id, 1)).statusCode).toBe(201);

    const [event] = repo.state.events;
    expect(event).toEqual({
      id: expect.any(String),
      matchId: m1!.id,
      type: "ENTERED",
      source: "INTERNAL",
      actorId: adminId,
      createdAt: expect.any(Date),
      payload: {
        participants: ["t1", "t4"],
        winnerId: "t4",
        gamesWon: [0, 1],
        games: [{ number: 1, scores: [7, 13], winnerSlot: 1, stats: { carte: "Dust2" } }],
      },
    });
  });

  it("l'historique ne perd jamais d'événement et se lit dans l'ordre chronologique", async () => {
    const stageId = seedStage(4);
    await generate(stageId);
    await play(stageId);
    const [m1] = (await view(stageId)).matches;
    const corrected = await correct(m1!.id, {
      games: [{ scores: [13, 1], stats: { carte: "Mirage" } }],
      reason: "Score mal recopié",
    });
    expect(corrected.statusCode, corrected.body).toBe(201);

    const res = await request("GET", `/stages/${stageId}/events`);
    expect(res.statusCode).toBe(200);
    const events = res.json() as { id: string; type: string; createdAt: string }[];
    expect(events.map((e) => e.type)).toEqual(["ENTERED", "ENTERED", "ENTERED", "CORRECTED"]);
    const dates = events.map((e) => Date.parse(e.createdAt));
    expect(dates).toEqual([...dates].sort((a, b) => a - b));
    expect(new Set(dates).size).toBe(4); // dates strictement croissantes sous le verrou
    expect(events[0]).toMatchObject({
      source: "INTERNAL",
      actor: { id: adminId, displayName: "Compte admin" },
    });

    const ofMatch = (await request("GET", `/matches/${m1!.id}/events`)).json();
    expect(ofMatch.map((e: { type: string }) => e.type)).toEqual(["ENTERED", "CORRECTED"]);
    expect(ofMatch[1].payload).toMatchObject({ reason: "Score mal recopié", gamesWon: [1, 0] });
  });

  it("404 pour l'historique d'un match ou d'une étape inconnus", async () => {
    expect((await request("GET", "/matches/inconnu/events")).statusCode).toBe(404);
    expect((await request("GET", "/stages/inconnue/events")).statusCode).toBe(404);
  });
});

describe("critère 2 : l'état d'une étape se recalcule depuis l'historique", () => {
  it.each(["single_elimination", "double_elimination"] as const)(
    "%s : le recalcul retrouve exactement l'état de la saisie incrémentale, et est idempotent",
    async (format) => {
      const stageId = seedStage(8, format);
      await generate(stageId);
      await play(
        stageId,
        () => true,
        (m) => (m.round % 2 === 0 ? 1 - favourite(m) : favourite(m)) as 0 | 1,
      );
      const incremental = derived();
      const championBefore = (await view(stageId)).championId;
      expect(championBefore).not.toBeNull();

      for (let i = 0; i < 2; i++) {
        const res = await request("POST", `/stages/${stageId}/recompute`);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ stageId, changed: [], invalidated: [] });
        expect(derived()).toEqual(incremental);
      }
    },
  );

  it("reconstruit l'état dérivé effacé à la main (les événements restent)", async () => {
    const stageId = seedStage(6, "double_elimination");
    await generate(stageId);
    await play(stageId);
    const incremental = derived();
    const events = structuredClone(repo.state.events);

    // On efface tout ce qui découle des résultats : statuts, scores, manches, qualifiés
    for (const m of repo.state.matches) {
      m.status = "scheduled";
      m.games = [];
      m.slots = m.slots.map((s) => ({
        ...s,
        score: null,
        ...(m.round === 1 ? {} : { participantId: null, seed: null }),
      }));
    }
    const res = await request("POST", `/stages/${stageId}/recompute`);
    expect(res.statusCode).toBe(200);
    expect(res.json().changed.length).toBeGreaterThan(0);
    expect(res.json().invalidated).toEqual([]);
    expect(derived()).toEqual(incremental);
    expect(repo.state.events).toEqual(events);
  });
});

describe("critère 3 : correction en cours de tournoi (élimination simple, 8 équipes)", () => {
  /** Quarts et demies joués (le favori gagne), finale pas encore jouée. */
  async function semisPlayed() {
    const stageId = seedStage(8);
    await generate(stageId);
    const v = await play(stageId, (m) => m.round <= 2);
    return {
      stageId,
      qf1: find(v, 1, 1),
      sf1: find(v, 2, 1),
      sf2: find(v, 2, 2),
      final: find(v, 3, 1),
    };
  }
  const flip = { games: [game(1)], reason: "Erreur de saisie : l'équipe 8 a gagné." };

  it("sans confirmation : 409 avec la liste exacte des impacts, rien n'est écrit", async () => {
    const { qf1, sf1, final } = await semisPlayed();
    const before = structuredClone(repo.state);
    const auditBefore = t.prisma.auditRows.length;

    const res = await correct(qf1.id, flip);
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body).toMatchObject({ statusCode: 409, code: "invalidation_required" });
    expect(body.message).toMatch(/invalide 1 résultat.*confirmInvalidation/);
    expect(body.impacts).toEqual([
      {
        matchId: sf1.id,
        round: 2,
        number: 1,
        bracket: null,
        bracketRound: 2,
        eventId: repo.state.events.find((e) => e.matchId === sf1.id)!.id,
        winnerId: "t1",
        // t1 a gagné la demie : le moteur l'écarte lui-même (t1 ne joue plus ce match)
        code: "winner_not_in_match",
        message: expect.stringMatching(/« t1 » ne joue pas/),
      },
    ]);
    expect(body.changed.sort()).toEqual([qf1.id, sf1.id, final.id].sort());
    expect(repo.state).toEqual(before);
    expect(t.prisma.auditRows).toHaveLength(auditBefore);
  });

  it("avec confirmation : recalcul, demie remise à zéro, historique et audit conservés", async () => {
    const { stageId, qf1, sf1, sf2, final } = await semisPlayed();
    const sf1Event = repo.state.events.find((e) => e.matchId === sf1.id)!;

    const res = await correct(qf1.id, { ...flip, confirmInvalidation: true });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.match).toMatchObject({ id: qf1.id, status: "done", winnerId: "t8" });
    expect(body.match.slots.map((s: { score: number }) => s.score)).toEqual([0, 1]);
    expect(body.changed.map((m: MatchView) => m.id).sort()).toEqual(
      [qf1.id, sf1.id, final.id].sort(),
    );
    expect(body.invalidated).toEqual([
      expect.objectContaining({
        matchId: sf1.id,
        eventId: sf1Event.id,
        code: "winner_not_in_match",
      }),
    ]);

    const v = await view(stageId);
    expect(find(v, 2, 1)).toMatchObject({ status: "scheduled", state: "ready", games: [] });
    expect(find(v, 2, 1).slots.map((s) => [s.participantId, s.score])).toEqual([
      ["t8", null],
      ["t4", null],
    ]);
    expect(find(v, 2, 2)).toEqual(sf2); // l'autre demie n'est pas touchée
    expect(find(v, 3, 1).slots.map((s) => s.participantId)).toEqual([null, "t2"]);

    // L'événement de la demie reste dans l'historique
    expect(repo.state.events.some((e) => e.id === sf1Event.id)).toBe(true);
    expect(repo.state.events).toHaveLength(7);

    expect(audit("score.corrected")).toEqual([
      expect.objectContaining({
        actorId: adminId,
        target: `match:${qf1.id}`,
        before: expect.objectContaining({ winnerId: "t1", gamesWon: [1, 0] }),
        after: expect.objectContaining({
          winnerId: "t8",
          gamesWon: [0, 1],
          reason: flip.reason,
          invalidated: [sf1.id],
        }),
      }),
    ]);
    const correctionId = repo.state.events.at(-1)!.id;
    expect(audit("result.invalidated")).toEqual([
      expect.objectContaining({
        actorId: adminId,
        target: `match:${sf1.id}`,
        before: expect.objectContaining({ status: "done", eventId: sf1Event.id, winnerId: "t1" }),
        after: expect.objectContaining({ status: "scheduled", causeEventId: correctionId }),
      }),
    ]);

    // On ressaisit la demie invalidée puis la finale : le tournoi se termine
    const done = await play(stageId);
    expect(done.championId).not.toBeNull();
    expect(done.matches.every((m) => m.status === "done")).toBe(true);
  });

  it("demie gagnée par l'équipe qui joue encore : écartée quand même (participants changés)", async () => {
    const stageId = seedStage(8);
    await generate(stageId);
    // t4 bat t1 en demie : après la correction du quart, t4 jouerait encore cette demie
    const v = await play(
      stageId,
      (m) => m.round <= 2,
      (m) => (m.round === 2 && m.number === 1 ? 1 : favourite(m)),
    );
    const res = await correct(find(v, 1, 1).id, flip);
    expect(res.statusCode).toBe(409);
    expect(res.json().impacts).toEqual([
      expect.objectContaining({
        matchId: find(v, 2, 1).id,
        winnerId: "t4",
        code: "participants_changed",
        message: expect.stringMatching(/M2\.1 n'oppose plus les participants .*t1 contre t4/),
      }),
    ]);
  });

  it("correction qui ne change pas le vainqueur : aucun impact en aval", async () => {
    const { stageId, qf1, sf1 } = await semisPlayed();
    const before = await view(stageId);
    const res = await correct(qf1.id, {
      games: [{ scores: [13, 11], stats: { carte: "Mirage", kills: 20 } }],
      reason: "Statistiques complétées",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().invalidated).toEqual([]);
    expect(res.json().changed.map((m: MatchView) => m.id)).toEqual([qf1.id]);
    const after = await view(stageId);
    expect(find(after, 1, 1).games).toEqual([
      { number: 1, scores: [13, 11], winnerSlot: 0, stats: { carte: "Mirage", kills: 20 } },
    ]);
    expect(find(after, 2, 1)).toEqual(find(before, 2, 1));
    expect(after.matches.filter((m) => m.id !== qf1.id)).toEqual(
      before.matches.filter((m) => m.id !== qf1.id),
    );
    expect(audit("result.invalidated")).toHaveLength(0);
    expect(sf1.status).toBe("done");
  });

  it("le vainqueur change mais l'aval n'est pas joué : pas de 409, le nouveau vainqueur avance", async () => {
    const stageId = seedStage(8);
    await generate(stageId);
    const v = await play(stageId, (m) => m.round === 1);
    const res = await correct(find(v, 1, 1).id, flip);
    expect(res.statusCode).toBe(201);
    expect(res.json().invalidated).toEqual([]);
    expect(find(await view(stageId), 2, 1).slots.map((s) => s.participantId)).toEqual(["t8", "t4"]);
  });
});

describe("élimination double à 8 équipes", () => {
  it("le perdant qui descend change : le match des perdants joué est invalidé", async () => {
    const stageId = seedStage(8, "double_elimination");
    await generate(stageId);
    // Tour 1 des gagnants, puis tour 1 des perdants (alimenté par les perdants du tour 1)
    let v = await play(stageId, (m) => m.round === 1);
    const wb1 = find(v, 1, 1); // t1 contre t8, t8 descend
    const lb = v.matches.find((m) =>
      m.slots.some((s) => s.from?.round === 1 && s.from.number === 1 && s.fromResult === "loser"),
    )!;
    v = await play(stageId, (m) => m.id === lb.id);
    expect(find(v, lb.round, lb.number).status).toBe("done");

    const refused = await correct(wb1.id, { games: [game(1)], reason: "Vainqueur inversé" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().impacts).toEqual([
      expect.objectContaining({ matchId: lb.id, bracket: "losers", code: "participants_changed" }),
    ]);

    const res = await correct(wb1.id, {
      games: [game(1)],
      reason: "Vainqueur inversé",
      confirmInvalidation: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    v = await view(stageId);
    const relegated = find(v, lb.round, lb.number);
    expect(relegated).toMatchObject({ status: "scheduled", state: "ready", games: [] });
    expect(relegated.slots.map((s) => s.participantId)).toContain("t1"); // t1 descend désormais
    expect((await play(stageId)).championId).not.toBeNull();
  });

  it("grande finale : la correction crée le reset, puis le supprime (reset joué invalidé)", async () => {
    const stageId = seedStage(8, "double_elimination");
    await generate(stageId);
    let v = await play(stageId); // le champion des gagnants (t1) remporte la grande finale
    const gf = v.matches.find((m) => m.bracket === "grand_final" && m.state === "done")!;
    const reset = v.matches.find((m) => m.bracket === "grand_final" && m.id !== gf.id)!;
    expect(reset).toMatchObject({ state: "skipped", status: "done" });

    // 1. Le bracket des perdants gagne la grande finale : le reset devient jouable
    let res = await correct(gf.id, { games: [game(1)], reason: "Score inversé" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().invalidated).toEqual([]);
    v = await view(stageId);
    expect(find(v, reset.round, reset.number)).toMatchObject({
      state: "ready",
      status: "scheduled",
    });
    expect(v.championId).toBeNull();
    expect((await enter(reset.id, 1)).statusCode).toBe(201);

    // 2. Retour à la victoire du champion des gagnants : le reset joué ne tient plus
    res = await correct(gf.id, { games: [game(0)], reason: "Finalement, score d'origine" });
    expect(res.statusCode).toBe(409);
    expect(res.json().impacts).toEqual([
      expect.objectContaining({ matchId: reset.id, code: "reset_not_needed" }),
    ]);
    res = await correct(gf.id, {
      games: [game(0)],
      reason: "Finalement, score d'origine",
      confirmInvalidation: true,
    });
    expect(res.statusCode).toBe(201);
    v = await view(stageId);
    expect(find(v, reset.round, reset.number)).toMatchObject({
      state: "skipped",
      status: "done",
      games: [],
    });
    expect(v.championId).toBe("t1");
  });
});

describe("exempts", () => {
  it.each([5, 6])("%i équipes : une correction ne touche pas aux exempts", async (teams) => {
    const stageId = seedStage(teams);
    await generate(stageId);
    const v = await play(stageId);
    const byes = v.matches.filter((m) => m.state === "bye");
    expect(byes.length).toBeGreaterThan(0);
    const played = v.matches.find((m) => m.round === 1 && m.state === "done")!;

    const res = await correct(played.id, {
      games: [game((1 - favourite(played)) as 0 | 1)],
      reason: "Correction",
      confirmInvalidation: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    const changed = res.json().changed.map((m: MatchView) => m.id);
    const after = await view(stageId);
    for (const bye of byes) {
      expect(changed).not.toContain(bye.id);
      expect(after.matches.find((m) => m.id === bye.id)).toEqual(bye);
    }
    const refused = await correct(byes[0]!.id, { games: [game(0)], reason: "Exempt" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/exempt/);
  });
});

describe("refus", () => {
  const body = { games: [game(1)], reason: "Motif" };

  it("409 pour un match pas encore terminé", async () => {
    const [m1] = (await generate(seedStage(4))).matches;
    const res = await correct(m1!.id, body);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/n'est pas terminé/);
  });

  it("404 pour un match inconnu", async () => {
    expect((await correct("inconnu", body)).statusCode).toBe(404);
    expect((await request("POST", "/stages/inconnue/recompute")).statusCode).toBe(404);
  });

  it("409 pour un tournoi en lecture seule ou importé", async () => {
    const stageId = seedStage(4);
    await generate(stageId);
    const [m1] = (await play(stageId)).matches;
    const tournament = repo.tournaments.get(repo.stages.get(stageId)!.tournamentId)!;
    tournament.readOnly = true;
    expect((await correct(m1!.id, body)).json().message).toMatch(/lecture seule/);
    tournament.readOnly = false;
    tournament.source = "startgg";
    expect((await correct(m1!.id, body)).statusCode).toBe(409);
  });

  it("400 sans motif, motif vide ou trop long, confirmation non booléenne", async () => {
    const stageId = seedStage(4);
    await generate(stageId);
    const [m1] = (await play(stageId)).matches;
    for (const payload of [
      { games: [game(1)] },
      { games: [game(1)], reason: "   " },
      { games: [game(1)], reason: "x".repeat(501) },
      { games: [game(1)], reason: "Motif", confirmInvalidation: "oui" },
    ]) {
      const res = await correct(m1!.id, payload);
      expect(res.statusCode).toBe(400);
    }
    const res = await correct(m1!.id, { games: [game(1)] });
    expect(res.json().errors).toEqual([
      { field: "reason", message: "Indique le motif de la correction." },
    ]);
    // Mêmes règles que la saisie pour les manches
    const invalid = await correct(m1!.id, {
      games: [{ scores: [13, 7], stats: { carte: "Inferno" } }],
      reason: "Motif",
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().errors[0].field).toBe("games.0.stats");
  });

  it("401 sans session, 403 pour un joueur ou un spectateur, sur toutes les routes", async () => {
    const stageId = seedStage(4);
    await generate(stageId);
    const [m1] = (await play(stageId)).matches;
    const count = repo.state.events.length;
    const routes: ["GET" | "POST", string, object?][] = [
      ["POST", `/matches/${m1!.id}/result/correct`, body],
      ["GET", `/matches/${m1!.id}/events`],
      ["GET", `/stages/${stageId}/events`],
      ["POST", `/stages/${stageId}/recompute`],
    ];
    for (const [method, url, payload] of routes) {
      expect((await request(method, url, payload, null)).statusCode).toBe(401);
      expect((await request(method, url, payload, "player")).statusCode).toBe(403);
      expect((await request(method, url, payload, "spectator")).statusCode).toBe(403);
    }
    expect(repo.state.events).toHaveLength(count);
  });

  it("409 pour un format non pris en charge", async () => {
    const stageId = seedStage(4, "round_robin");
    repo.state.matches.push({
      id: "match-poule",
      stageId,
      round: 1,
      number: 1,
      bestOf: 1,
      status: "done",
      scheduledAt: null,
      startedAt: null,
      slots: [],
      games: [],
    });
    expect((await correct("match-poule", body)).json().message).toMatch(/poules/);
    const res = await request("POST", `/stages/${stageId}/recompute`);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/pas encore pris en charge/);
  });
});

describe("atomicité et concurrence", () => {
  it.each([
    ["l'audit de la correction", 1],
    ["l'audit d'une invalidation", 0],
  ])("si %s échoue, ni événement ni état ne changent", async (_, failAt) => {
    const stageId = seedStage(8);
    await generate(stageId);
    const qf1 = find(await play(stageId, (m) => m.round <= 2), 1, 1);
    const before = structuredClone(repo.state);
    const auditBefore = t.prisma.auditRows.length;
    const record = AuditService.prototype.record;
    let calls = 0;
    vi.spyOn(AuditService.prototype, "record").mockImplementation(function (
      this: AuditService,
      ...args
    ) {
      if (calls++ === failAt) return Promise.reject(new Error("panne simulée"));
      return record.apply(this, args);
    });

    const res = await correct(qf1.id, {
      games: [game(1)],
      reason: "Motif",
      confirmInvalidation: true,
    });
    expect(res.statusCode).toBe(500);
    expect(repo.state).toEqual(before);
    expect(t.prisma.auditRows).toHaveLength(auditBefore);
  });

  it("deux corrections simultanées sur la même étape sont sérialisées, l'état reste cohérent", async () => {
    const stageId = seedStage(8);
    await generate(stageId);
    const v = await play(stageId, (m) => m.round === 1);
    const [a, b] = await Promise.all([
      correct(find(v, 1, 1).id, { games: [game(1)], reason: "A" }),
      correct(find(v, 1, 2).id, { games: [game(1)], reason: "B" }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(find(await view(stageId), 2, 1).slots.map((s) => s.participantId)).toEqual(["t8", "t5"]);
    const state = derived();
    const res = await request("POST", `/stages/${stageId}/recompute`);
    expect(res.json().changed).toEqual([]);
    expect(derived()).toEqual(state);
  });

  it("deux corrections simultanées du même match : la plus récente sous le verrou l'emporte", async () => {
    const stageId = seedStage(4);
    await generate(stageId);
    const m1 = find(await play(stageId, (m) => m.round === 1), 1, 1);
    const results = await Promise.all([
      correct(m1.id, { games: [game(1)], reason: "Première" }),
      correct(m1.id, { games: [game(0, "Mirage")], reason: "Seconde" }),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201]);
    const match = find(await view(stageId), 1, 1);
    expect(match.games[0]!.stats).toEqual({ carte: "Mirage" });
    expect(match.winnerId).toBe("t1");
  });
});

describe("OpenAPI", () => {
  it("documente les routes de l'issue #49 avec leurs codes de réponse", () => {
    const doc = createOpenApiDocument(t.app);
    const routes = {
      "/matches/{id}/result/correct": ["post", ["201", "400", "401", "403", "404", "409"]],
      "/matches/{id}/events": ["get", ["200", "401", "403", "404"]],
      "/stages/{stageId}/events": ["get", ["200", "401", "403", "404"]],
      "/stages/{stageId}/recompute": ["post", ["200", "401", "403", "404", "409"]],
    } as const;
    for (const [path, [method, codes]] of Object.entries(routes)) {
      const operation = doc.paths[path]?.[method];
      expect(operation, path).toBeDefined();
      expect(Object.keys(operation!.responses).sort()).toEqual([...codes].sort());
      expect(operation!.summary).toBeTruthy();
      expect(operation!.tags).toEqual(["matchs"]);
    }
    expect(doc.paths["/matches/{id}/result/correct"]?.post?.requestBody).toBeDefined();
    expect(doc.components?.schemas?.InvalidationConflictDto).toBeDefined();
  });
});

describe("saisie et correction : cas refusés", () => {
  it("match inconnu (404), match en litige (409), exempt (409), recalcul d'une phase inconnue", async () => {
    expect((await enter("inconnu", 0)).statusCode).toBe(404);
    expect(
      (await correct("inconnu", { games: [game(0)], reason: "erreur de saisie" })).statusCode,
    ).toBe(404);
    expect((await request("POST", "/stages/inconnue/recompute")).statusCode).toBe(404);
    const stageId = seedStage(3);
    const v = await generate(stageId);
    const bye = v.matches.find((m) => m.slots.some((s) => s.isBye))!;
    expect((await enter(bye.id, 0)).statusCode).toBe(409);
    expect(
      (await correct(bye.id, { games: [game(0)], reason: "erreur de saisie" })).statusCode,
    ).toBe(409);
    const playable = v.matches.find((m) => m.round === 1 && m.slots.every((s) => !s.isBye))!;
    repo.state.matches.find((m) => m.id === playable.id)!.status = "disputed";
    expect((await enter(playable.id, 0)).json().message).toMatch(/litige/);
    expect(
      (await correct(playable.id, { games: [game(0)], reason: "erreur de saisie" })).json().message,
    ).toMatch(/litige/);
  });

  it("lecture d'un match de poules : vue sans arbre", async () => {
    const stageId = seedStage(3, "round_robin");
    repo.state.matches.push({
      id: "poule-1",
      stageId,
      round: 1,
      number: 1,
      bestOf: 1,
      status: "scheduled",
      scheduledAt: null,
      startedAt: null,
      games: [],
      slots: ["t1", "t2"].map((p, i) => ({
        participantId: p,
        seed: i + 1,
        isBye: false,
        from: null,
        fromResult: null,
        score: null,
      })),
    });
    const res = await request("GET", "/matches/poule-1");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().bracket).toBeNull();
  });
});
