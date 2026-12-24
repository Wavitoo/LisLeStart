import type {
  MyBracketPrediction,
  QualificationPreview,
  Role,
  SimulatedBracketMatch,
  StageGenerationView,
} from "@lislestart/shared";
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
import type { MatchView, StageMatchesView } from "../src/matches/matches.service";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { bracketsOf, MemoryMatchesRepository } from "./memory-matches";
import { MemoryQualificationRepository } from "./memory-qualification";
import { createTestApp, type TestApp } from "./support";

/** Horloge du serveur fixée par le test. */
class TestClock extends Clock {
  time = new Date("2026-12-14T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

let t: TestApp;
let repo: MemoryMatchesRepository;
let qual: MemoryQualificationRepository;
let clock: TestClock;
let cookies: Record<Role, string>;

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  qual = new MemoryQualificationRepository(repo);
  clock = new TestClock();
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [QualificationRepository, qual],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(repo)],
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

const request = (
  method: "GET" | "PUT" | "POST",
  url: string,
  payload?: object,
  role: Role | null = "admin",
) => t.app.inject({ method, url, payload, cookies: role ? { sid: cookies[role] } : {} });

const ELIM = { bestOf: 1, seeding: "auto", stations: null, finalBestOf: null };

interface StageSpec {
  format: StageFormatName;
  settings: Record<string, unknown>;
}

/** Tournoi interne fictif : équipes « Équipe … » (seed = rang dans la liste). */
function seedTournament(
  teamIds: readonly string[],
  stages: readonly StageSpec[],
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
  teamIds.forEach((id, i) =>
    repo.teams.push({ id, tournamentId, name: `Équipe ${id}`, seed: i + 1 }),
  );
  return { tournamentId, stageIds };
}

const slot = (participantId: string | null, seed: number | null = null): StoredSlot => ({
  participantId,
  seed,
  isBye: false,
  from: null,
  fromResult: null,
  score: null,
});

let eventClock = Date.parse("2026-12-10T10:00:00.000Z");

/** Ajoute un match joué (duel) et son ResultEvent, comme le ferait la saisie d'une poule. */
function playedDuel(
  stageId: string,
  round: number,
  number: number,
  a: string,
  b: string,
  score: [number, number],
) {
  const id = repo.id("match");
  const match: StoredMatch = {
    id,
    stageId,
    round,
    number,
    bestOf: 3,
    status: "done",
    scheduledAt: null,
    startedAt: new Date(eventClock),
    slots: [
      { ...slot(a), score: score[0] },
      { ...slot(b), score: score[1] },
    ],
    games: [],
  };
  repo.state.matches.push(match);
  repo.state.events.push({
    id: repo.id("event"),
    matchId: id,
    type: "ENTERED",
    source: "INTERNAL",
    actorId: null,
    createdAt: new Date((eventClock += 1000)),
    payload: {
      participants: [a, b],
      winnerId: score[0] >= score[1] ? a : b,
      gamesWon: score,
      games: [{ number: 1, scores: [1, 0], winnerSlot: score[0] >= score[1] ? 0 : 1, stats: {} }],
    },
  });
}

/**
 * Poules jouées : dans chaque poule, l'équipe placée avant bat celles d'après (2-0), sauf
 * `overrides` (« a-b » → score). Forme de stockage documentée (#43).
 */
function playGroups(
  stageId: string,
  groups: string[][],
  overrides: Record<string, [number, number]> = {},
) {
  let number = 0;
  for (const group of groups) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        playedDuel(stageId, 1, ++number, a, b, overrides[`${a}-${b}`] ?? [2, 0]);
      }
    }
  }
}

const groupTeams = (letters: string, size: number) =>
  [...letters].map((g) => Array.from({ length: size }, (_, i) => `${g}${i + 1}`));

/** Poules → élimination : 2 poules de 4 (ou `letters`), `perGroup` qualifiés par poule. */
function poolsToBracket(
  letters = "AB",
  size = 4,
  perGroup = 2,
  target: StageFormatName = "single_elimination",
  grandFinalReset?: boolean,
) {
  const groups = groupTeams(letters, size);
  const { tournamentId, stageIds } = seedTournament(
    // Ordre des seeds : tous les 1ers, puis les 2es… (le serpentin n'est pas utilisé : affectation fournie)
    groups.flat(),
    [
      {
        format: "round_robin",
        settings: {
          ...ELIM,
          groups: groups.length,
          groupAssignments: groups,
          qualifiers: perGroup * groups.length,
        },
      },
      {
        format: target,
        settings: {
          ...ELIM,
          qualifiers: null,
          ...(grandFinalReset === undefined ? {} : { grandFinalReset }),
        },
      },
    ],
  );
  return { tournamentId, source: stageIds[0]!, target: stageIds[1]!, groups };
}

const qualify = (stageId: string, body: object, role: Role | null = "admin") =>
  request("PUT", `/stages/${stageId}/qualification`, body, role);
const preview = (stageId: string, role: Role | null = "admin") =>
  request("GET", `/stages/${stageId}/qualification-preview`, undefined, role);
const generate = (stageId: string, body?: object, role: Role | null = "admin") =>
  request("POST", `/stages/${stageId}/generate`, body, role);
const seeding = (stageId: string, body: object, role: Role | null = "admin") =>
  request("PUT", `/stages/${stageId}/seeding`, body, role);
const stageView = async (stageId: string): Promise<StageMatchesView> =>
  (await request("GET", `/stages/${stageId}/matches`)).json();

/** Paires du premier tour de la phase générée, de haut en bas. */
async function firstRound(stageId: string): Promise<string[]> {
  const view = await stageView(stageId);
  return view.matches
    .filter((m) => m.round === 1 && (m.bracket === null || m.bracket === "winners"))
    .sort((a, b) => a.number - b.number)
    .map((m) => m.slots.map((s) => s.participantId ?? "exempt").join("–"));
}

/** Joue toute une phase à élimination par l'API : le plus petit seed gagne. */
async function playStage(stageId: string): Promise<StageMatchesView> {
  for (let guard = 0; guard < 100; guard++) {
    const view = await stageView(stageId);
    const ready = view.matches.find((m: MatchView) => m.state === "ready");
    if (!ready) return view;
    const winner = (ready.slots[0]!.seed ?? 99) < (ready.slots[1]!.seed ?? 99) ? 0 : 1;
    const res = await request("POST", `/matches/${ready.id}/result`, {
      games: [{ scores: winner === 0 ? [1, 0] : [0, 1] }],
    });
    expect(res.statusCode, res.body).toBe(201);
  }
  throw new Error("Phase jamais terminée");
}

const snapshot = () =>
  JSON.stringify({
    matches: repo.state.matches,
    events: repo.state.events,
    stages: [...repo.stages.values()],
    audit: t.prisma.auditRows.length,
  });

describe("permissions", () => {
  it.each([
    ["PUT", "qualification"],
    ["GET", "qualification-preview"],
    ["PUT", "seeding"],
    ["POST", "generate"],
  ] as const)(
    "%s /stages/:id/%s : 401 sans session, 403 pour un joueur ou un spectateur",
    async (method, path) => {
      const { target } = poolsToBracket();
      const url = `/stages/${target}/${path}`;
      expect((await request(method, url, { mode: "AUTO" }, null)).statusCode).toBe(401);
      expect((await request(method, url, { mode: "AUTO" }, "player")).statusCode).toBe(403);
      expect((await request(method, url, { mode: "AUTO" }, "spectator")).statusCode).toBe(403);
    },
  );
});

describe("PUT /stages/:id/qualification", () => {
  it("enregistre la règle, la lit dans la phase, l'inscrit au journal sans aucun nom", async () => {
    const { source, target } = poolsToBracket();
    const res = await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_per_group", perGroup: 2 },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      stageId: target,
      qualification: {
        sourceStageId: source,
        rule: { kind: "top_per_group", perGroup: 2 },
        placement: { kind: "cross_groups" },
        tiebreaks: [],
      },
      seedingMode: "AUTO",
    });
    const view = await stageView(target);
    expect(view.qualification?.rule).toEqual({ kind: "top_per_group", perGroup: 2 });
    expect(view.seedingMode).toBe("AUTO");
    const audit = t.prisma.auditRows.filter((r) => r.action === "stage.qualification.changed");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      target: `stage:${target}`,
      after: { qualifiers: 4, placement: "cross_groups" },
    });
    expect(JSON.stringify(audit[0])).not.toMatch(/Équipe|Compte/);
    // Même règle renvoyée : rien ne change, aucune nouvelle trace.
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    expect(
      t.prisma.auditRows.filter((r) => r.action === "stage.qualification.changed"),
    ).toHaveLength(1);
  });

  it.each([
    [
      "phase source inconnue",
      { sourceStageId: "inconnue", rule: { kind: "top_overall", count: 4 } },
      "sourceStageId",
    ],
    ["poule trop petite", { rule: { kind: "top_per_group", perGroup: 5 } }, "rule.perGroup"],
    ["nombre ≠ qualifiers de la source", { rule: { kind: "top_per_group", perGroup: 3 } }, "rule"],
    ["champ inconnu", { rule: { kind: "top_per_group", perGroup: 2 }, extra: 1 }, "extra"],
    [
      "croisement : équipe en double",
      {
        rule: { kind: "top_per_group", perGroup: 2 },
        placement: {
          kind: "explicit_pairs",
          pairs: [
            [
              { group: "A", rank: 1 },
              { group: "A", rank: 1 },
            ],
            [
              { group: "B", rank: 1 },
              { group: "B", rank: 2 },
            ],
          ],
        },
      },
      "placement.pairs.0.1",
    ],
  ])("400 : %s", async (_, body, field) => {
    const { source, target } = poolsToBracket();
    const res = await qualify(target, { sourceStageId: source, ...body });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().errors.map((e: { field: string }) => e.field)).toContain(field);
  });

  it("400 : phase source postérieure à la phase cible", async () => {
    const { source, target } = poolsToBracket();
    const res = await qualify(source, {
      sourceStageId: target,
      rule: { kind: "top_overall", count: 2 },
    });
    // La phase « source » ici est en poules : format incompatible avant même la règle.
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("FORMAT_INCOMPATIBLE");
  });

  it("409 : tournoi importé (lecture seule)", async () => {
    const { stageIds } = seedTournament(
      ["a", "b", "c", "d"],
      [
        { format: "single_elimination", settings: { ...ELIM, qualifiers: 2 } },
        { format: "single_elimination", settings: ELIM },
      ],
      "startgg",
    );
    for (const res of [
      await qualify(stageIds[1]!, {
        sourceStageId: stageIds[0],
        rule: { kind: "top_overall", count: 2 },
      }),
      await preview(stageIds[1]!),
      await seeding(stageIds[1]!, { mode: "AUTO" }),
      await generate(stageIds[1]!),
    ]) {
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("TOURNOI_IMPORTE");
    }
  });
});

describe("prévisualisation et génération : poules → élimination simple", () => {
  it("prévisualisation sans aucune écriture ; 1A–2B, 1B–2A", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    const before = snapshot();
    const res = await preview(target);
    expect(res.statusCode, res.body).toBe(200);
    expect(snapshot()).toBe(before);
    const body = res.json<QualificationPreview>();
    expect(body).toMatchObject({
      status: "ready",
      sourceComplete: true,
      generated: false,
      stale: false,
    });
    expect(body.placement!.map((p) => `${p.teamId}`)).toEqual(["A1", "B2", "B1", "A2"]);
    expect(body.placement![1]!.label).toBe("2e du groupe B");
  });

  it("phase source non terminée : prévisualisation provisoire, génération refusée (409)", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    repo.state.events.pop(); // dernier match de la poule B sans résultat
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    expect((await preview(target)).json()).toMatchObject({
      status: "incomplete",
      sourceComplete: false,
    });
    const res = await generate(target);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("PHASE_SOURCE_NON_TERMINEE");
  });

  it("génération atomique : 3 matchs, exempts aucun, audit sans nom ; panne à mi-parcours → rien d'écrit", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });

    qual.failAfterMatches = true;
    const before = snapshot();
    expect((await generate(target)).statusCode).toBe(500);
    expect(snapshot()).toBe(before);

    qual.failAfterMatches = false;
    const res = await generate(target);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json<StageGenerationView>()).toMatchObject({ regenerated: false, matchCount: 3 });
    expect(await firstRound(target)).toEqual(["A1–B2", "B1–A2"]);
    const audit = t.prisma.auditRows.find((r) => r.action === "stage.generated")!;
    expect(audit.after).toMatchObject({ qualifiers: 4, matches: 3, regenerated: false });
    expect(JSON.stringify(audit)).not.toMatch(/Équipe|Compte/);
  });

  it("regénération avant le début : mêmes identifiants de match ; refus au début (bornes de l'horloge)", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    await generate(target);
    const ids = (await stageView(target)).matches.map((m) => m.id);

    // Placement changé : croisement explicite 1A–2A, 1B–2B
    await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_per_group", perGroup: 2 },
      placement: {
        kind: "explicit_pairs",
        pairs: [
          [
            { group: "A", rank: 1 },
            { group: "A", rank: 2 },
          ],
          [
            { group: "B", rank: 1 },
            { group: "B", rank: 2 },
          ],
        ],
      },
    });
    expect((await preview(target)).json().staleReasons).toEqual([
      "rule_changed",
      "placement_changed",
    ]);
    const start = new Date("2026-12-14T20:00:00.000Z");
    for (const m of repo.state.matches.filter((x) => x.stageId === target)) m.scheduledAt = start;
    clock.time = new Date(start.getTime() - 1);
    const res = await generate(target);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().regenerated).toBe(true);
    expect((await stageView(target)).matches.map((m) => m.id)).toEqual(ids);
    expect(await firstRound(target)).toEqual(["A1–A2", "B1–B2"]);

    clock.time = start; // à l'instant exact du début : verrouillé
    const late = await generate(target);
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe("PHASE_COMMENCEE");
    expect((await seeding(target, { mode: "AUTO" })).statusCode).toBe(409);
    expect(
      (
        await qualify(target, {
          sourceStageId: source,
          rule: { kind: "top_per_group", perGroup: 2 },
        })
      ).statusCode,
    ).toBe(409);
  });

  it("égalité à la limite : décision manuelle requise (409), puis tranchée par l'administrateur", async () => {
    const { source, target, groups } = poolsToBracket();
    // A2 et A3 : nul 1-1, mêmes bilans par ailleurs → égalité parfaite pour la 2e place.
    playGroups(source, groups, { "A2-A3": [1, 1] });
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    const body = (await preview(target)).json<QualificationPreview>();
    expect(body.status).toBe("manual_decision_required");
    expect(body.ties).toEqual([
      expect.objectContaining({ teams: ["A2", "A3"], places: 1, group: "A" }),
    ]);
    expect(body.placement).toBeNull();
    const refused = await generate(target);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: "EGALITE_A_TRANCHER",
      ties: [{ teams: ["A2", "A3"] }],
    });

    await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_per_group", perGroup: 2 },
      tiebreaks: [{ teams: ["A3", "A2"] }],
    });
    expect((await generate(target)).statusCode).toBe(201);
    expect(await firstRound(target)).toEqual(["A1–B2", "B1–A3"]);
  });

  it("jusqu'à la finale : résultats saisis et points des pronostics d'arbre et de match recalculés", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    await generate(target);
    expect(
      (await request("PUT", `/stages/${target}/prediction-mode`, { mode: "BOTH" })).statusCode,
    ).toBe(200);
    // Pronostic d'arbre : le premier emplacement gagne toujours (A1 champion).
    let picks: { matchId: string; winnerTeamId: string }[] = [];
    for (;;) {
      const res = await request(
        "PUT",
        `/stages/${target}/bracket-prediction`,
        { picks },
        "spectator",
      );
      expect(res.statusCode, res.body).toBe(200);
      const open = res
        .json<MyBracketPrediction>()
        .bracket.filter((m: SimulatedBracketMatch) => m.state === "open");
      if (open.length === 0) break;
      picks = [
        ...picks,
        ...open.map((m) => ({ matchId: m.matchId, winnerTeamId: m.participants[0]! })),
      ];
    }
    const first = (await stageView(target)).matches.find((m) => m.round === 1 && m.number === 1)!;
    const put = await request(
      "PUT",
      `/matches/${first.id}/prediction`,
      { winnerId: "A1" },
      "spectator",
    );
    expect(put.statusCode, put.body).toBe(200);

    const final = await playStage(target);
    expect(final.championId).toBe("A1");
    expect(bracketsOf(repo.state)[0]!.points).toBeGreaterThan(0);
    expect(repo.state.predictions[0]!.points).toBeGreaterThan(0);
  });
});

describe("pronostics d'arbre et seeding (confirmInvalidation)", () => {
  it("nouveau seeding qui invalide un pronostic d'arbre : 409 sans confirmation, signalé avec", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    await generate(target);
    await request("PUT", `/stages/${target}/prediction-mode`, { mode: "BRACKET" });
    const view = await stageView(target);
    const semi = view.matches.find((m) => m.round === 1 && m.number === 1)!;
    expect(
      (
        await request(
          "PUT",
          `/stages/${target}/bracket-prediction`,
          {
            picks: [{ matchId: semi.id, winnerTeamId: "B2" }],
          },
          "spectator",
        )
      ).statusCode,
    ).toBe(200);

    const order = ["A1", "B1", "B2", "A2"]; // demi-finales A1–A2 et B1–B2 : B2 quitte la 1re
    const refused = await seeding(target, { mode: "MANUAL", order });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({
      code: "invalidation_required",
      invalidated: { bracketPredictions: 1, matchPredictions: 0 },
    });
    expect(await firstRound(target)).toEqual(["A1–B2", "B1–A2"]);

    const ok = await seeding(target, { mode: "MANUAL", order, confirmInvalidation: true });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().generation).toMatchObject({
      regenerated: true,
      invalidated: { bracketPredictions: 1 },
    });
    expect(await firstRound(target)).toEqual(["A1–A2", "B1–B2"]);
    expect(bracketsOf(repo.state)).toHaveLength(1); // jamais supprimé
    const mine = await request(
      "GET",
      `/stages/${target}/bracket-prediction`,
      undefined,
      "spectator",
    );
    expect(mine.json<MyBracketPrediction>().warnings.length).toBeGreaterThan(0);
    const audit = t.prisma.auditRows.find((r) => r.action === "stage.seeding.changed")!;
    expect(audit.after).toMatchObject({ mode: "MANUAL", teams: 4, regenerated: true });
  });

  it.each([
    ["doublon", ["A1", "A1", "B1", "A2"], "order.1"],
    ["équipe absente", ["A1", "B1", "A2"], "order"],
    ["équipe en trop (non qualifiée)", ["A1", "B1", "A2", "B2", "A3"], "order.4"],
    ["équipe inconnue", ["A1", "B1", "A2", "B2", "zz"], "order.4"],
  ])("seeding manuel refusé (400) : %s", async (_, order, field) => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    const res = await seeding(target, { mode: "MANUAL", order });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().errors.map((e: { field: string }) => e.field)).toContain(field);
  });

  it("seeding manuel refusé (400) : équipe d'un autre tournoi", async () => {
    const other = seedTournament(["X1"], [{ format: "single_elimination", settings: ELIM }]);
    expect(other.tournamentId).toBeDefined();
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    const res = await seeding(target, { mode: "MANUAL", order: ["A1", "B1", "A2", "B2", "X1"] });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].message).toContain("appartient à un autre tournoi");
  });

  it("seeding manuel valide avant génération : utilisé tel quel par la génération", async () => {
    const { source, target, groups } = poolsToBracket();
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    const res = await seeding(target, { mode: "MANUAL", order: ["B1", "A1", "B2", "A2"] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ mode: "MANUAL", generation: null });
    expect((await generate(target)).statusCode).toBe(201);
    expect(await firstRound(target)).toEqual(["B1–A2", "A1–B2"]);
  });
});

describe("autres chemins de qualification", () => {
  it("poules → élimination double", async () => {
    const { source, target, groups } = poolsToBracket("ABCD", 4, 2, "double_elimination", false);
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    const res = await generate(target);
    expect(res.statusCode, res.body).toBe(201);
    expect(await firstRound(target)).toEqual(["A1–B2", "C1–D2", "B1–A2", "D1–C2"]);
    const final = await playStage(target);
    expect(final.championId).toBe("A1");
  });

  it("ronde suisse → élimination : top 4 en seeding standard, jusqu'à la finale", async () => {
    const ids = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];
    const { stageIds } = seedTournament(ids, [
      { format: "swiss", settings: { ...ELIM, rounds: 2, qualifiers: 4 } },
      { format: "single_elimination", settings: ELIM },
    ]);
    const [source, target] = stageIds as [string, string];
    // s1 et s3 : 6 points ; s2, s4, s5, s7 : 3 points et Buchholz 6, séparés par la différence de
    // manches (s2 et s5 : +1 ; s4 et s7 : 0). Top 4 : s1, s3, s2, s5.
    const rounds: [number, [string, string, number, number][]][] = [
      [
        1,
        [
          ["s1", "s5", 2, 1],
          ["s2", "s6", 2, 0],
          ["s3", "s7", 2, 1],
          ["s4", "s8", 2, 1],
        ],
      ],
      [
        2,
        [
          ["s1", "s2", 2, 1],
          ["s3", "s4", 2, 1],
          ["s5", "s6", 2, 0],
          ["s7", "s8", 2, 1],
        ],
      ],
    ];
    for (const [round, pairs] of rounds) {
      pairs.forEach(([a, b, x, y], i) => playedDuel(source, round, i + 1, a, b, [x, y]));
    }
    await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_overall", count: 4 },
      placement: { kind: "seeded" },
    });
    const body = (await preview(target)).json<QualificationPreview>();
    expect(body.status, JSON.stringify(body.ties)).toBe("ready");
    expect(body.qualifiers.map((q) => q.teamId)).toEqual(["s1", "s3", "s2", "s5"]);
    expect((await generate(target)).statusCode).toBe(201);
    const final = await playStage(target);
    expect(final.championId).toBe(body.qualifiers[0]!.teamId);
  });

  it("élimination simple → élimination : top 4 ; correction de la source → cible périmée mais intacte", async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `e${i + 1}`);
    const { stageIds } = seedTournament(ids, [
      { format: "single_elimination", settings: { ...ELIM, qualifiers: 4 } },
      { format: "single_elimination", settings: ELIM },
    ]);
    const [source, target] = stageIds as [string, string];
    expect((await request("POST", `/stages/${source}/matches/generate`)).statusCode).toBe(201);
    await playStage(source);
    await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_overall", count: 4 },
      placement: { kind: "seeded" },
    });
    expect((await generate(target)).statusCode).toBe(201);
    expect(await firstRound(target)).toEqual(["e1–e4", "e2–e3"]);
    const targetBefore = JSON.stringify(repo.state.matches.filter((m) => m.stageId === target));

    // Correction de la finale de la source (#49) : e2 champion au lieu de e1.
    const finalMatch = (await stageView(source)).matches.find((m) => m.round === 3)!;
    const fix = await request("POST", `/matches/${finalMatch.id}/result/correct`, {
      games: [{ scores: [0, 1] }],
      reason: "Erreur de saisie",
    });
    expect(fix.statusCode, fix.body).toBe(201);
    expect(JSON.stringify(repo.state.matches.filter((m) => m.stageId === target))).toBe(
      targetBefore,
    );
    const stale = (await preview(target)).json<QualificationPreview>();
    expect(stale.stale).toBe(true);
    expect(stale.staleReasons).toEqual(["source_results_changed", "placement_changed"]);
    expect(stale.warnings.map((w) => w.code)).toContain("stale");

    // Un match de la cible a commencé : l'avertissement le dit, la regénération est refusée.
    const started = repo.state.matches.find((m) => m.stageId === target && m.round === 1)!;
    started.status = "live";
    const after = (await preview(target)).json<QualificationPreview>();
    expect(after.startedMatches).toBe(1);
    expect(after.warnings.map((w) => w.code)).toContain("target_started");
    expect((await generate(target)).json().code).toBe("PHASE_COMMENCEE");
  });

  it("6 qualifiés (3 poules × 2) : arbre de 8, exempts aux têtes de série", async () => {
    const { source, target, groups } = poolsToBracket("ABC", 4, 2);
    playGroups(source, groups);
    await qualify(target, { sourceStageId: source, rule: { kind: "top_per_group", perGroup: 2 } });
    expect((await generate(target)).statusCode).toBe(201);
    const round1 = await firstRound(target);
    expect(round1.filter((m) => m.includes("exempt"))).toHaveLength(2);
    // Les exempts vont aux têtes de série du premier niveau : deux 1ers de poule.
    for (const m of round1.filter((x) => x.includes("exempt")))
      expect(m).toMatch(/^[ABC]1–exempt$/);
  });

  it("phase suivante sans règle : génération refusée (409) ; première phase : comme #35", async () => {
    const { source, target } = poolsToBracket();
    expect((await generate(target)).json().code).toBe("QUALIFICATION_ABSENTE");
    expect((await preview(target)).json().code).toBe("QUALIFICATION_ABSENTE");
    expect((await generate(source)).json().code).toBe("FORMAT_INCOMPATIBLE");
    const { stageIds } = seedTournament(
      ["a", "b", "c", "d"],
      [{ format: "single_elimination", settings: ELIM }],
    );
    const res = await generate(stageIds[0]!);
    expect(res.statusCode, res.body).toBe(201);
    expect(await firstRound(stageIds[0]!)).toEqual(["a–d", "b–c"]);
  });
});

describe("OpenAPI", () => {
  it("documente les quatre routes et tous leurs codes de réponse", () => {
    const doc = createOpenApiDocument(t.app);
    const routes = {
      "/stages/{stageId}/qualification": { put: ["200", "400", "401", "403", "404", "409"] },
      "/stages/{stageId}/qualification-preview": { get: ["200", "401", "403", "404", "409"] },
      "/stages/{stageId}/seeding": { put: ["200", "400", "401", "403", "404", "409"] },
      "/stages/{stageId}/generate": { post: ["201", "400", "401", "403", "404", "409"] },
    } as const;
    for (const [path, methods] of Object.entries(routes)) {
      for (const [method, codes] of Object.entries(methods)) {
        const operation = (
          doc.paths[path] as Record<string, { responses: Record<string, unknown> }>
        )[method];
        expect(operation, `${method} ${path}`).toBeDefined();
        expect(Object.keys(operation!.responses).sort()).toEqual([...codes].sort());
      }
    }
  });
});

describe("règle de qualification : cas refusés", () => {
  it("phase inconnue (404), source inconnue ou postérieure (400), effectif annoncé différent (400)", async () => {
    expect(
      (await qualify("inconnue", { sourceStageId: "x", rule: { kind: "top_overall", count: 2 } }))
        .statusCode,
    ).toBe(404);
    expect((await preview("inconnue")).statusCode).toBe(404);
    const { stageIds } = seedTournament(
      ["a", "b", "c", "d"],
      [
        { format: "single_elimination", settings: ELIM },
        { format: "single_elimination", settings: ELIM },
        { format: "single_elimination", settings: ELIM },
      ],
    );
    const [, second, third] = stageIds;
    const unknown = await qualify(second!, {
      sourceStageId: "absente",
      rule: { kind: "top_overall", count: 2 },
    });
    expect(unknown.statusCode).toBe(400);
    const after = await qualify(second!, {
      sourceStageId: third,
      rule: { kind: "top_overall", count: 2 },
    });
    expect(after.statusCode).toBe(400);
    expect(JSON.stringify(after.json())).toMatch(/doit précéder/);

    const { source, target } = poolsToBracket();
    const mismatch = await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_overall", count: 2 },
    });
    expect(mismatch.statusCode).toBe(400);
    expect(JSON.stringify(mismatch.json())).toMatch(/en annonce 4/);
  });

  it("phase source supprimée après la règle : 409 à la prévisualisation", async () => {
    const { source, target } = poolsToBracket();
    const ok = await qualify(target, {
      sourceStageId: source,
      rule: { kind: "top_per_group", perGroup: 2 },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    repo.stages.delete(source);
    const res = await preview(target);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("PHASE_SOURCE_INTROUVABLE");
  });
});
