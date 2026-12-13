import { describe, expect, it } from "vitest";
import {
  computeMatchOutcome,
  MatchResultError,
  validateMatchGameStats,
  type GameScore,
  type MatchResultErrorCode,
  type StatDefinitionInput,
} from "./index.js";

const definitions: StatDefinitionInput[] = [
  { key: "kills", label: "Éliminations", kind: "NUMBER", choices: [] },
  { key: "carte", label: "Carte", kind: "CHOICE", choices: ["Dust2", "Mirage"] },
  { key: "mvp", label: "MVP", kind: "PLAYER", choices: [] },
];
const players = ["u1", "u2", "u3", "u4"];

describe("validateMatchGameStats", () => {
  it("accepte des statistiques vides", () => {
    expect(validateMatchGameStats(definitions, {}, players)).toEqual([]);
    expect(validateMatchGameStats([], {}, [])).toEqual([]);
  });

  it("accepte une valeur valide de chaque type", () => {
    expect(
      validateMatchGameStats(definitions, { kills: 27, carte: "Mirage", mvp: "u3" }, players),
    ).toEqual([]);
    expect(validateMatchGameStats(definitions, { kills: 0 }, players)).toEqual([]);
    expect(validateMatchGameStats(definitions, { kills: 1.5 }, players)).toEqual([]);
  });

  it("refuse une clé inconnue en listant les clés du jeu", () => {
    expect(validateMatchGameStats(definitions, { kils: 3 }, players)).toEqual([
      "Statistique inconnue : « kils » (statistiques du jeu : kills, carte, mvp).",
    ]);
    expect(validateMatchGameStats([], { kills: 3 }, players)).toEqual([
      "Statistique inconnue : « kills » (statistiques du jeu : aucune).",
    ]);
  });

  it.each([[-1], [Number.NaN], [Number.POSITIVE_INFINITY], ["12"], [null]])(
    "NUMBER : refuse %s",
    (value) => {
      expect(validateMatchGameStats(definitions, { kills: value }, players)).toEqual([
        "Éliminations : nombre positif ou nul attendu (ex. 12).",
      ]);
    },
  );

  it("CHOICE : refuse une valeur hors liste ou qui n'est pas un texte", () => {
    expect(validateMatchGameStats(definitions, { carte: "Inferno" }, players)).toEqual([
      "Carte : « Inferno » n'est pas dans la liste (Dust2, Mirage).",
    ]);
    expect(validateMatchGameStats(definitions, { carte: 2 }, players)).toHaveLength(1);
  });

  it("PLAYER : refuse un joueur qui ne joue pas le match", () => {
    expect(validateMatchGameStats(definitions, { mvp: "u9" }, players)).toEqual([
      "MVP : ce joueur ne participe pas à ce match.",
    ]);
    expect(validateMatchGameStats(definitions, { mvp: 1 }, players)).toHaveLength(1);
  });

  it("renvoie toutes les erreurs, pas seulement la première", () => {
    expect(
      validateMatchGameStats(definitions, { kills: -2, carte: "X", mvp: "u9", x: 1 }, players),
    ).toHaveLength(4);
  });
});

const games = (...scores: [number, number][]): GameScore[] => scores.map((s) => ({ scores: s }));

function expectCode(action: () => unknown, code: MatchResultErrorCode, gameIndex?: number) {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(MatchResultError);
    expect((error as MatchResultError).code).toBe(code);
    if (gameIndex !== undefined) expect((error as MatchResultError).gameIndex).toBe(gameIndex);
    return;
  }
  throw new Error(`MatchResultError « ${code} » attendue`);
}

describe("computeMatchOutcome", () => {
  it("BO1 : une manche suffit", () => {
    expect(computeMatchOutcome(1, games([3, 5]))).toEqual({
      gamesWon: [0, 1],
      gameWinners: [1],
      winnerSlot: 1,
      complete: true,
    });
  });

  it.each([
    [
      3,
      [
        [2, 0],
        [3, 1],
      ],
      [2, 0],
      0,
    ],
    [
      3,
      [
        [2, 0],
        [0, 3],
        [1, 4],
      ],
      [1, 2],
      1,
    ],
    [
      5,
      [
        [1, 0],
        [1, 0],
        [1, 0],
      ],
      [3, 0],
      0,
    ],
    [
      5,
      [
        [0, 1],
        [1, 0],
        [0, 1],
        [1, 0],
        [0, 1],
      ],
      [2, 3],
      1,
    ],
  ] as [number, [number, number][], [number, number], 0 | 1][])(
    "BO%i %j : %j, vainqueur emplacement %i",
    (bestOf, scores, won, winner) => {
      const outcome = computeMatchOutcome(bestOf, games(...scores));
      expect(outcome.gamesWon).toEqual(won);
      expect(outcome.winnerSlot).toBe(winner);
      expect(outcome.complete).toBe(true);
    },
  );

  it("match incomplet : pas de vainqueur", () => {
    expect(computeMatchOutcome(3, games([2, 1]))).toMatchObject({
      gamesWon: [1, 0],
      winnerSlot: null,
      complete: false,
    });
    expect(computeMatchOutcome(5, games([1, 0], [0, 1], [1, 0], [0, 1]))).toMatchObject({
      gamesWon: [2, 2],
      complete: false,
    });
    expect(computeMatchOutcome(3, [])).toMatchObject({ winnerSlot: null, complete: false });
  });

  it("refuse une manche après la victoire", () => {
    expectCode(
      () => computeMatchOutcome(3, games([1, 0], [1, 0], [0, 1])),
      "game_after_decided",
      2,
    );
  });

  it("refuse plus de manches que le BO", () => {
    expectCode(() => computeMatchOutcome(1, games([1, 0], [0, 1])), "too_many_games");
    expectCode(
      () => computeMatchOutcome(3, games([1, 0], [0, 1], [1, 0], [0, 1])),
      "too_many_games",
    );
  });

  it("refuse une manche à égalité", () => {
    expectCode(() => computeMatchOutcome(3, games([1, 0], [2, 2])), "drawn_game", 1);
  });

  it.each([[[-1, 2]], [[1.5, 0]], [[Number.NaN, 1]]] as [[number, number]][])(
    "refuse le score %j",
    (score) => {
      expectCode(() => computeMatchOutcome(1, games(score)), "invalid_score", 0);
    },
  );

  it.each([0, 2, -1, 1.5])("refuse le format BO%s", (bestOf) => {
    expectCode(() => computeMatchOutcome(bestOf, games([1, 0])), "invalid_best_of");
  });

  it("messages en français", () => {
    expect(() => computeMatchOutcome(3, games([1, 0], [2, 2]))).toThrow(
      "Manche 2 : égalité 2-2 impossible en élimination, chaque manche a un vainqueur.",
    );
  });
});
