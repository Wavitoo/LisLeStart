/**
 * Forfaits et disqualifications dans les classements (#45) : poules, ronde suisse, FFA,
 * qualifications, notation des pronostics. Équipes fictives A, B, C… ; barème 3/1/0.
 */
import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { scoreBracketPrediction } from "./bracket-prediction.js";
import { computeFfaStandings, type FfaGameResult, type FfaLobby } from "./ffa.js";
import { excludeFromRanking, rankRoundRobin } from "./final-standings.js";
import { DEFAULT_PREDICTION_SCORING, scorePrediction } from "./prediction-scoring.js";
import { computeQualification } from "./qualification.js";
import { computeStandings, type RoundRobinResult } from "./round-robin.js";
import { buildBracket } from "./single-elimination.js";
import {
  computeSwissStandings,
  generateRound,
  type SwissPlayedRound,
  type SwissResult,
} from "./swiss.js";

const team = (id: string, seed: number): Participant => ({ id, name: `Équipe ${id}`, seed });
const ABCD = ["A", "B", "C", "D"].map((id, i) => team(id, i + 1));

const rr = (x: string, y: string, sx: number, sy: number): RoundRobinResult => ({
  participants: [x, y],
  scores: [sx, sy],
});

/** Exemple chiffré de docs/tournament-formats.md : B est disqualifiée après deux matchs. */
const POOL: RoundRobinResult[] = [
  rr("A", "B", 2, 0),
  rr("D", "C", 2, 1),
  rr("A", "C", 2, 1),
  rr("B", "D", 2, 0),
  rr("A", "D", 2, 0),
];

const summary = (rows: ReturnType<typeof computeStandings>["rows"]) =>
  rows.map((r) => ({
    id: r.participant.id,
    rank: r.rank,
    points: r.points,
    gd: r.gameDifference,
    ...(r.disqualified ? { dq: true } : {}),
  }));

describe("poules (critère 2)", () => {
  it("poule de 4 avec un forfait : victoire comptée aux points, hors écart de manches", () => {
    const results = [
      { ...rr("A", "B", 2, 0), outcome: "forfeit" as const, forfeitingId: "B" },
      rr("C", "D", 2, 1),
    ];
    const { rows } = computeStandings(ABCD, results);
    const a = rows.find((r) => r.participant.id === "A")!;
    const b = rows.find((r) => r.participant.id === "B")!;
    expect(a).toMatchObject({ wins: 1, points: 3, gamesFor: 0, gameDifference: 0 });
    expect(b).toMatchObject({ losses: 1, points: 0, gamesAgainst: 0 });
  });

  it("double forfait : une défaite pour chacune", () => {
    const { rows } = computeStandings(ABCD, [{ ...rr("A", "B", 0, 0), outcome: "double_forfeit" }]);
    expect(rows.filter((r) => r.losses === 1).map((r) => r.participant.id)).toEqual(["A", "B"]);
  });

  it("disqualification après deux matchs, CONSERVER : classement de l'exemple", () => {
    const out = computeStandings(ABCD, POOL, {}, { disqualified: new Map([["B", "keep"]]) });
    expect(summary(out.rows)).toEqual([
      { id: "A", rank: 1, points: 9, gd: 5 },
      // D et C à 3 points : la confrontation directe (D a battu C) départage
      { id: "D", rank: 2, points: 3, gd: -3 },
      { id: "C", rank: 3, points: 3, gd: -2 },
      { id: "B", rank: 4, points: 3, gd: 0, dq: true },
    ]);
    expect(out.walkovers).toEqual([["C", "B"]]);
    expect(out).toMatchObject({ playedMatches: 6, totalMatches: 6, complete: true });
    expect(out.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("disqualification après deux matchs, ANNULER : ses matchs sont ignorés", () => {
    const out = computeStandings(ABCD, POOL, {}, { disqualified: new Map([["B", "void"]]) });
    expect(summary(out.rows)).toEqual([
      { id: "A", rank: 1, points: 6, gd: 3 },
      { id: "D", rank: 2, points: 3, gd: -1 },
      { id: "C", rank: 3, points: 0, gd: -2 },
      { id: "B", rank: 4, points: 0, gd: 0, dq: true },
    ]);
    expect(out.rows[3]!.played).toBe(0);
    expect(out).toMatchObject({ playedMatches: 3, totalMatches: 3, complete: true });
  });

  it("disqualification avant le premier match : victoires d'office, ex æquo recalculés", () => {
    const keep = computeStandings(ABCD, [], {}, { disqualified: new Map([["B", "keep"]]) });
    expect(summary(keep.rows)).toEqual([
      { id: "A", rank: 1, points: 3, gd: 0 },
      { id: "C", rank: 1, points: 3, gd: 0 },
      { id: "D", rank: 1, points: 3, gd: 0 },
      { id: "B", rank: 4, points: 0, gd: 0, dq: true },
    ]);
    expect(keep.rows.slice(0, 3).every((r) => r.exAequo)).toBe(true);
    expect(keep.complete).toBe(false);

    const voided = computeStandings(ABCD, [], {}, { disqualified: new Map([["B", "void"]]) });
    expect(voided.totalMatches).toBe(3);
    expect(voided.rows.slice(0, 3).every((r) => r.points === 0 && r.exAequo)).toBe(true);
  });

  it("poules de tailles différentes : disqualifié exclu des qualifiés, le suivant monte", () => {
    const groupB = ["E", "F", "G"].map((id, i) => team(id, i + 5));
    const standingsA = computeStandings(ABCD, POOL, {}, { disqualified: new Map([["A", "keep"]]) });
    const standingsB = computeStandings(groupB, [
      rr("E", "F", 2, 0),
      rr("E", "G", 2, 0),
      rr("F", "G", 2, 1),
    ]);
    const ranking = rankRoundRobin([standingsA, standingsB]);
    const input = {
      rule: { kind: "top_per_group" as const, perGroup: 2 },
      placement: { kind: "seeded" as const },
    };
    const excluded = excludeFromRanking(ranking, new Set(["A"]));
    expect(excluded.groups[0]!.rows.map((r) => r.participantId)).not.toContain("A");
    const out = computeQualification(excluded, input);
    expect(out.qualifiers.map((q) => q.teamId)).not.toContain("A");
    expect(out.qualifiers).toHaveLength(4);
    expect(out.qualifiers.map((q) => q.teamId)).toEqual(expect.arrayContaining(["E", "F"]));
  });

  it("entrées non mutées, même sortie à chaque appel", () => {
    const copy = structuredClone(POOL);
    const options = { disqualified: new Map([["B", "keep" as const]]) };
    const one = computeStandings(ABCD, POOL, {}, options);
    expect(computeStandings(ABCD, [...POOL].reverse(), {}, options).rows).toEqual(one.rows);
    expect(POOL).toEqual(copy);
  });
});

/** Ronde suisse fictive à 4 : ronde 1 A-B, C-D ; ronde 2 A-C, B-D ; ronde 3 B-C, exempt A. */
const sw = (round: number, number: number, a: string, b: string, sa: number, sb: number) => ({
  pairing: { round, number, slots: [a, b] as [string, string] },
  result: {
    round,
    number,
    slots: [
      { participantId: a, score: sa },
      { participantId: b, score: sb },
    ],
  } as SwissResult,
});

function swissRounds(): SwissPlayedRound[] {
  const r1 = [sw(1, 1, "A", "B", 2, 0), sw(1, 2, "C", "D", 2, 1)];
  const r2 = [sw(2, 1, "A", "C", 2, 0), sw(2, 2, "D", "B", 2, 0)];
  const r3 = [sw(3, 1, "C", "B", 2, 0)];
  return [
    { round: 1, pairings: r1.map((x) => x.pairing), bye: null, results: r1.map((x) => x.result) },
    { round: 2, pairings: r2.map((x) => x.pairing), bye: null, results: r2.map((x) => x.result) },
    { round: 3, pairings: r3.map((x) => x.pairing), bye: "A", results: r3.map((x) => x.result) },
  ];
}

const swissSummary = (rows: ReturnType<typeof computeSwissStandings>) =>
  rows.map((r) => ({
    id: r.participant.id,
    points: r.points,
    buchholz: r.buchholz,
    ...(r.disqualified ? { dq: true } : {}),
  }));

describe("ronde suisse (critère 2)", () => {
  it("forfait pendant une ronde : défaite sans manche, adversaire victorieux", () => {
    const rounds = swissRounds().slice(0, 1);
    rounds[0]!.results[1] = { ...rounds[0]!.results[1]!, outcome: "forfeit", forfeitingId: "D" };
    const rows = computeSwissStandings(ABCD, rounds, { rounds: 3 });
    expect(rows.find((r) => r.participant.id === "C")).toMatchObject({
      wins: 1,
      points: 3,
      gamesFor: 0,
    });
    expect(rows.find((r) => r.participant.id === "D")).toMatchObject({ losses: 1, points: 0 });
  });

  it("Buchholz avec un adversaire disqualifié, CONSERVER : score figé de l'adversaire", () => {
    const rows = computeSwissStandings(ABCD, swissRounds(), {
      rounds: 3,
      withdrawals: [{ participantId: "D", fromRound: 3, policy: "keep" }],
    });
    expect(swissSummary(rows)).toEqual([
      { id: "A", points: 9, buchholz: 6 },
      { id: "C", points: 6, buchholz: 12 },
      { id: "B", points: 0, buchholz: 18 },
      { id: "D", points: 3, buchholz: 6, dq: true },
    ]);
  });

  it("Buchholz avec un adversaire disqualifié, ANNULER : ses matchs sont ignorés", () => {
    const rows = computeSwissStandings(ABCD, swissRounds(), {
      rounds: 3,
      withdrawals: [{ participantId: "D", fromRound: 3, policy: "void" }],
    });
    expect(swissSummary(rows)).toEqual([
      { id: "A", points: 9, buchholz: 3 },
      { id: "C", points: 3, buchholz: 9 },
      { id: "B", points: 0, buchholz: 12 },
      { id: "D", points: 0, buchholz: 0, dq: true },
    ]);
  });

  it("disqualification pendant une ronde : son match non joué est gagné d'office", () => {
    const rounds = swissRounds().slice(0, 1);
    rounds[0]!.results = [rounds[0]!.results[0]!];
    const options = {
      rounds: 3,
      withdrawals: [{ participantId: "D", fromRound: 2, policy: "keep" as const }],
    };
    const rows = computeSwissStandings(ABCD, rounds, options);
    // C gagne d'office : 3 points, mais D n'est pas un adversaire pour son Buchholz
    expect(rows.find((r) => r.participant.id === "C")).toMatchObject({ points: 3, buchholz: 0 });
    expect(rows.find((r) => r.participant.id === "D")).toMatchObject({ points: 0, losses: 0 });
    // La ronde suivante se génère sans attendre ce match
    expect(() => generateRound(ABCD, rounds, options)).not.toThrow();
  });

  it("disqualification entre deux rondes : retirée, nombre impair → exempt, aucune revanche", () => {
    const six = ["A", "B", "C", "D", "E", "F"].map((id, i) => team(id, i + 1));
    const r1 = generateRound(six, []);
    const played: SwissPlayedRound[] = [
      {
        ...r1,
        results: r1.pairings.map((p) => ({
          round: 1,
          number: p.number,
          slots: [
            { participantId: p.slots[0], score: 2 },
            { participantId: p.slots[1], score: 0 },
          ],
        })),
      },
    ];
    const options = {
      withdrawals: [{ participantId: "A", fromRound: 2, policy: "keep" as const }],
    };
    const r2 = generateRound(six, played, options);
    const paired = r2.pairings.flatMap((p) => p.slots);
    expect(paired).not.toContain("A");
    expect(r2.bye).not.toBeNull();
    expect(new Set([...paired, r2.bye]).size).toBe(5);
    const met = new Set(r1.pairings.map((p) => [...p.slots].sort().join("-")));
    expect(r2.pairings.every((p) => !met.has([...p.slots].sort().join("-")))).toBe(true);

    const standings = computeSwissStandings(six, [...played, { ...r2, results: [] }], options);
    expect(standings.at(-1)).toMatchObject({ participant: { id: "A" }, disqualified: true });
    // Apparier un disqualifié est refusé
    const bad = {
      ...r2,
      pairings: [{ round: 2, number: 1, slots: ["A", "B"] as [string, string] }],
    };
    expect(() => computeSwissStandings(six, [...played, { ...bad, results: [] }], options)).toThrow(
      /disqualifié depuis le tour 2/,
    );
  });

  it("disqualification de l'équipe qui avait eu l'exempt", () => {
    const five = ["A", "B", "C", "D", "E"].map((id, i) => team(id, i + 1));
    const r1 = generateRound(five, []);
    const byeTeam = r1.bye!;
    const played: SwissPlayedRound[] = [
      {
        ...r1,
        results: r1.pairings.map((p) => ({
          round: 1,
          number: p.number,
          slots: [
            { participantId: p.slots[0], score: 2 },
            { participantId: p.slots[1], score: 0 },
          ],
        })),
      },
    ];
    for (const policy of ["keep", "void"] as const) {
      const options = { withdrawals: [{ participantId: byeTeam, fromRound: 2, policy }] };
      const r2 = generateRound(five, played, options);
      expect(r2.bye).toBeNull();
      expect(r2.pairings).toHaveLength(2);
      const row = computeSwissStandings(five, played, options).at(-1)!;
      expect(row).toMatchObject({ participant: { id: byeTeam }, disqualified: true });
      expect(row.points).toBe(policy === "keep" ? 3 : 0);
    }
  });

  it("sans retrait, comportement d'avant #45", () => {
    const rounds = swissRounds().slice(0, 2);
    expect(computeSwissStandings(ABCD, rounds, { rounds: 3, withdrawals: [] })).toEqual(
      computeSwissStandings(ABCD, rounds, { rounds: 3 }),
    );
  });
});

describe("FFA", () => {
  const lobby: FfaLobby = {
    number: 1,
    participants: ["a", "b", "c", "d"].map((id, i) => team(id, i + 1)),
  };
  const settings = { plannedGames: 2 };
  const rows = (games: FfaGameResult[], policy: "keep" | "void") =>
    computeFfaStandings(lobby, games, settings, {
      disqualified: new Map([["b", policy]]),
    }).rows.map((r) => [r.participant.id, r.points, r.rank, r.disqualified ?? false]);

  it("ANNULER : retiré de chaque manche, les autres remontent, classement recalculé", () => {
    const games = [
      { number: 1, ranking: ["a", "b", "c", "d"] },
      { number: 2, ranking: ["b", "a", "d", "c"] },
    ];
    expect(rows(games, "void")).toEqual([
      ["a", 8, 1, false],
      ["d", 5, 2, false],
      ["c", 5, 3, false],
      ["b", 0, 4, true],
    ]);
  });

  it("CONSERVER : manches jouées gardées, absent des suivantes, classé dernier", () => {
    const games = [
      { number: 1, ranking: ["a", "b", "c", "d"] },
      { number: 2, ranking: ["a", "d", "c"] },
    ];
    expect(rows(games, "keep")).toEqual([
      ["a", 8, 1, false],
      ["d", 4, 2, false],
      ["c", 4, 3, false],
      ["b", 3, 4, true],
    ]);
  });

  it("un participant non disqualifié absent d'une manche reste refusé", () => {
    expect(() =>
      computeFfaStandings(lobby, [{ number: 1, ranking: ["a", "b", "c"] }], settings, {
        disqualified: new Map([["b", "keep"]]),
      }),
    ).toThrow(/absent/);
  });
});

describe("pronostics", () => {
  const context = (status: "walkover" | "forfeit") => ({
    bestOf: 3,
    roundIndex: 1,
    participants: ["A", "B"] as const,
    result: status === "walkover" ? { status, winnerId: "A" } : { status },
  });

  it("victoire d'office ou forfait interne : vainqueur crédité, jamais de bonus de score", () => {
    const score = scorePrediction(
      { winnerId: "A", score: "2-0" },
      context("walkover"),
      DEFAULT_PREDICTION_SCORING,
    );
    expect(score.status).toBe("scored");
    expect(score.breakdown).toMatchObject({ exactScoreBonus: 0 });
    expect(score.points).toBe(score.breakdown!.roundPoints);
    expect(
      scorePrediction(
        { winnerId: "B", score: null },
        context("walkover"),
        DEFAULT_PREDICTION_SCORING,
      ).points,
    ).toBe(0);
  });

  it("forfait d'un tournoi importé : inchangé (aucun point)", () => {
    expect(
      scorePrediction(
        { winnerId: "A", score: null },
        context("forfeit"),
        DEFAULT_PREDICTION_SCORING,
      ),
    ).toMatchObject({ status: "cancelled", points: null });
  });

  it("arbre : match gagné d'office noté, choix d'une équipe disqualifiée signalé", () => {
    const bracket = buildBracket(["A", "B", "C", "D"].map((id, i) => team(id, i + 1)));
    const tree = { kind: "single_elimination" as const, bracket };
    const r1 = bracket.matches.find((m) => m.round === 1 && m.number === 1)!;
    const [x, y] = r1.slots.map((s) => s.participantId!) as [string, string];
    const out = scoreBracketPrediction(
      tree,
      [{ match: r1, winnerId: y }],
      [{ match: r1, outcome: { status: "walkover", winnerId: x } }],
      DEFAULT_PREDICTION_SCORING,
      { disqualified: new Set([y]) },
    );
    expect(out.breakdown[0]).toMatchObject({ status: "wrong", points: 0, disqualified: true });
    expect(out.points).toBe(0);
  });
});
