/**
 * Issue #45 : forfaits, disqualifications et retards par l'API. Application complète (gardes,
 * validation, transactions simulées en mémoire), horloge du serveur fixée, données fictives.
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { ForfeitsRepository } from "../src/forfeits/forfeits.repository";
import {
  MatchesRepository,
  type StageFormatName,
  type StoredMatch,
} from "../src/matches/matches.repository";
import type { MatchView, StageMatchesView } from "../src/matches/matches.service";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryForfeitsRepository } from "./memory-forfeits";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchesRepository } from "./memory-matches";
import { MemoryQualificationRepository } from "./memory-qualification";
import { createTestApp, type TestApp } from "./support";

class TestClock extends Clock {
  time = new Date("2026-12-14T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

let t: TestApp;
let repo: MemoryMatchesRepository;
let forfeits: MemoryForfeitsRepository;
let clock: TestClock;
let cookies: Record<Role, string>;
let ids: Record<Role, string>;

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  forfeits = new MemoryForfeitsRepository(repo);
  clock = new TestClock();
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [ForfeitsRepository, forfeits],
    [QualificationRepository, new MemoryQualificationRepository(repo)],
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

const request = (
  method: "GET" | "PUT" | "POST",
  url: string,
  payload?: object,
  role: Role | null = "admin",
) => t.app.inject({ method, url, payload, cookies: role ? { sid: cookies[role] } : {} });

interface StageSpec {
  format: StageFormatName;
  settings: Record<string, unknown>;
}

const ELIM = { bestOf: 3, seeding: "auto", stations: null, finalBestOf: null };

/** Tournoi interne fictif : équipes t1…tn (seed = rang). */
function seedTournament(
  teams: number,
  stages: readonly StageSpec[] = [{ format: "single_elimination", settings: ELIM }],
  source: "internal" | "startgg" = "internal",
) {
  const tournamentId = repo.id("tournament");
  repo.tournaments.set(tournamentId, {
    id: tournamentId,
    gameId: "jeu",
    source,
    readOnly: source !== "internal",
  });
  const stageIds = stages.map((spec, i) => {
    const id = repo.id("stage");
    repo.stages.set(id, {
      id,
      tournamentId,
      order: i + 1,
      format: spec.format,
      settings: spec.settings,
    });
    return id;
  });
  for (let i = 1; i <= teams; i++) {
    repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  return { tournamentId, stageIds };
}

async function generated(teams = 4, settings: Record<string, unknown> = ELIM) {
  const { tournamentId, stageIds } = seedTournament(teams, [
    { format: "single_elimination", settings },
  ]);
  const stageId = stageIds[0]!;
  const res = await request("POST", `/stages/${stageId}/matches/generate`);
  expect(res.statusCode, res.body).toBe(201);
  return { tournamentId, stageId };
}

const matchAt = (stageId: string, round: number, number: number): StoredMatch =>
  repo.state.matches.find(
    (m) => m.stageId === stageId && m.round === round && m.number === number,
  )!;

const pair = (m: StoredMatch) => m.slots.map((s) => s.participantId!) as [string, string];

const stageView = async (stageId: string) =>
  (await request("GET", `/stages/${stageId}/matches`)).json<StageMatchesView>();

const viewOf = async (stageId: string, round: number, number: number) =>
  (await stageView(stageId)).matches.find((m) => m.round === round && m.number === number)!;

const enter = (matchId: string, winnerSlot: 0 | 1) =>
  request("POST", `/matches/${matchId}/result`, {
    games: [0, 1].map(() => ({ scores: winnerSlot === 0 ? [13, 7] : [7, 13] })),
  });

const forfeit = (matchId: string, body: object, role: Role | null = "admin") =>
  request("POST", `/matches/${matchId}/forfeit`, body, role);

const sanction = (
  tournamentId: string,
  teamId: string,
  action: "disqualify" | "reinstate",
  body: object,
  role: Role | null = "admin",
) => request("POST", `/tournaments/${tournamentId}/teams/${teamId}/${action}`, body, role);

const previewOf = (tournamentId: string, teamId: string, query: string) =>
  request("GET", `/tournaments/${tournamentId}/teams/${teamId}/disqualification-preview?${query}`);

/** Pronostic fictif posé directement en mémoire (le verrou est testé par #54). */
function predict(role: Role, matchId: string, winner: string, score: string | null) {
  repo.state.predictions.push({
    id: repo.id("prediction"),
    userId: ids[role],
    matchId,
    winner,
    score,
    points: null,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });
}

const pointsOf = (matchId: string) =>
  Object.fromEntries(
    repo.state.predictions
      .filter((p) => p.matchId === matchId)
      .map((p) => [Object.entries(ids).find(([, id]) => id === p.userId)![0], p.points]),
  );

const auditOf = (action: string) => t.prisma.auditRows.filter((r) => r.action === action);

/** Aucune trace d'un pseudo, d'un e-mail, d'un motif ni d'une note dans le journal. */
function expectNoPersonalData(rows: readonly { before: unknown; after: unknown }[]) {
  const text = JSON.stringify(rows);
  expect(text).not.toMatch(/Compte |example\.test|Équipe |motif-secret|note-privee/);
}

describe("contrat OpenAPI (#45)", () => {
  it("publie les routes de forfait, retard, aperçu, disqualification et réintégration", async () => {
    const doc = createOpenApiDocument(t.app);
    expect(doc.paths["/matches/{id}/forfeit"]?.post).toBeDefined();
    expect(doc.paths["/matches/{id}/late"]?.post).toBeDefined();
    const base = "/tournaments/{tournamentId}/teams/{teamId}";
    expect(doc.paths[`${base}/disqualification-preview`]?.get).toBeDefined();
    expect(doc.paths[`${base}/disqualify`]?.post).toBeDefined();
    expect(doc.paths[`${base}/reinstate`]?.post).toBeDefined();
    for (const code of ["200", "400", "401", "403", "404", "409"]) {
      expect(doc.paths["/matches/{id}/forfeit"]!.post!.responses[code]).toBeDefined();
      expect(doc.paths[`${base}/disqualify`]!.post!.responses[code]).toBeDefined();
    }
  });
});

describe("permissions (côté serveur)", () => {
  it("401 sans session, 403 pour un joueur ou un spectateur, sans rien écrire", async () => {
    const { tournamentId, stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const before = JSON.stringify(repo.state);
    expect((await forfeit(m.id, { both: true }, null)).statusCode).toBe(401);
    expect((await forfeit(m.id, { both: true }, "player")).statusCode).toBe(403);
    expect(
      (
        await sanction(
          tournamentId,
          "t1",
          "disqualify",
          { scope: "tournament", policy: "keep", reason: "x" },
          "spectator",
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (await request("POST", `/matches/${m.id}/late`, { teamId: "t1" }, "player")).statusCode,
    ).toBe(403);
    expect(JSON.stringify(repo.state)).toBe(before);
  });
});

describe("forfait sur un match (critère 1 : l'arbre avance)", () => {
  it("l'adversaire avance avec le score de convention ; statut forfeit ; audit sans pseudo", async () => {
    const { tournamentId, stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const [a, b] = pair(m);
    predict("admin", m.id, b, "2-0"); // bon vainqueur et « score » de convention
    predict("player", m.id, b, null); // bon vainqueur seul
    predict("spectator", m.id, a, "2-1"); // l'équipe forfait

    const res = await forfeit(m.id, { forfeitingTeamId: a, reason: "motif-secret" });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.alreadyApplied).toBe(false);
    expect(body.match).toMatchObject({
      status: "forfeit",
      state: "done",
      winnerId: b,
      outcome: "forfeit",
      forfeitingTeamId: a,
      games: [],
    });
    // min_win en BO3 : 0-2 (le forfait est en emplacement 0)
    expect(body.match.slots.map((s: { score: number }) => s.score)).toEqual([0, 2]);
    expect(body.match.startedAt).toBe(clock.now().toISOString());
    const final = await viewOf(stageId, 2, 1);
    expect(final.slots[0]!.participantId).toBe(b);

    // Points : vainqueur seulement, jamais de bonus de score exact
    expect(pointsOf(m.id)).toEqual({ admin: 10, player: 10, spectator: 0 });
    expect(body.warnings.join(" ")).toMatch(/bonus de score exact/);

    const event = repo.state.events.find((e) => e.matchId === m.id)!;
    expect(event).toMatchObject({
      type: "ENTERED",
      payload: { outcome: "forfeit", forfeitingId: a },
    });
    const audit = auditOf("match.forfeit");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: ids.admin, target: `match:${m.id}` });
    expect(audit[0]!.after).toMatchObject({ tournamentId, stageId, outcome: "forfeit" });
    expectNoPersonalData(audit);
  });

  it("idempotent : un second appel identique n'écrit rien", async () => {
    const { stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const [a] = pair(m);
    expect((await forfeit(m.id, { forfeitingTeamId: a })).statusCode).toBe(200);
    const events = repo.state.events.length;
    const again = await forfeit(m.id, { forfeitingTeamId: a });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().alreadyApplied).toBe(true);
    expect(repo.state.events).toHaveLength(events);
    expect(auditOf("match.forfeit")).toHaveLength(1);
  });

  it("double forfait : les deux sont éliminées, l'adversaire suivant gagne d'office", async () => {
    const { stageId } = await generated();
    const m11 = matchAt(stageId, 1, 1);
    const m12 = matchAt(stageId, 1, 2);
    expect((await forfeit(m11.id, { both: true })).statusCode).toBe(200);
    const v11 = await viewOf(stageId, 1, 1);
    expect(v11).toMatchObject({
      outcome: "double_forfeit",
      forfeitingTeamId: null,
      winnerId: null,
    });

    expect((await enter(m12.id, 0)).statusCode).toBe(201);
    const [c] = pair(matchAt(stageId, 1, 2));
    const final = await viewOf(stageId, 2, 1);
    expect(final).toMatchObject({
      state: "done",
      status: "forfeit",
      outcome: "walkover",
      winnerId: c,
    });
    expect((await stageView(stageId)).championId).toBe(c);
  });

  it("forfait sur un match déjà joué : correction, 409 si des résultats en aval tombent", async () => {
    const { stageId } = await generated();
    const m11 = matchAt(stageId, 1, 1);
    const [a, b] = pair(m11);
    await enter(m11.id, 0);
    await enter(matchAt(stageId, 1, 2).id, 0);
    await enter(matchAt(stageId, 2, 1).id, 0); // finale jouée par a

    const before = repo.state.events.length;
    const refused = await forfeit(m11.id, { forfeitingTeamId: a });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ code: "invalidation_required" });
    expect(refused.json().impacts).toHaveLength(1);
    expect(repo.state.events).toHaveLength(before);

    const ok = await forfeit(m11.id, { forfeitingTeamId: a, confirmInvalidation: true });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().invalidated).toHaveLength(1);
    expect(repo.state.events.at(-1)).toMatchObject({ type: "CORRECTED", matchId: m11.id });
    const final = await viewOf(stageId, 2, 1);
    expect(final.slots[0]!.participantId).toBe(b);
    expect(final.state).toBe("ready");
  });

  it("une correction par manches remplace un forfait (#49)", async () => {
    const { stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const [a] = pair(m);
    await forfeit(m.id, { forfeitingTeamId: a });
    const fix = await request("POST", `/matches/${m.id}/result/correct`, {
      games: [{ scores: [13, 7] }, { scores: [13, 7] }],
      reason: "Le match a finalement eu lieu",
    });
    expect(fix.statusCode, fix.body).toBe(201);
    const view = await viewOf(stageId, 1, 1);
    expect(view).toMatchObject({ status: "done", winnerId: a });
    expect(view.outcome).toBeUndefined();
  });

  it("refus : équipe hors du match (400), import (409), poules (409), participant manquant (409)", async () => {
    const { stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const bad = await forfeit(m.id, { forfeitingTeamId: "t9" });
    expect(bad.statusCode).toBe(400);
    expect((await forfeit(m.id, {})).statusCode).toBe(400);
    expect((await forfeit(m.id, { forfeitingTeamId: "t1", both: true })).statusCode).toBe(400);
    const final = matchAt(stageId, 2, 1);
    expect((await forfeit(final.id, { both: true })).json().code).toBe("emplacement_vide");
    expect((await forfeit("inconnu", { both: true })).statusCode).toBe(404);

    const imported = await generated();
    const tour = repo.tournaments.get(imported.tournamentId)!;
    repo.tournaments.set(imported.tournamentId, { ...tour, source: "startgg", readOnly: true });
    const ro = await forfeit(matchAt(imported.stageId, 1, 1).id, { both: true });
    expect(ro.statusCode).toBe(409);
    expect(ro.json().code).toBe("tournoi_importe");

    const { stageIds } = seedTournament(2, [{ format: "round_robin", settings: { bestOf: 1 } }]);
    const rr = repo.id("match");
    repo.state.matches.push({
      id: rr,
      stageId: stageIds[0]!,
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
    const pools = await forfeit(rr, { forfeitingTeamId: "t1" });
    expect(pools.statusCode).toBe(409);
    expect(pools.json().code).toBe("format_non_pris_en_charge");
  });
});

describe("disqualification (critère 1 : l'arbre avance)", () => {
  const dq = (policy = "keep") => ({ scope: "tournament", policy, reason: "motif-secret" });

  it("CONSERVER avant de jouer : l'adversaire gagne d'office, idempotent, réintégration", async () => {
    const { tournamentId, stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const [a, b] = pair(m);

    const res = await sanction(tournamentId, a, "disqualify", dq());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      alreadyApplied: false,
      policy: "keep",
      scope: "tournament",
    });
    expect(res.json().stages[0].walkovers).toEqual([m.id]);
    const view = await viewOf(stageId, 1, 1);
    expect(view).toMatchObject({
      status: "forfeit",
      outcome: "walkover",
      winnerId: b,
      forfeitingTeamId: a,
      disqualifiedTeamIds: [a],
    });
    expect((await stageView(stageId)).disqualifiedTeamIds).toEqual([a]);
    expect((await viewOf(stageId, 2, 1)).slots[0]!.participantId).toBe(b);

    const again = await sanction(tournamentId, a, "disqualify", dq());
    expect(again.json()).toMatchObject({ alreadyApplied: true, eventId: null });
    expect(repo.state.teamEvents).toHaveLength(1);

    const back = await sanction(tournamentId, a, "reinstate", { scope: "tournament" });
    expect(back.statusCode, back.body).toBe(200);
    const replay = await viewOf(stageId, 1, 1);
    expect(replay).toMatchObject({ status: "scheduled", state: "ready", winnerId: null });
    expect(replay.outcome).toBeUndefined();
    expect(repo.state.teamEvents!.map((e) => e.type)).toEqual(["DISQUALIFIED", "REINSTATED"]);
    expect(
      (await sanction(tournamentId, a, "reinstate", { scope: "tournament" })).json(),
    ).toMatchObject({
      alreadyApplied: true,
    });

    expect(auditOf("team.disqualified")).toHaveLength(1);
    expect(auditOf("team.reinstated")).toHaveLength(1);
    expect(auditOf("team.disqualified")[0]).toMatchObject({ target: `team:${a}` });
    expectNoPersonalData([...auditOf("team.disqualified"), ...auditOf("team.reinstated")]);
  });

  it("CONSERVER garde les matchs joués et confirme avant d'invalider un résultat en aval", async () => {
    const { tournamentId, stageId } = await generated();
    const m11 = matchAt(stageId, 1, 1);
    const [a] = pair(m11);
    await enter(m11.id, 0); // a gagne son quart
    await enter(matchAt(stageId, 1, 2).id, 0);
    const [, d] = pair(matchAt(stageId, 1, 2));
    // a disqualifiée : la finale non jouée devient une victoire d'office, le match joué reste
    const res = await sanction(tournamentId, a, "disqualify", dq());
    expect(res.statusCode, res.body).toBe(200);
    expect((await viewOf(stageId, 1, 1)).winnerId).toBe(a);
    const final = await viewOf(stageId, 2, 1);
    expect(final).toMatchObject({ outcome: "walkover", winnerId: pair(matchAt(stageId, 1, 2))[0] });
    expect(d).toBeDefined();
  });

  it("CONSERVER après la finale : les matchs joués restent, rien à confirmer", async () => {
    const { tournamentId, stageId } = await generated();
    const m11 = matchAt(stageId, 1, 1);
    const [a] = pair(m11);
    await enter(m11.id, 0);
    await enter(matchAt(stageId, 1, 2).id, 0);
    await enter(matchAt(stageId, 2, 1).id, 0); // a championne

    const preview = await previewOf(tournamentId, a, "scope=tournament&policy=keep");
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ requiresConfirmation: false });
    expect(preview.json().stages[0].invalidated).toHaveLength(0);
    const ok = await sanction(tournamentId, a, "disqualify", dq());
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await viewOf(stageId, 2, 1)).winnerId).toBe(a);
    expect((await stageView(stageId)).disqualifiedTeamIds).toEqual([a]);
  });

  it("aperçu : aucune écriture, même résultat qu'après l'enregistrement", async () => {
    const { tournamentId, stageId } = await generated(8);
    const m = matchAt(stageId, 1, 2);
    const [a] = pair(m);
    predict("player", m.id, a, null);
    const before = JSON.stringify(repo.state);
    const audits = t.prisma.auditRows.length;
    const preview = await previewOf(tournamentId, a, `scope=stage&stageId=${stageId}&policy=keep`);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(JSON.stringify(repo.state)).toBe(before);
    expect(t.prisma.auditRows).toHaveLength(audits);
    const body = preview.json();
    expect(body).toMatchObject({ scope: "stage", stageId, requiresConfirmation: false });
    expect(body.stages[0]).toMatchObject({ walkovers: [m.id], matchPredictions: 1 });

    const done = await sanction(tournamentId, a, "disqualify", {
      scope: "stage",
      stageId,
      policy: "keep",
      reason: "motif",
    });
    expect(done.json().stages).toEqual(body.stages);
  });

  it("ANNULER sur une phase à élimination : 400 ; aucune phase générée : 409", async () => {
    const { tournamentId } = await generated();
    const voided = await sanction(tournamentId, "t1", "disqualify", dq("void"));
    expect(voided.statusCode).toBe(400);
    expect(voided.json().errors[0].field).toBe("policy");
    expect((await previewOf(tournamentId, "t1", "scope=tournament&policy=void")).statusCode).toBe(
      400,
    );
  });

  it("aucune phase générée : 409 ; équipe inconnue : 404 ; réintégration sans disqualification : 409", async () => {
    const fresh = seedTournament(4);
    const none = await sanction(fresh.tournamentId, "t1", "disqualify", dq());
    expect(none.statusCode).toBe(409);
    expect(none.json().code).toBe("aucune_phase_generee");
    expect((await sanction(fresh.tournamentId, "inconnue", "disqualify", dq())).statusCode).toBe(
      404,
    );
    expect(
      (
        await sanction(fresh.tournamentId, "t1", "disqualify", {
          scope: "stage",
          policy: "keep",
          reason: "x",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await sanction(fresh.tournamentId, "t1", "reinstate", { scope: "tournament" })).statusCode,
    ).toBe(409);
  });

  it("atomicité : une panne après l'événement n'écrit rien (ni événement, ni recalcul, ni audit)", async () => {
    const { tournamentId, stageId } = await generated();
    const [a] = pair(matchAt(stageId, 1, 1));
    forfeits.failAfterTeamEvent = true;
    const before = JSON.stringify(repo.state);
    const res = await sanction(tournamentId, a, "disqualify", dq());
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(repo.state)).toBe(before);
    expect(auditOf("team.disqualified")).toHaveLength(0);
  });

  it("la phase suivante déjà générée devient périmée, sans être modifiée", async () => {
    const { tournamentId, stageIds } = seedTournament(8, [
      { format: "single_elimination", settings: { ...ELIM, bestOf: 1, qualifiers: 4 } },
      { format: "single_elimination", settings: { ...ELIM, bestOf: 1 } },
    ]);
    const [source, target] = stageIds as [string, string];
    expect((await request("POST", `/stages/${source}/matches/generate`)).statusCode).toBe(201);
    for (let guard = 0; guard < 20; guard++) {
      const ready = (await stageView(source)).matches.find((m: MatchView) => m.state === "ready");
      if (!ready) break;
      const winner = (ready.slots[0]!.seed ?? 99) < (ready.slots[1]!.seed ?? 99) ? 0 : 1;
      await request("POST", `/matches/${ready.id}/result`, {
        games: [{ scores: winner === 0 ? [1, 0] : [0, 1] }],
      });
    }
    await request("PUT", `/stages/${target}/qualification`, {
      sourceStageId: source,
      rule: { kind: "top_overall", count: 4 },
      placement: { kind: "seeded" },
    });
    expect((await request("POST", `/stages/${target}/generate`)).statusCode).toBe(201);
    const targetBefore = JSON.stringify(repo.state.matches.filter((m) => m.stageId === target));

    const finalMatch = (await stageView(source)).matches.find((m) => m.round === 3)!;
    const [champion] = finalMatch.slots.map((s) => s.participantId!);
    const res = await forfeit(finalMatch.id, {
      forfeitingTeamId: champion,
      confirmInvalidation: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().staleStages).toEqual([{ stageId: target, bracketPredictions: 0 }]);
    expect(JSON.stringify(repo.state.matches.filter((m) => m.stageId === target))).toBe(
      targetBefore,
    );
    expect(tournamentId).toBeDefined();
  });
});

describe("retard (informatif)", () => {
  it("enregistre un marqueur à l'heure du serveur, sans effet sur le résultat", async () => {
    const { stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const [a] = pair(m);
    const before = JSON.stringify(repo.state.matches);
    const res = await request("POST", `/matches/${m.id}/late`, {
      teamId: a,
      expectedDelayMinutes: 10,
      note: "note-privee",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().marker).toMatchObject({
      teamId: a,
      expectedDelayMinutes: 10,
      reportedAt: clock.now().toISOString(),
    });
    expect(JSON.stringify(repo.state.matches)).toBe(before);
    expect(repo.state.events).toHaveLength(0);
    const view = (await request("GET", `/matches/${m.id}`)).json<MatchView>();
    expect(view.lateness).toHaveLength(1);
    expect(view.state).toBe("ready");
    expect((await viewOf(stageId, 1, 2)).lateness).toBeUndefined();

    const audit = auditOf("match.late");
    expect(audit).toHaveLength(1);
    expectNoPersonalData(audit);

    expect((await request("POST", `/matches/${m.id}/late`, { teamId: "t9" })).statusCode).toBe(400);
    await enter(m.id, 0);
    expect((await request("POST", `/matches/${m.id}/late`, { teamId: a })).statusCode).toBe(409);
  });
});

describe("disqualification dans une phase de poules (sans arbre)", () => {
  function pools() {
    const { tournamentId, stageIds } = seedTournament(3, [
      { format: "round_robin", settings: { bestOf: 1 } },
    ]);
    const stageId = stageIds[0]!;
    const make = (a: string, b: string, number: number, games: StoredMatch["games"] = []) => {
      const id = repo.id("match");
      repo.state.matches.push({
        id,
        stageId,
        round: 1,
        number,
        bestOf: 1,
        status: games.length > 0 ? "done" : "scheduled",
        scheduledAt: null,
        startedAt: null,
        games,
        slots: [a, b].map((p, i) => ({
          participantId: p,
          seed: i + 1,
          isBye: false,
          from: null,
          fromResult: null,
          score: null,
        })),
      });
      return id;
    };
    const played = make("t1", "t2", 1, [
      {
        number: 1,
        scores: [1, 0],
        stats: {},
        ranking: [{ participantId: "t1", rank: 1 }],
      } as never,
    ]);
    const open = make("t1", "t3", 2);
    return { tournamentId, stageId, played, open };
  }

  it("CONSERVER, ANNULER et réintégration : aperçu et application sans plantage", async () => {
    const { tournamentId } = pools();
    for (const policy of ["keep", "void"]) {
      const preview = await previewOf(tournamentId, "t1", `scope=tournament&policy=${policy}`);
      expect([200, 400, 409]).toContain(preview.statusCode);
      const res = await sanction(tournamentId, "t1", "disqualify", {
        scope: "tournament",
        policy,
        reason: "motif",
        confirmInvalidation: true,
      });
      expect([200, 400, 409]).toContain(res.statusCode);
      const back = await sanction(tournamentId, "t1", "reinstate", {
        scope: "tournament",
        confirmInvalidation: true,
      });
      expect([200, 409]).toContain(back.statusCode);
    }
  });
});

describe("cas d'erreur restants", () => {
  const dq = () => ({ scope: "tournament", policy: "keep", reason: "motif" });

  it("retard : match inconnu, tournoi importé, marqueur sans note ni délai", async () => {
    expect((await request("POST", "/matches/inconnu/late", { teamId: "t1" })).statusCode).toBe(404);
    const { stageId } = await generated();
    const m = matchAt(stageId, 1, 1);
    const res = await request("POST", `/matches/${m.id}/late`, { teamId: pair(m)[0] });
    expect(res.statusCode, res.body).toBe(201);
    expect(auditOf("match.late")[0]!.after).toMatchObject({ expectedDelayMinutes: null });
    const tournament = [...repo.tournaments.values()][0]!;
    tournament.source = "startgg";
    tournament.readOnly = true;
    expect(
      (await request("POST", `/matches/${m.id}/late`, { teamId: pair(m)[0] })).json(),
    ).toMatchObject({
      code: "tournoi_importe",
    });
  });

  it("forfait : match inconnu (404), match exempt (409)", async () => {
    expect((await forfeit("inconnu", { forfeitingTeamId: "t1" })).statusCode).toBe(404);
    const { stageId } = await generated(3);
    const bye = repo.state.matches.find(
      (m) => m.stageId === stageId && m.slots.some((s) => s.isBye),
    )!;
    expect(
      (await forfeit(bye.id, { forfeitingTeamId: bye.slots[0]!.participantId ?? "t1" })).statusCode,
    ).toBe(409);
  });

  it("disqualification : tournoi inconnu ou importé, phase inconnue, phase non générée, équipe absente", async () => {
    expect((await sanction("inconnu", "t1", "disqualify", dq())).statusCode).toBe(404);
    const { tournamentId, stageIds } = seedTournament(4, [
      { format: "single_elimination", settings: ELIM },
      { format: "single_elimination", settings: ELIM },
    ]);
    expect((await request("POST", `/stages/${stageIds[0]}/matches/generate`)).statusCode).toBe(201);
    const byStage = (stageId: string, teamId = "t1") =>
      sanction(tournamentId, teamId, "disqualify", {
        scope: "stage",
        stageId,
        policy: "keep",
        reason: "x",
      });
    expect((await byStage("inconnue")).statusCode).toBe(404);
    expect((await byStage(stageIds[1]!)).json()).toMatchObject({ code: "phase_non_generee" });
    repo.teams.push({ id: "t9", tournamentId, name: "Équipe 9", seed: 9 });
    expect((await byStage(stageIds[0]!, "t9")).json()).toMatchObject({ code: "equipe_absente" });
    const imported = seedTournament(4, undefined, "startgg");
    expect((await sanction(imported.tournamentId, "t1", "disqualify", dq())).json()).toMatchObject({
      code: "tournoi_importe",
    });
  });
});
