import type {
  Participant,
  PlacementRef,
  PlacementRule,
  QualificationRule,
} from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { applyDoubleResults, buildDoubleBracket } from "./double-elimination.js";
import { computeFfaStandings } from "./ffa.js";
import {
  rankElimination,
  rankFfa,
  rankRoundRobin,
  rankSwiss,
  type SourceRanking,
} from "./final-standings.js";
import {
  computeQualification,
  placementFromOrder,
  QualificationError,
  validateManualSeeding,
  validateQualification,
  type QualificationInput,
} from "./qualification.js";
import { computeStandings, type RoundRobinResult } from "./round-robin.js";
import { applyResults, buildBracket, type MatchResult } from "./single-elimination.js";
import { computeSwissStandings, type SwissPlayedRound } from "./swiss.js";

const p = (id: string, seed: number | null = null): Participant => ({ id, name: id, seed });

/**
 * Poule où l'équipe d'indice i bat toutes les suivantes, sur le score `score` (par défaut 2-0).
 * `overrides` : score d'une paire précise, clé « a-b » (a placé avant b).
 */
function group(
  ids: readonly string[],
  score: [number, number] = [2, 0],
  overrides: Record<string, [number, number]> = {},
) {
  const participants = ids.map((id, i) => p(id, i + 1));
  const results: RoundRobinResult[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      results.push({
        participants: [ids[i]!, ids[j]!],
        scores: overrides[`${ids[i]}-${ids[j]}`] ?? score,
      });
    }
  }
  return computeStandings(participants, results);
}

const groupsOf = (letters: string, size: number) =>
  [...letters].map((g) => Array.from({ length: size }, (_, i) => `${i + 1}${g}`));

const input = (
  rule: QualificationRule,
  placement: PlacementRule = { kind: "cross_groups" },
  tiebreaks: { teams: string[] }[] = [],
): QualificationInput => ({ rule, placement, tiebreaks });

/** Paires du premier tour, dans l'ordre de l'arbre (« 1A–2B »). */
const firstRound = (positions: readonly (string | null)[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < positions.length; i += 2) {
    out.push(`${positions[i] ?? "exempt"}–${positions[i + 1] ?? "exempt"}`);
  }
  return out;
};

/** Tour où deux positions peuvent se rencontrer au plus tôt. */
const meet = (positions: readonly (string | null)[], a: string, b: string): number =>
  32 - Math.clz32(positions.indexOf(a) ^ positions.indexOf(b));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe("croisement automatique entre poules", () => {
  it("2 poules de 4, 2 premiers : 1A–2B et 1B–2A, les deux équipes d'une poule en finale seulement", () => {
    const ranking = rankRoundRobin(groupsOf("AB", 4).map((ids) => group(ids)));
    const out = computeQualification(ranking, input({ kind: "top_per_group", perGroup: 2 }));
    expect(out.status).toBe("ready");
    expect(firstRound(out.placement!.positions)).toEqual(["1A–2B", "1B–2A"]);
    expect(meet(out.placement!.positions, "1A", "2A")).toBe(2);
    expect(out.warnings).toEqual([]);
    expect(out.qualifiers.map((q) => [q.teamId, q.origin.label, q.seed])).toEqual([
      ["1A", "1er du groupe A", 1],
      ["1B", "1er du groupe B", 2],
      ["2A", "2e du groupe A", 3],
      ["2B", "2e du groupe B", 4],
    ]);
  });

  it("4 poules de 4, 2 premiers : 1A–2B, 1C–2D | 1B–2A, 1D–2C, demi-arbres équilibrés", () => {
    const ranking = rankRoundRobin(groupsOf("ABCD", 4).map((ids) => group(ids)));
    const out = computeQualification(ranking, input({ kind: "top_per_group", perGroup: 2 }));
    const positions = out.placement!.positions;
    expect(firstRound(positions)).toEqual(["1A–2B", "1C–2D", "1B–2A", "1D–2C"]);
    // Chaque demi-arbre : deux 1ers et deux 2es ; deux équipes d'une poule ne se croisent qu'en finale.
    const top = positions.slice(0, 4);
    expect(top.filter((id) => id!.startsWith("1"))).toHaveLength(2);
    for (const g of "ABCD") expect(meet(positions, `1${g}`, `2${g}`)).toBe(3);
    expect(out.warnings).toEqual([]);
  });

  it("3 poules, 2 premiers + 2 meilleurs 3es : 8 qualifiés, aucune rencontre d'une même poule au 1er tour", () => {
    // Les 3es sont départagés par leur différence de manches moyenne : B (2-1 partout) > C > A.
    const ranking = rankRoundRobin([
      group(["1A", "2A", "3A", "4A"]),
      group(["1B", "2B", "3B", "4B"], [2, 1]),
      group(["1C", "2C", "3C", "4C"], [2, 0], { "3C-4C": [3, 0] }),
    ]);
    const out = computeQualification(
      ranking,
      input({ kind: "top_per_group", perGroup: 2, bestOfRank: { rank: 3, count: 2 } }),
    );
    expect(out.status).toBe("ready");
    const positions = out.placement!.positions;
    expect(positions).toHaveLength(8);
    expect(
      out.qualifiers.filter((q) => q.origin.bestOfRankIndex !== null).map((q) => q.teamId),
    ).toEqual(["3B", "3C"]);
    expect(out.qualifiers.find((q) => q.teamId === "3B")!.origin.label).toBe(
      "meilleur 3e n° 1 (3e du groupe B)",
    );
    for (let i = 0; i < 8; i += 2) {
      expect(positions[i]!.slice(1)).not.toBe(positions[i + 1]!.slice(1));
    }
    expect(out.warnings.map((w) => w.code)).not.toContain("same_group_first_round");
  });

  it("poules de tailles différentes : avertissement, comparaison des 3es sur des moyennes", () => {
    const ranking = rankRoundRobin([
      group(["1A", "2A", "3A", "4A"]),
      group(["1B", "2B", "3B", "4B"]),
      group(["1C", "2C", "3C"], [2, 1]),
    ]);
    const out = computeQualification(
      ranking,
      input({ kind: "top_per_group", perGroup: 2, bestOfRank: { rank: 3, count: 1 } }),
    );
    expect(out.warnings.map((w) => w.code)).toContain("groups_unequal_size");
    // 3C : 0 point en 2 matchs (moyenne 0) ; 3A et 3B : 3 points en 3 matchs ; égalité A/B parfaite.
    expect(out.status).toBe("manual_decision_required");
    expect(out.ties).toEqual([
      expect.objectContaining({ teams: ["3A", "3B"], places: 1, group: null }),
    ]);
  });

  it("6 qualifiés (non puissance de 2) : arbre de 8, les exempts vont aux têtes de série", () => {
    const ranking = rankRoundRobin(groupsOf("ABC", 4).map((ids) => group(ids)));
    const out = computeQualification(ranking, input({ kind: "top_per_group", perGroup: 2 }));
    const { positions, size, seeds } = out.placement!;
    expect(size).toBe(8);
    const seedOf = new Map(seeds.map((s) => [s.participantId, s.seed]));
    const byes = firstRound(positions).filter((m) => m.includes("exempt"));
    expect(byes).toHaveLength(2);
    for (const m of byes) expect(seedOf.get(m.split("–")[0]!)).toBeLessThanOrEqual(2);
    expect(
      seeds
        .slice(0, 3)
        .map((s) => s.participantId)
        .sort(),
    ).toEqual(["1A", "1B", "1C"]);
  });
});

describe("autres formats sources", () => {
  /** Une ronde suisse d'une seule ronde : l'équipe k bat l'équipe k + n/2 (2-0). */
  function swissOneRound(ids: readonly string[]) {
    const half = ids.length / 2;
    const pairings = Array.from({ length: half }, (_, k) => ({
      round: 1,
      number: k + 1,
      slots: [ids[k]!, ids[k + half]!] as [string, string],
    }));
    const round: SwissPlayedRound = {
      round: 1,
      pairings,
      bye: null,
      results: pairings.map((pg) => ({
        round: 1,
        number: pg.number,
        slots: [
          { participantId: pg.slots[0], score: 2 },
          { participantId: pg.slots[1], score: 0 },
        ],
      })),
    };
    return computeSwissStandings(
      ids.map((id, i) => p(id, i + 1)),
      [round],
      { rounds: 1 },
    );
  }

  it("top 8 d'une ronde suisse vers un arbre de 8 : seeding standard 1–8, 4–5, 2–7, 3–6", () => {
    const ids = Array.from({ length: 16 }, (_, i) => `s${String(i + 1).padStart(2, "0")}`);
    const out = computeQualification(
      rankSwiss(swissOneRound(ids), true),
      input({ kind: "top_overall", count: 8 }, { kind: "seeded" }),
    );
    expect(out.status).toBe("ready");
    const order = out.placement!.seeds.map((s) => s.participantId);
    expect(order).toEqual(ids.slice(0, 8));
    expect(out.placement!.positions).toEqual(placementFromOrder(order).positions);
    expect(firstRound(out.placement!.positions)).toEqual([
      "s01–s08",
      "s04–s05",
      "s02–s07",
      "s03–s06",
    ]);
    expect(out.qualifiers[0]!.origin.label).toBe("1er du classement");
  });

  it("égalité en suisse que seule la tête de série sépare, à la limite : décision manuelle", () => {
    // a, b, c : 3 points, Buchholz 0, +2 chacun ; 2 places pour 3 équipes.
    const out = computeQualification(
      rankSwiss(swissOneRound(["a", "b", "c", "d", "e", "f"]), true),
      input({ kind: "top_overall", count: 2 }, { kind: "seeded" }),
    );
    expect(out.status).toBe("manual_decision_required");
    expect(out.ties).toEqual([expect.objectContaining({ teams: ["a", "b", "c"], places: 2 })]);
  });

  it("top 4 d'une phase FFA (un lobby de 8)", () => {
    const lobby = {
      number: 1,
      participants: Array.from({ length: 8 }, (_, i) => p(`f${i + 1}`, i + 1)),
    };
    const ranking = ["f3", "f1", "f2", "f5", "f4", "f6", "f8", "f7"];
    const standings = computeFfaStandings(
      lobby,
      [
        { number: 1, ranking },
        { number: 2, ranking },
      ],
      { plannedGames: 2 },
    );
    const out = computeQualification(
      rankFfa([standings]),
      input({ kind: "top_overall", count: 4 }, { kind: "seeded" }),
    );
    expect(out.status).toBe("ready");
    expect(out.placement!.seeds.map((s) => s.participantId)).toEqual(["f3", "f1", "f2", "f5"]);
    expect(firstRound(out.placement!.positions)).toEqual(["f3–f5", "f1–f2"]);
  });

  it("élimination simple vers une autre phase : top 4 = demi-finalistes ; top 3 = décision manuelle", () => {
    const bracket = buildBracket(Array.from({ length: 8 }, (_, i) => p(`e${i + 1}`, i + 1)));
    const results: MatchResult[] = [
      { match: { round: 1, number: 1 }, winnerId: "e1" },
      { match: { round: 1, number: 2 }, winnerId: "e4" },
      { match: { round: 1, number: 3 }, winnerId: "e2" },
      { match: { round: 1, number: 4 }, winnerId: "e3" },
      { match: { round: 2, number: 1 }, winnerId: "e1" },
      { match: { round: 2, number: 2 }, winnerId: "e3" },
      { match: { round: 3, number: 1 }, winnerId: "e3" },
    ];
    const state = applyResults(bracket, results);
    const ranking = rankElimination({
      format: "single_elimination",
      participants: bracket.seeds.map((s) => ({ id: s.participantId, seed: s.seed })),
      championId: state.championId,
      matches: state.matches.map((m) => ({
        bracket: null,
        bracketRound: m.round,
        state: m.state,
        isBye: m.isBye,
        winnerId: m.winnerId,
        participants: m.slots.map((s) => s.participantId),
      })),
    });
    expect(ranking.groups[0]!.rows.map((r) => [r.participantId, r.rank])).toEqual([
      ["e3", 1],
      ["e1", 2],
      ["e2", 3],
      ["e4", 3],
      ["e5", 5],
      ["e6", 5],
      ["e7", 5],
      ["e8", 5],
    ]);
    const top4 = computeQualification(
      ranking,
      input({ kind: "top_overall", count: 4 }, { kind: "seeded" }),
    );
    expect(top4.placement!.seeds.map((s) => s.participantId)).toEqual(["e3", "e1", "e2", "e4"]);
    const top3 = computeQualification(
      ranking,
      input({ kind: "top_overall", count: 3 }, { kind: "seeded" }),
    );
    expect(top3.status).toBe("manual_decision_required");
    expect(top3.ties[0]).toMatchObject({ teams: ["e2", "e4"], places: 1 });
  });

  it("élimination non terminée : aucun qualifié, statut incomplet", () => {
    const bracket = buildBracket([p("a", 1), p("b", 2), p("c", 3), p("d", 4)]);
    const state = applyResults(bracket, []);
    const ranking = rankElimination({
      format: "single_elimination",
      participants: bracket.seeds.map((s) => ({ id: s.participantId, seed: s.seed })),
      championId: state.championId,
      matches: [],
    });
    const out = computeQualification(ranking, input({ kind: "top_overall", count: 2 }));
    expect(out).toMatchObject({ status: "incomplete", qualifiers: [], placement: null });
  });

  it("élimination double : champion, finaliste, puis par tour du bracket des perdants", () => {
    const bracket = buildDoubleBracket([p("a", 1), p("b", 2), p("c", 3), p("d", 4)], {
      grandFinalReset: false,
    });
    // Gagnants : a bat d, b bat c, a bat b ; perdants : c bat d, b bat c ; grande finale : a bat b.
    const byRound = (round: number, number: number, winnerId: string): MatchResult => ({
      match: { round, number },
      winnerId,
    });
    const state = applyDoubleResults(bracket, [
      byRound(1, 1, "a"),
      byRound(1, 2, "b"),
      byRound(2, 1, "a"),
      byRound(3, 1, "c"),
      byRound(4, 1, "b"),
      byRound(5, 1, "a"),
    ]);
    expect(state.championId).toBe("a");
    const ranking = rankElimination({
      format: "double_elimination",
      participants: bracket.seeds.map((s) => ({ id: s.participantId, seed: s.seed })),
      championId: state.championId,
      matches: state.matches.map((m) => ({
        bracket: m.bracket,
        bracketRound: m.bracketRound,
        state: m.state,
        isBye: m.isBye,
        winnerId: m.winnerId,
        participants: m.slots.map((s) => s.participantId),
      })),
    });
    expect(ranking.groups[0]!.rows.map((r) => [r.participantId, r.rank])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
      ["d", 4],
    ]);
  });
});

describe("égalités à la limite de qualification", () => {
  /** Poule de 4 où 2 et 3 sont parfaitement à égalité (2-1 l'un contre l'autre… nul 1-1). */
  const tiedGroup = (g: string) =>
    group([`1${g}`, `2${g}`, `3${g}`, `4${g}`], [2, 0], { [`2${g}-3${g}`]: [1, 1] });

  it("ex æquo à cheval sur la limite : décision manuelle requise, équipes concernées", () => {
    const ranking = rankRoundRobin([tiedGroup("A"), group(["1B", "2B", "3B", "4B"])]);
    const out = computeQualification(ranking, input({ kind: "top_per_group", perGroup: 2 }));
    expect(out.status).toBe("manual_decision_required");
    expect(out.placement).toBeNull();
    expect(out.ties).toEqual([
      expect.objectContaining({ teams: ["2A", "3A"], places: 1, group: "A" }),
    ]);
    expect(out.ties[0]!.message).toContain("un administrateur doit trancher");
    // Les qualifiés certains restent listés, sans tête de série.
    expect(out.qualifiers.map((q) => q.teamId).sort()).toEqual(["1A", "1B", "2B"]);
  });

  it("égalité sans effet sur la qualification : aucun blocage", () => {
    const ranking = rankRoundRobin([tiedGroup("A"), group(["1B", "2B", "3B", "4B"])]);
    const out = computeQualification(ranking, input({ kind: "top_per_group", perGroup: 3 }));
    expect(out.status).toBe("ready");
    expect(out.ties).toEqual([]);
  });

  it("départage par les règles écrites (confrontation directe) : aucun blocage", () => {
    // 1A et 2A : 6 points et +2 chacun ; 1A a battu 2A, la confrontation directe tranche.
    const standings = computeStandings(
      [p("1A", 1), p("2A", 2), p("3A", 3), p("4A", 4)],
      [
        { participants: ["1A", "2A"], scores: [2, 0] },
        { participants: ["1A", "3A"], scores: [0, 2] },
        { participants: ["1A", "4A"], scores: [2, 0] },
        { participants: ["2A", "3A"], scores: [2, 0] },
        { participants: ["2A", "4A"], scores: [2, 0] },
        { participants: ["3A", "4A"], scores: [0, 2] },
      ],
    );
    expect(standings.rows.slice(0, 2).map((r) => [r.participant.id, r.points, r.exAequo])).toEqual([
      ["1A", 6, false],
      ["2A", 6, false],
    ]);
    const ranking = rankRoundRobin([standings, group(["1B", "2B", "3B", "4B"])]);
    const out = computeQualification(ranking, input({ kind: "top_per_group", perGroup: 1 }));
    expect(out.status).toBe("ready");
    expect(out.qualifiers.map((q) => q.teamId)).toEqual(["1A", "1B"]);
  });

  it("décision de l'administrateur sur exactement les équipes à égalité : appliquée", () => {
    const ranking = rankRoundRobin([tiedGroup("A"), group(["1B", "2B", "3B", "4B"])]);
    const out = computeQualification(
      ranking,
      input({ kind: "top_per_group", perGroup: 2 }, { kind: "cross_groups" }, [
        { teams: ["3A", "2A"] },
      ]),
    );
    expect(out.status).toBe("ready");
    expect(out.qualifiers.find((q) => q.teamId === "3A")!.origin.label).toBe("2e du groupe A");
    expect(out.qualifiers.map((q) => q.teamId)).not.toContain("2A");
  });

  it("décision sur un autre ensemble d'équipes : ignorée, le blocage reste", () => {
    const ranking = rankRoundRobin([tiedGroup("A"), group(["1B", "2B", "3B", "4B"])]);
    const out = computeQualification(
      ranking,
      input({ kind: "top_per_group", perGroup: 2 }, { kind: "cross_groups" }, [
        { teams: ["3A", "4A"] },
      ]),
    );
    expect(out.status).toBe("manual_decision_required");
  });

  it("égalité parfaite entre 3es de poules différentes : décision manuelle (comparaison entre poules)", () => {
    const ranking = rankRoundRobin(groupsOf("ABC", 4).map((ids) => group(ids)));
    const out = computeQualification(
      ranking,
      input({ kind: "top_per_group", perGroup: 2, bestOfRank: { rank: 3, count: 2 } }),
    );
    expect(out.status).toBe("manual_decision_required");
    expect(out.ties).toEqual([
      expect.objectContaining({ teams: ["3A", "3B", "3C"], places: 2, group: null }),
    ]);
  });
});

describe("croisement explicite", () => {
  const ranking = rankRoundRobin(groupsOf("AB", 4).map((ids) => group(ids)));
  const rule: QualificationRule = { kind: "top_per_group", perGroup: 2 };

  it("paires valides : reproduites telles quelles dans l'arbre", () => {
    const out = computeQualification(
      ranking,
      input(rule, {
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
      }),
    );
    expect(firstRound(out.placement!.positions)).toEqual(["1A–2A", "1B–2B"]);
    expect(out.warnings.map((w) => w.code)).toContain("same_group_first_round");
  });

  it.each([
    [
      "référence inexistante",
      [
        [
          { group: "Z", rank: 1 },
          { group: "A", rank: 2 },
        ],
        [
          { group: "B", rank: 1 },
          { group: "B", rank: 2 },
        ],
      ],
      ["unknown_group", "missing_qualifier"],
    ],
    [
      "équipe en double",
      [
        [
          { group: "A", rank: 1 },
          { group: "A", rank: 1 },
        ],
        [
          { group: "B", rank: 1 },
          { group: "B", rank: 2 },
        ],
      ],
      ["duplicate_team", "missing_qualifier"],
    ],
    [
      "référence non qualifiée",
      [
        [
          { group: "A", rank: 3 },
          { group: "A", rank: 2 },
        ],
        [
          { group: "B", rank: 1 },
          { group: "B", rank: 2 },
        ],
      ],
      ["not_qualified_ref", "missing_qualifier"],
    ],
    [
      "mauvais nombre de paires",
      [
        [
          { group: "A", rank: 1 },
          { group: "B", rank: 2 },
        ],
      ],
      ["pair_count"],
    ],
  ])("%s : erreurs précises", (_, pairs, codes) => {
    const placement = { kind: "explicit_pairs", pairs } as PlacementRule;
    const issues = validateQualification(input(rule, placement), {
      groups: [
        { id: "A", size: 4 },
        { id: "B", size: 4 },
      ],
    });
    expect(issues.map((i) => i.code)).toEqual(codes);
    expect(() => computeQualification(ranking, input(rule, placement))).toThrow(QualificationError);
  });

  it("exempt mal placé : refusé avec les matchs attendus", () => {
    const three = rankRoundRobin(groupsOf("ABC", 4).map((ids) => group(ids)));
    const issues = validateQualification(
      input(
        { kind: "top_per_group", perGroup: 2 },
        {
          kind: "explicit_pairs",
          pairs: [
            [
              { group: "A", rank: 1 },
              { group: "B", rank: 2 },
            ],
            [{ group: "C", rank: 1 }, "bye"],
            [{ group: "B", rank: 1 }, "bye"],
            [
              { group: "C", rank: 2 },
              { group: "A", rank: 2 },
            ],
          ],
        },
      ),
      { groups: three.groups.map((g) => ({ id: g.id, size: g.rows.length })) },
    );
    expect(issues.map((i) => i.code)).toEqual(["bye_misplaced", "bye_misplaced"]);
    expect(issues[0]!.message).toContain("Le match 1 doit avoir un exempt");
    expect(issues[1]!.message).toContain("les exempts vont aux matchs 1, 3");
  });
});

describe("validation des règles", () => {
  const shape = {
    groups: [
      { id: "A", size: 4 },
      { id: "B", size: 3 },
    ],
  };
  it.each([
    [{ kind: "top_per_group", perGroup: 4 }, "rank_out_of_range", "La poule B n'a que 3 équipe(s)"],
    [{ kind: "top_overall", count: 9 }, "invalid_count", "compte 7 équipe(s)"],
    [{ kind: "top_overall", count: 1 }, "invalid_count", "au moins 2 qualifiés"],
    [
      {
        kind: "explicit",
        refs: [
          { group: "A", rank: 1 },
          { group: "A", rank: 1 },
        ],
      },
      "duplicate_ref",
      "figure deux fois",
    ],
    [
      { kind: "top_per_group", perGroup: 2, bestOfRank: { rank: 2, count: 1 } },
      "best_of_rank_conflict",
      "déjà qualifiés",
    ],
    [
      { kind: "top_per_group", perGroup: 2, bestOfRank: { rank: 4, count: 2 } },
      "rank_out_of_range",
      "Seules 1 poule(s)",
    ],
  ] as [QualificationRule, string, string][])("%j → %s", (rule, code, message) => {
    const issues = validateQualification(input(rule, { kind: "seeded" }), shape);
    expect(issues[0]).toMatchObject({ code });
    expect(issues[0]!.message).toContain(message);
  });
});

describe("validation des règles : références et croisements explicites", () => {
  const shape = {
    groups: [
      { id: "A", size: 4 },
      { id: "B", size: 4 },
    ],
  };
  const codes = (rule: QualificationRule, placement: PlacementRule = { kind: "seeded" }) =>
    validateQualification(input(rule, placement), shape).map((i) => i.code);
  const A1 = { group: "A", rank: 1 };
  const B1 = { group: "B", rank: 1 };
  const A2 = { group: "A", rank: 2 };
  const B2 = { group: "B", rank: 2 };
  const pairs = (...list: [PlacementRef, PlacementRef][]): PlacementRule => ({
    kind: "explicit_pairs",
    pairs: list,
  });

  it("références explicites : poule inconnue, rang hors poule, meilleurs d'un rang", () => {
    expect(codes({ kind: "explicit", refs: [{ group: "Z", rank: 1 }, A1] })).toEqual([
      "unknown_group",
    ]);
    expect(codes({ kind: "explicit", refs: [{ group: "A", rank: 9 }, A1] })).toEqual([
      "rank_out_of_range",
    ]);
    expect(codes({ kind: "explicit", refs: [A1, B1], bestOfRank: { rank: 1, count: 1 } })).toEqual([
      "best_of_rank_conflict",
    ]);
    expect(codes({ kind: "explicit", refs: [A1, B1], bestOfRank: { rank: 2, count: 2 } })).toEqual(
      [],
    );
  });

  it("paires : poule inconnue, non qualifié, doublon, double exempt, qualifié manquant", () => {
    const top2 = { kind: "top_per_group", perGroup: 2 } as const;
    expect(codes(top2, pairs([A1, { group: "Z", rank: 1 }], [B1, A2]))).toEqual([
      "unknown_group",
      "missing_qualifier",
    ]);
    expect(codes(top2, pairs([A1, { group: "A", rank: 3 }], [B1, A2]))).toEqual([
      "not_qualified_ref",
      "missing_qualifier",
    ]);
    expect(codes(top2, pairs([A1, A1], [B1, A2]))).toEqual(["duplicate_team", "missing_qualifier"]);
    expect(codes(top2, pairs(["bye", "bye"], [B1, A2]))[0]).toBe("bye_count");
    const explicit: QualificationRule = { kind: "explicit", refs: [A1, B1] };
    expect(codes(explicit, pairs([A1, A2]))).toEqual(["not_qualified_ref", "missing_qualifier"]);
    expect(codes(explicit, pairs([A1, B1]))).toEqual([]);
  });

  it("paires : classement unique (top_overall) et meilleurs d'un rang", () => {
    const single = { groups: [{ id: "S", size: 6 }] };
    const S = (rank: number) => ({ group: "S", rank });
    const overall = validateQualification(
      input({ kind: "top_overall", count: 4 }, pairs([S(1), S(4)], [S(2), S(5)])),
      single,
    ).map((i) => i.code);
    expect(overall).toEqual(["not_qualified_ref", "missing_qualifier"]);

    const withBest = {
      kind: "top_per_group",
      perGroup: 1,
      bestOfRank: { rank: 2, count: 2 },
    } as const;
    expect(
      codes(withBest, pairs([A1, { bestOfRank: 2, index: 2 }], [B1, { bestOfRank: 2, index: 1 }])),
    ).toEqual([]);
    expect(
      codes(withBest, pairs([A1, { bestOfRank: 2, index: 3 }], [B1, { bestOfRank: 3, index: 1 }])),
    ).toEqual(["not_qualified_ref", "not_qualified_ref", "missing_qualifier"]);
    expect(
      codes(
        { kind: "top_per_group", perGroup: 2 },
        pairs([A1, { bestOfRank: 2, index: 1 }], [B1, B2]),
      ),
    ).toEqual(["not_qualified_ref", "missing_qualifier"]);
  });
});

describe("calcul : classement global, exempts et meilleurs d'un rang", () => {
  it("top_overall sur poules inégales : avertissement et coupe au classement croisé", () => {
    const ranking = rankRoundRobin([group(["1A", "2A", "3A", "4A"]), group(["1B", "2B", "3B"])]);
    const out = computeQualification(
      ranking,
      input({ kind: "top_overall", count: 4 }, { kind: "seeded" }),
    );
    expect(out.warnings.map((w) => w.code)).toContain("groups_unequal_size");
    expect(out.qualifiers).toHaveLength(4);
    expect(out.qualifiers.map((q) => q.teamId)).toEqual(expect.arrayContaining(["1A", "1B"]));
  });

  it("croisement explicite : exempt écrit à gauche, meilleur 2e placé", () => {
    const ranking = rankRoundRobin(groupsOf("ABC", 3).map((ids) => group(ids)));
    const rule = { kind: "top_per_group", perGroup: 1 } as const;
    const out = computeQualification(
      ranking,
      input(rule, {
        kind: "explicit_pairs",
        pairs: [
          ["bye", { group: "A", rank: 1 }],
          [
            { group: "B", rank: 1 },
            { group: "C", rank: 1 },
          ],
        ],
      }),
    );
    expect(firstRound(out.placement!.positions)).toEqual(["1A–exempt", "1B–1C"]);

    // 2A perd 2-1 seulement contre 1A : meilleur 2e sans égalité
    const uneven = rankRoundRobin([
      group(["1A", "2A", "3A"], [2, 0], { "1A-2A": [2, 1] }),
      group(["1B", "2B", "3B"]),
      group(["1C", "2C", "3C"]),
    ]);
    const best = computeQualification(
      uneven,
      input(
        { kind: "top_per_group", perGroup: 1, bestOfRank: { rank: 2, count: 1 } },
        {
          kind: "explicit_pairs",
          pairs: [
            [
              { group: "A", rank: 1 },
              { bestOfRank: 2, index: 1 },
            ],
            [
              { group: "B", rank: 1 },
              { group: "C", rank: 1 },
            ],
          ],
        },
      ),
    );
    expect(best.qualifiers.map((q) => q.teamId)).toContain("2A");
    expect(firstRound(best.placement!.positions)).toContain("1A–2A");
  });
});

describe("seeding manuel", () => {
  const context = {
    expected: ["a", "b", "c", "d"],
    tournamentTeams: new Set(["a", "b", "c", "d", "e"]),
    otherTournamentTeams: new Set(["x"]),
  };

  it("valide : aucune erreur, placement standard de l'ordre donné", () => {
    expect(validateManualSeeding(["d", "c", "b", "a"], context)).toEqual([]);
    expect(placementFromOrder(["d", "c", "b", "a"]).positions).toEqual(["d", "a", "c", "b"]);
  });

  it.each([
    ["doublon", ["a", "a", "b", "c", "d"], [["duplicate", "a", 1]]],
    ["équipe absente", ["a", "b", "c"], [["missing", "d", null]]],
    ["équipe en trop (non qualifiée)", ["a", "b", "c", "d", "e"], [["not_qualified", "e", 4]]],
    ["équipe d'un autre tournoi", ["a", "b", "c", "d", "x"], [["foreign_tournament", "x", 4]]],
    ["équipe inconnue", ["a", "b", "c", "d", "zz"], [["unknown", "zz", 4]]],
  ])("%s : erreur précise", (_, order, expected) => {
    const issues = validateManualSeeding(order, context);
    expect(issues.map((i) => [i.code, i.teamId, i.index])).toEqual(expected);
    for (const issue of issues) expect(issue.message).toMatch(/«|manque/);
  });
});

describe("déterminisme et pureté", () => {
  it("même entrée, même sortie ; entrées jamais modifiées", () => {
    const build = (): SourceRanking =>
      deepFreeze(rankRoundRobin(groupsOf("ABCD", 4).map((ids) => group(ids))));
    const settings = deepFreeze(input({ kind: "top_per_group", perGroup: 2 }));
    const ranking = build();
    const first = computeQualification(ranking, settings);
    const second = computeQualification(build(), settings);
    expect(second).toEqual(first);
    expect(ranking).toEqual(build());
  });

  it("l'ordre des lignes en entrée ne change rien", () => {
    const ranking = rankRoundRobin(groupsOf("AB", 4).map((ids) => group(ids)));
    const shuffled: SourceRanking = {
      ...ranking,
      groups: ranking.groups.map((g) => ({ ...g, rows: [...g.rows].reverse() })),
    };
    const rule = input({ kind: "top_per_group", perGroup: 2 });
    expect(computeQualification(shuffled, rule)).toEqual(computeQualification(ranking, rule));
  });
});
