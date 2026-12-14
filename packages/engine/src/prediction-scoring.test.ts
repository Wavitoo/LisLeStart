import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  buildBracket,
  buildDoubleBracket,
  DEFAULT_PREDICTION_SCORING,
  MAX_PREDICTION_ROUND_INDEX,
  maxPredictionPoints,
  maxStagePredictionPoints,
  parsePredictedScore,
  parsePredictionScoring,
  predictionRoundIndex,
  predictionRoundPoints,
  PredictionScoringError,
  scorePrediction,
  type DoubleEliminationMatch,
  type PredictionMatchResult,
  type PredictionScoringContext,
  type PredictionScoringSettings,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

const DEFAULTS = parsePredictionScoring(undefined);
const NONE: PredictionScoringSettings = { ...DEFAULTS, progression: { type: "none" } };
const DOUBLING: PredictionScoringSettings = {
  ...DEFAULTS,
  progression: { type: "multiplier", factor: 2 },
};

const resolved = (winnerId: string, gamesWon: [number, number]): PredictionMatchResult => ({
  status: "resolved",
  winnerId,
  gamesWon,
});

/** Match A (emplacement 0) contre B (emplacement 1). */
const context = (
  result: PredictionMatchResult,
  bestOf = 3,
  roundIndex = 1,
): PredictionScoringContext => ({ bestOf, roundIndex, participants: ["A", "B"], result });

/** Code et champ d'une erreur levée par `fn`. */
function errorOf(fn: () => unknown): { code: string; field: string; message: string } {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PredictionScoringError);
    const e = error as PredictionScoringError;
    return { code: e.code, field: e.field, message: e.message };
  }
  throw new Error("aucune erreur levée");
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe("parsePredictionScoring", () => {
  it("applique le barème par défaut quand rien n'est configuré", () => {
    const expected = {
      winnerPoints: 10,
      exactScoreBonus: 5,
      progression: { type: "linear", step: 5 },
    };
    expect(parsePredictionScoring(undefined)).toEqual(expected);
    expect(parsePredictionScoring(null)).toEqual(expected);
    expect(parsePredictionScoring({})).toEqual(expected);
    expect(DEFAULT_PREDICTION_SCORING).toEqual(expected);
  });

  it("complète les champs absents avec les valeurs par défaut", () => {
    expect(parsePredictionScoring({ winnerPoints: 3 })).toEqual({
      winnerPoints: 3,
      exactScoreBonus: 5,
      progression: { type: "linear", step: 5 },
    });
    expect(parsePredictionScoring({ progression: { type: "none" } })).toEqual({
      winnerPoints: 10,
      exactScoreBonus: 5,
      progression: { type: "none" },
    });
  });

  it("accepte un barème complet et zéro point", () => {
    const raw = {
      winnerPoints: 0,
      exactScoreBonus: 0,
      progression: { type: "multiplier", factor: 3 },
    };
    expect(parsePredictionScoring(raw)).toEqual(raw);
  });

  it("renvoie une copie : modifier le résultat ne touche ni l'entrée ni les défauts", () => {
    const parsed = parsePredictionScoring(undefined);
    (parsed.progression as { step: number }).step = 99;
    expect(DEFAULT_PREDICTION_SCORING.progression).toEqual({ type: "linear", step: 5 });
  });

  it.each([
    ["un tableau", [], "invalid_type", "predictionScoring"],
    ["un nombre", 10, "invalid_type", "predictionScoring"],
    ["un champ inconnu", { winnerPoint: 10 }, "unknown_field", "predictionScoring.winnerPoint"],
    ["un texte", { winnerPoints: "10" }, "not_a_number", "predictionScoring.winnerPoints"],
    ["NaN", { winnerPoints: Number.NaN }, "not_a_number", "predictionScoring.winnerPoints"],
    ["un décimal", { winnerPoints: 2.5 }, "not_an_integer", "predictionScoring.winnerPoints"],
    ["l'infini", { winnerPoints: Infinity }, "not_an_integer", "predictionScoring.winnerPoints"],
    ["un négatif", { winnerPoints: -1 }, "negative", "predictionScoring.winnerPoints"],
    ["un bonus négatif", { exactScoreBonus: -5 }, "negative", "predictionScoring.exactScoreBonus"],
    [
      "un bonus décimal",
      { exactScoreBonus: 0.5 },
      "not_an_integer",
      "predictionScoring.exactScoreBonus",
    ],
    [
      "une progression texte",
      { progression: "linear" },
      "invalid_type",
      "predictionScoring.progression",
    ],
    [
      "un type inconnu",
      { progression: { type: "exp" } },
      "unknown_progression",
      "predictionScoring.progression.type",
    ],
    [
      "un type absent",
      { progression: { step: 5 } },
      "unknown_progression",
      "predictionScoring.progression.type",
    ],
    [
      "un pas absent",
      { progression: { type: "linear" } },
      "missing_field",
      "predictionScoring.progression.step",
    ],
    [
      "un pas négatif",
      { progression: { type: "linear", step: -1 } },
      "negative",
      "predictionScoring.progression.step",
    ],
    [
      "un pas décimal",
      { progression: { type: "linear", step: 1.5 } },
      "not_an_integer",
      "predictionScoring.progression.step",
    ],
    [
      "un facteur absent",
      { progression: { type: "multiplier" } },
      "missing_field",
      "predictionScoring.progression.factor",
    ],
    [
      "un facteur nul",
      { progression: { type: "multiplier", factor: 0 } },
      "invalid_factor",
      "predictionScoring.progression.factor",
    ],
    [
      "un facteur décimal",
      { progression: { type: "multiplier", factor: 1.5 } },
      "not_an_integer",
      "predictionScoring.progression.factor",
    ],
    [
      "un champ d'un autre type",
      { progression: { type: "none", step: 5 } },
      "unknown_field",
      "predictionScoring.progression.step",
    ],
    [
      "un facteur en linéaire",
      { progression: { type: "linear", step: 5, factor: 2 } },
      "unknown_field",
      "predictionScoring.progression.factor",
    ],
  ])("refuse %s", (_, raw, code, field) => {
    const error = errorOf(() => parsePredictionScoring(raw));
    expect(error).toMatchObject({ code, field });
    expect(error.message.startsWith(field)).toBe(true);
  });

  it("écrit des messages en français qui nomment le problème", () => {
    expect(errorOf(() => parsePredictionScoring({ winnerPoints: -1 })).message).toBe(
      "predictionScoring.winnerPoints : doit être positif ou nul.",
    );
    expect(errorOf(() => parsePredictionScoring({ bonus: 1 })).message).toBe(
      "predictionScoring.bonus : champ inconnu (champs permis : winnerPoints, exactScoreBonus, progression).",
    );
    expect(
      errorOf(() => parsePredictionScoring({ progression: { type: "exp" } })).message,
    ).toContain("types permis : none, linear, multiplier");
  });

  describe("dépassement d'entier", () => {
    it("refuse un multiplicateur qui dépasse MAX_SAFE_INTEGER au dernier tour possible", () => {
      const error = errorOf(() =>
        parsePredictionScoring({ progression: { type: "multiplier", factor: 1000 } }),
      );
      expect(error.code).toBe("overflow");
      expect(error.message).toContain(`tour ${MAX_PREDICTION_ROUND_INDEX}`);
    });

    it("accepte la plus grande valeur qui tient, refuse la suivante", () => {
      // 2^10 × winnerPoints + bonus ≤ MAX_SAFE_INTEGER
      const max = Math.floor(Number.MAX_SAFE_INTEGER / 1024);
      const factor2 = { type: "multiplier", factor: 2 };
      expect(() =>
        parsePredictionScoring({ winnerPoints: max, exactScoreBonus: 0, progression: factor2 }),
      ).not.toThrow();
      expect(
        errorOf(() =>
          parsePredictionScoring({
            winnerPoints: max + 1,
            exactScoreBonus: 0,
            progression: factor2,
          }),
        ).code,
      ).toBe("overflow");
    });

    it("contrôle aussi la progression linéaire et le bonus", () => {
      const big = Number.MAX_SAFE_INTEGER - 50;
      expect(() =>
        parsePredictionScoring({
          winnerPoints: big,
          exactScoreBonus: 0,
          progression: { type: "linear", step: 5 },
        }),
      ).not.toThrow();
      expect(
        errorOf(() =>
          parsePredictionScoring({
            winnerPoints: big,
            exactScoreBonus: 1,
            progression: { type: "linear", step: 5 },
          }),
        ).code,
      ).toBe("overflow");
    });

    it("refuse une valeur au-delà de MAX_SAFE_INTEGER", () => {
      expect(errorOf(() => parsePredictionScoring({ winnerPoints: 2 ** 60 })).code).toBe(
        "overflow",
      );
    });
  });
});

describe("predictionRoundPoints", () => {
  // Un arbre de 64 participants a 6 tours.
  it.each([
    ["none", NONE, [10, 10, 10, 10, 10, 10]],
    ["linear, pas 5 (défaut)", DEFAULTS, [10, 15, 20, 25, 30, 35]],
    [
      "linear, 3 + 2 par tour",
      { ...DEFAULTS, winnerPoints: 3, progression: { type: "linear", step: 2 } },
      [3, 5, 7, 9, 11, 13],
    ],
    ["multiplier, facteur 2", DOUBLING, [10, 20, 40, 80, 160, 320]],
    [
      "multiplier, facteur 3 depuis 1",
      { ...DEFAULTS, winnerPoints: 1, progression: { type: "multiplier", factor: 3 } },
      [1, 3, 9, 27, 81, 243],
    ],
    [
      "multiplier, facteur 1",
      { ...DEFAULTS, progression: { type: "multiplier", factor: 1 } },
      [10, 10, 10, 10, 10, 10],
    ],
  ] as const)("%s : tours 1 à 6", (_, settings, expected) => {
    expect([1, 2, 3, 4, 5, 6].map((r) => predictionRoundPoints(settings, r))).toEqual(expected);
  });

  it.each([0, -1, 1.5, Number.NaN])("refuse le tour %s", (round) => {
    expect(errorOf(() => predictionRoundPoints(DEFAULTS, round)).code).toBe("invalid_context");
  });

  it("signale un dépassement au-delà des tours prévus", () => {
    expect(errorOf(() => predictionRoundPoints(DOUBLING, 60)).code).toBe("overflow");
  });

  it.each([
    ["none", NONE],
    ["linear", DEFAULTS],
    ["linear, pas 0", { ...DEFAULTS, progression: { type: "linear", step: 0 } }],
    ["multiplier", DOUBLING],
    ["multiplier depuis 0", { ...DOUBLING, winnerPoints: 0 }],
  ] as const)("ne décroît jamais avec le tour (%s)", (_, settings) => {
    for (let r = 1; r < MAX_PREDICTION_ROUND_INDEX; r++) {
      expect(predictionRoundPoints(settings, r + 1)).toBeGreaterThanOrEqual(
        predictionRoundPoints(settings, r),
      );
    }
  });
});

describe("predictionRoundIndex", () => {
  it("élimination simple : le numéro du tour", () => {
    const bracket = buildBracket(players(64));
    for (const m of bracket.matches) {
      expect(
        predictionRoundIndex({
          format: "single_elimination",
          round: m.round,
          winnersRoundCount: bracket.roundCount,
        }),
      ).toBe(m.round);
    }
  });

  it.each([
    // [participants, tour effectif par valeur de round : 1, 2, 3…]
    [4, [1, 2, 2, 2, 3, 3]],
    [8, [1, 2, 3, 2, 2, 3, 3, 4, 4]],
    [16, [1, 2, 3, 4, 2, 2, 3, 3, 4, 4, 5, 5]],
  ])(
    "élimination double à %i participants (gagnants, perdants, grande finale, reset)",
    (n, expected) => {
      const bracket = buildDoubleBracket(players(n));
      const rounds = [...new Set(bracket.matches.map((m) => m.round))];
      expect(rounds).toHaveLength(expected.length);
      expect(
        rounds.map((round) =>
          predictionRoundIndex({
            format: "double_elimination",
            round,
            winnersRoundCount: bracket.winnersRoundCount,
          }),
        ),
      ).toEqual(expected);
    },
  );

  describe.each([2, 3, 4, 5, 8, 9, 16, 17, 64])(
    "cohérence avec l'arbre de #34 (%i participants)",
    (n) => {
      const bracket = buildDoubleBracket(players(n));
      const k = bracket.winnersRoundCount;
      const index = (m: { round: number }) =>
        predictionRoundIndex({
          format: "double_elimination",
          round: m.round,
          winnersRoundCount: k,
        });
      const byKey = new Map(bracket.matches.map((m) => [`${m.round}:${m.number}`, m]));

      it("suit la règle par bracket (bracket, bracketRound)", () => {
        const expected = (m: DoubleEliminationMatch) =>
          m.bracket === "winners"
            ? m.bracketRound
            : m.bracket === "losers"
              ? Math.ceil(m.bracketRound / 2) + 1
              : k + 1;
        for (const m of bracket.matches) expect(index(m)).toBe(expected(m));
      });

      it("ne fait jamais perdre de points en avançant (vainqueur qui monte, perdant qui descend)", () => {
        for (const m of bracket.matches) {
          for (const next of [m.winnerNext, m.loserNext]) {
            if (!next) continue;
            const target = byKey.get(`${next.round}:${next.number}`);
            expect(target).toBeDefined();
            expect(index(target!)).toBeGreaterThanOrEqual(index(m));
          }
        }
      });

      it("donne la même valeur à la grande finale et au reset", () => {
        expect(index(bracket.grandFinal)).toBe(k + 1);
        expect(index(bracket.reset!)).toBe(k + 1);
      });
    },
  );

  it.each(["round_robin", "swiss", "free_for_all"] as const)(
    "%s : toujours 1 (pas d'arbre)",
    (format) => {
      expect(predictionRoundIndex({ format, round: 7 })).toBe(1);
    },
  );

  it("refuse un tour hors de l'arbre ou des données manquantes", () => {
    expect(
      errorOf(() =>
        predictionRoundIndex({ format: "single_elimination", round: 4, winnersRoundCount: 3 }),
      ).field,
    ).toBe("round");
    expect(
      errorOf(() =>
        predictionRoundIndex({ format: "double_elimination", round: 10, winnersRoundCount: 3 }),
      ).field,
    ).toBe("round");
    expect(
      errorOf(() => predictionRoundIndex({ format: "double_elimination", round: 1 })).field,
    ).toBe("winnersRoundCount");
    expect(errorOf(() => predictionRoundIndex({ format: "swiss", round: 0 })).field).toBe("round");
  });
});

describe("parsePredictedScore", () => {
  it.each([
    [1, "1-0", [1, 0]],
    [1, "0-1", [0, 1]],
    [3, "2-0", [2, 0]],
    [3, "2-1", [2, 1]],
    [3, "1-2", [1, 2]],
    [3, "0-2", [0, 2]],
    [5, "3-0", [3, 0]],
    [5, "3-1", [3, 1]],
    [5, "3-2", [3, 2]],
    [5, "2-3", [2, 3]],
  ])("BO%i : « %s » est valide (ordre des emplacements)", (bestOf, score, gamesWon) => {
    expect(parsePredictedScore(score, bestOf)).toEqual({ ok: true, gamesWon });
  });

  it.each([
    [1, "2-0"],
    [1, "1-1"],
    [3, "3-0"],
    [3, "1-1"],
    [3, "2-2"],
    [3, "1-0"],
    [5, "2-0"],
    [5, "2-2"],
    [5, "3-3"],
    [5, "4-1"],
  ])("BO%i : « %s » est impossible", (bestOf, score) => {
    const parsed = parsePredictedScore(score, bestOf);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(`impossible en BO${bestOf}`);
  });

  it.each(["", "deux à un", "2 - 1", "2-1-0", "-2-1", "2--1", "2:1", " 2-1", "2.0-1"])(
    "« %s » est mal formé",
    (score) => {
      const parsed = parsePredictedScore(score, 3);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain("mal formé");
    },
  );
});

describe("scorePrediction", () => {
  const bo3 = context(resolved("A", [2, 1]));

  it("bon vainqueur sans score : points du tour", () => {
    expect(scorePrediction({ winnerId: "A", score: null }, bo3, DEFAULTS)).toEqual({
      status: "scored",
      points: 10,
      breakdown: { roundIndex: 1, roundPoints: 10, winnerPoints: 10, exactScoreBonus: 0 },
    });
  });

  it("bon vainqueur et score exact : points du tour + bonus", () => {
    expect(scorePrediction({ winnerId: "A", score: "2-1" }, bo3, DEFAULTS)).toMatchObject({
      points: 15,
      breakdown: { winnerPoints: 10, exactScoreBonus: 5 },
    });
  });

  it("score exact en emplacement 1 (« 1-2 » : B gagne 2 manches à 1)", () => {
    const result = context(resolved("B", [1, 2]));
    expect(scorePrediction({ winnerId: "B", score: "1-2" }, result, DEFAULTS).points).toBe(15);
    // « 2-1 » vu du vainqueur ne correspond pas à l'ordre des emplacements.
    expect(scorePrediction({ winnerId: "B", score: "2-1" }, result, DEFAULTS).points).toBe(10);
  });

  it("bon vainqueur, mauvais score : pas de bonus", () => {
    expect(scorePrediction({ winnerId: "A", score: "2-0" }, bo3, DEFAULTS).points).toBe(10);
  });

  it("mauvais vainqueur : 0, même avec le score réel annoncé", () => {
    expect(scorePrediction({ winnerId: "B", score: "2-1" }, bo3, DEFAULTS)).toEqual({
      status: "scored",
      points: 0,
      breakdown: { roundIndex: 1, roundPoints: 10, winnerPoints: 0, exactScoreBonus: 0 },
    });
  });

  it("pronostic sur un participant qui ne joue plus ce match (après recalcul) : 0", () => {
    expect(scorePrediction({ winnerId: "Z", score: null }, bo3, DEFAULTS).points).toBe(0);
  });

  it.each(["3-0", "1-1", "texte", "", "-2-1"])(
    "score incohérent « %s » : pas de bonus, mais les points du vainqueur restent",
    (score) => {
      expect(scorePrediction({ winnerId: "A", score }, bo3, DEFAULTS).points).toBe(10);
    },
  );

  it("score qui contredit le vainqueur pronostiqué : pas de bonus", () => {
    // A pronostiqué vainqueur, mais « 1-2 » donne la victoire à B.
    const result = context(resolved("A", [2, 1]));
    expect(scorePrediction({ winnerId: "A", score: "1-2" }, result, DEFAULTS).points).toBe(10);
  });

  it("BO1 : jamais de bonus, même avec « 1-0 » exact", () => {
    const bo1 = context(resolved("A", [1, 0]), 1);
    expect(scorePrediction({ winnerId: "A", score: "1-0" }, bo1, DEFAULTS)).toMatchObject({
      points: 10,
      breakdown: { exactScoreBonus: 0 },
    });
  });

  it("BO5 : bonus sur le score exact 3-2", () => {
    const bo5 = context(resolved("B", [2, 3]), 5);
    expect(scorePrediction({ winnerId: "B", score: "2-3" }, bo5, DEFAULTS).points).toBe(15);
    expect(scorePrediction({ winnerId: "B", score: "1-3" }, bo5, DEFAULTS).points).toBe(10);
  });

  it("barème personnalisé et tour avancé : total = points du tour + bonus", () => {
    const settings: PredictionScoringSettings = {
      winnerPoints: 4,
      exactScoreBonus: 3,
      progression: { type: "multiplier", factor: 2 },
    };
    const final = context(resolved("A", [3, 1]), 5, 4);
    expect(scorePrediction({ winnerId: "A", score: "3-1" }, final, settings)).toEqual({
      status: "scored",
      points: 35,
      breakdown: { roundIndex: 4, roundPoints: 32, winnerPoints: 32, exactScoreBonus: 3 },
    });
  });

  it.each([
    ["non résolu", { status: "pending" }, "pending"],
    ["annulé", { status: "cancelled" }, "cancelled"],
    ["forfait", { status: "forfeit" }, "cancelled"],
  ] as const)("match %s : points null (jamais 0)", (_, result, status) => {
    expect(scorePrediction({ winnerId: "A", score: "2-1" }, context(result), DEFAULTS)).toEqual({
      status,
      points: null,
      breakdown: null,
    });
  });

  it.each([
    ["un BO pair", { ...bo3, bestOf: 2 }, "bestOf"],
    ["un BO nul", { ...bo3, bestOf: 0 }, "bestOf"],
    ["un tour 0", { ...bo3, roundIndex: 0 }, "roundIndex"],
    [
      "deux fois le même participant",
      { ...bo3, participants: ["A", "A"] as const },
      "participants",
    ],
    ["un vainqueur hors du match", context(resolved("Z", [2, 1])), "result.winnerId"],
    ["des manches négatives", context(resolved("A", [2, -1])), "result.gamesWon"],
  ])("refuse un contexte avec %s", (_, ctx, field) => {
    expect(
      errorOf(() => scorePrediction({ winnerId: "A", score: null }, ctx, DEFAULTS)),
    ).toMatchObject({
      code: "invalid_context",
      field,
    });
  });

  it("mêmes entrées, même sortie ; entrées jamais modifiées", () => {
    const prediction = deepFreeze({ winnerId: "A", score: "2-1" });
    const ctx = deepFreeze(context(resolved("A", [2, 1]), 3, 3));
    const settings = deepFreeze(structuredClone(DOUBLING));
    const snapshot = structuredClone({ prediction, ctx, settings });
    const first = scorePrediction(prediction, ctx, settings);
    expect(scorePrediction(prediction, ctx, settings)).toEqual(first);
    expect({ prediction, ctx, settings }).toEqual(snapshot);
  });

  it("parsePredictionScoring ne modifie pas son entrée", () => {
    const raw = deepFreeze({ winnerPoints: 2, progression: { type: "linear", step: 1 } });
    const snapshot = structuredClone(raw);
    parsePredictionScoring(raw);
    expect(raw).toEqual(snapshot);
  });
});

describe("maxPredictionPoints", () => {
  it("points du tour + bonus, sans bonus en BO1", () => {
    expect(maxPredictionPoints(DEFAULTS, 3, 3)).toBe(25);
    expect(maxPredictionPoints(DEFAULTS, 3, 1)).toBe(20);
  });

  it("égale le meilleur score réellement obtenable", () => {
    const ctx = context(resolved("A", [2, 0]), 3, 5);
    expect(scorePrediction({ winnerId: "A", score: "2-0" }, ctx, DOUBLING).points).toBe(
      maxPredictionPoints(DOUBLING, 5, 3),
    );
  });

  it("arbre de 8 participants (élimination simple, BO3, barème par défaut)", () => {
    // 4 matchs à 15, 2 à 20, la finale à 25 : 60 + 40 + 25.
    const bracket = buildBracket(players(8));
    const matches = bracket.matches.map((m) => ({ roundIndex: m.round, bestOf: 3 }));
    expect(maxStagePredictionPoints(DEFAULTS, matches)).toBe(125);
  });

  it("étape vide : 0 ; dépassement : erreur", () => {
    expect(maxStagePredictionPoints(DEFAULTS, [])).toBe(0);
    const huge = { ...NONE, winnerPoints: Number.MAX_SAFE_INTEGER - 10, exactScoreBonus: 0 };
    expect(
      errorOf(() =>
        maxStagePredictionPoints(huge, [
          { roundIndex: 1, bestOf: 1 },
          { roundIndex: 1, bestOf: 1 },
        ]),
      ).code,
    ).toBe("overflow");
  });
});
