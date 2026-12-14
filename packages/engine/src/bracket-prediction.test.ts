import type { Participant, StageFormat } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  BracketPredictionError,
  buildBracket,
  buildDoubleBracket,
  DEFAULT_PREDICTION_SCORING,
  isBracketPredictable,
  scoreBracketPrediction,
  simulateBracketPicks,
  validateBracketPicks,
  type BracketMatchOutcome,
  type BracketPick,
  type DoubleEliminationBracket,
  type LinkedMatch,
  type MatchRef,
  type PredictableBracket,
  type PredictionScoringSettings,
  type SimulatedMatch,
  type SingleEliminationBracket,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

const ref = (round: number, number: number): MatchRef => ({ round, number });
const pick = (round: number, number: number, winnerId: string): BracketPick => ({
  match: ref(round, number),
  winnerId,
});
const key = (m: MatchRef) => `${m.round}:${m.number}`;

const single = (n: number): PredictableBracket => ({
  kind: "single_elimination",
  bracket: buildBracket(players(n)),
});
const double = (n: number, grandFinalReset = true): PredictableBracket => ({
  kind: "double_elimination",
  bracket: buildDoubleBracket(players(n), { grandFinalReset }),
});

/** Même arbre décrit par ses liens, comme une étape importée. */
function toLinked(tree: PredictableBracket): PredictableBracket {
  if (tree.kind === "linked") return tree;
  const bracket: SingleEliminationBracket | DoubleEliminationBracket = tree.bracket;
  const k =
    tree.kind === "single_elimination" ? tree.bracket.roundCount : tree.bracket.winnersRoundCount;
  const matches: LinkedMatch[] = bracket.matches.map((m) => ({
    round: m.round,
    number: m.number,
    slots: [0, 1].map((i) => {
      const s = m.slots[i as 0 | 1];
      const fromResult =
        "fromResult" in s ? (s.fromResult as "winner" | "loser" | null) : s.from ? "winner" : null;
      return {
        // Un participant n'est inscrit que là où aucun lien ne l'amène (premier tour)
        participantId: s.from ? null : s.participantId,
        isBye: s.isBye,
        from: s.from,
        fromResult,
      };
    }) as unknown as LinkedMatch["slots"],
  }));
  return { kind: "linked", format: tree.kind, winnersRoundCount: k, matches };
}

type Picker = (m: SimulatedMatch) => string;
/** Meilleure tête de série (plus petit numéro). */
const favourite: Picker = (m) => {
  const [a, b] = m.participants as [string, string];
  return Number(a.slice(1)) < Number(b.slice(1)) ? a : b;
};
/** Favori partout, sauf en grande finale et au reset où l'emplacement 1 (perdants) gagne. */
const underdogFinal =
  (tree: PredictableBracket): Picker =>
  (m) => {
    const gf =
      tree.kind === "double_elimination"
        ? [key(tree.bracket.grandFinal), tree.bracket.reset ? key(tree.bracket.reset) : ""]
        : [];
    return gf.includes(key(m)) ? m.participants[1]! : favourite(m);
  };

/** Remplit tout l'arbre, tour après tour, avec `picker`. */
function fill(tree: PredictableBracket, picker: Picker = favourite): BracketPick[] {
  const picks: BracketPick[] = [];
  for (;;) {
    const open = simulateBracketPicks(tree, picks).matches.filter((m) => m.state === "open");
    if (open.length === 0) return picks;
    for (const m of open) picks.push(pick(m.round, m.number, picker(m)));
  }
}

describe("isBracketPredictable", () => {
  it.each<[StageFormat, boolean]>([
    ["single_elimination", true],
    ["double_elimination", true],
    ["round_robin", false],
    ["swiss", false],
    ["free_for_all", false],
  ])("%s → %s", (format, expected) => {
    expect(isBracketPredictable(format)).toBe(expected);
  });
});

describe("simulateBracketPicks — élimination simple", () => {
  it.each([2, 3, 4, 5, 6, 7, 8, 9, 12, 16])(
    "%i équipes : arbre complet, exempts exclus, champion désigné",
    (n) => {
      const tree = single(n);
      const picks = fill(tree);
      const sim = simulateBracketPicks(tree, picks);
      const byes = sim.matches.filter((m) => m.isBye).length;
      expect(sim.errors).toEqual([]);
      expect(sim.complete).toBe(true);
      expect(sim.expected).toHaveLength(n - 1);
      expect(picks).toHaveLength(n - 1);
      expect(byes).toBe(sim.matches.length - (n - 1));
      expect(sim.championId).toBe("p1");
      expect(sim.matches.every((m) => m.isBye || m.state === "picked")).toBe(true);
    },
  );

  it("le vainqueur choisi occupe le match suivant (participants hypothétiques)", () => {
    const tree = single(4); // M1.1 : p1-p4, M1.2 : p2-p3
    const sim = simulateBracketPicks(tree, [pick(1, 1, "p4"), pick(1, 2, "p3")]);
    expect(sim.matches.find((m) => key(m) === "2:1")!.participants).toEqual(["p4", "p3"]);
    expect(sim.matches.find((m) => key(m) === "2:1")!.state).toBe("open");
    expect(sim.complete).toBe(false);
    expect(sim.missing).toEqual([ref(2, 1)]);
  });

  it("exempt : le bénéficiaire est déjà placé, le match exempt n'est pas attendu", () => {
    const tree = single(3); // p1 exempté
    const sim = simulateBracketPicks(tree, []);
    expect(sim.matches.find((m) => key(m) === "1:1")!.state).toBe("bye");
    expect(sim.matches.find((m) => key(m) === "2:1")!.participants[0]).toBe("p1");
    expect(sim.expected).toEqual([ref(1, 2), ref(2, 1)]);
  });

  it("saisie partielle : les matchs non choisis restent ouverts ou en attente", () => {
    const sim = simulateBracketPicks(single(8), [pick(1, 1, "p1")]);
    expect(sim.errors).toEqual([]);
    expect(sim.expected).toHaveLength(7);
    expect(sim.missing).toHaveLength(6);
    expect(sim.matches.find((m) => key(m) === "2:1")!.state).toBe("pending");
  });

  it("tour effectif par match (1 = premier tour)", () => {
    const sim = simulateBracketPicks(single(8), []);
    expect(sim.matches.map((m) => m.roundIndex)).toEqual([1, 1, 1, 1, 2, 2, 3]);
  });
});

describe("simulateBracketPicks — élimination double", () => {
  it.each([2, 3, 4, 5, 8, 16])(
    "%i équipes, favori partout : reset inutile, non attendu (skipped)",
    (n) => {
      const tree = double(n);
      const picks = fill(tree);
      const sim = simulateBracketPicks(tree, picks);
      expect(sim.errors).toEqual([]);
      expect(sim.complete).toBe(true);
      expect(sim.championId).toBe("p1");
      const reset = sim.matches.find((m) => m.isReset)!;
      expect(reset.state).toBe("skipped");
      expect(sim.expected.some((m) => key(m) === key(reset))).toBe(false);
    },
  );

  it.each([2, 4, 8])(
    "%i équipes, champion des perdants en grande finale : reset attendu et choisi",
    (n) => {
      const tree = double(n);
      const picks = fill(tree, underdogFinal(tree));
      const sim = simulateBracketPicks(tree, picks);
      const reset = sim.matches.find((m) => m.isReset)!;
      expect(sim.errors).toEqual([]);
      expect(reset.state).toBe("picked");
      expect(sim.expected.some((m) => key(m) === key(reset))).toBe(true);
      expect(sim.complete).toBe(true);
      expect(sim.championId).toBe(reset.pickedWinnerId);
    },
  );

  it("sans reset dans les réglages : la grande finale décide", () => {
    const tree = double(4, false);
    const picks = fill(tree, underdogFinal(tree));
    const sim = simulateBracketPicks(tree, picks);
    expect(sim.matches.some((m) => m.isReset)).toBe(false);
    expect(sim.complete).toBe(true);
    expect(sim.championId).toBe("p2"); // p2 sort de l'arbre des perdants et gagne la finale
  });

  it("le perdant choisi d'un match des gagnants chute dans l'arbre des perdants", () => {
    const tree = double(4); // W1.1 p1-p4, W1.2 p2-p3 → perdants au tour 3 (k + 1)
    const sim = simulateBracketPicks(tree, [pick(1, 1, "p4"), pick(1, 2, "p2")]);
    const losers = sim.matches.find((m) => key(m) === "3:1")!;
    expect(losers.participants).toEqual(["p1", "p3"]);
    expect(losers.state).toBe("open");
  });

  it("reset choisi alors que le vainqueur choisi de la grande finale vient des gagnants", () => {
    const tree = double(2); // GF 2:1, reset 3:1
    const errors = validateBracketPicks(tree, [
      pick(1, 1, "p1"),
      pick(2, 1, "p1"),
      pick(3, 1, "p1"),
    ]);
    expect(errors).toMatchObject([{ index: 2, code: "reset_not_reached" }]);
  });

  it("reset choisi sans grande finale choisie", () => {
    const errors = validateBracketPicks(double(2), [pick(1, 1, "p1"), pick(3, 1, "p1")]);
    expect(errors).toMatchObject([{ index: 1, code: "reset_not_reached" }]);
    expect(errors[0]!.message).toContain("grande finale");
  });

  it("tours effectifs : perdants ⌈j/2⌉ + 1, grande finale et reset k + 1", () => {
    const sim = simulateBracketPicks(double(4), []);
    const idx = Object.fromEntries(sim.matches.map((m) => [key(m), m.roundIndex]));
    expect(idx).toMatchObject({ "1:1": 1, "2:1": 2, "3:1": 2, "4:1": 2, "5:1": 3, "6:1": 3 });
  });
});

describe("validateBracketPicks — erreurs précises, une par choix", () => {
  const tree = single(4);

  it("match inconnu", () => {
    expect(validateBracketPicks(tree, [pick(9, 1, "p1")])).toMatchObject([
      { index: 0, code: "unknown_match", match: ref(9, 1) },
    ]);
  });

  it("équipe absente du match d'après la simulation", () => {
    const errors = validateBracketPicks(tree, [pick(1, 1, "p2")]);
    expect(errors).toMatchObject([{ index: 0, code: "team_not_in_match" }]);
    expect(errors[0]!.message).toContain("p1 contre p4");
  });

  it("équipe étrangère à la phase", () => {
    expect(validateBracketPicks(tree, [pick(1, 1, "inconnu")])).toMatchObject([
      { code: "team_not_in_match" },
    ]);
  });

  it("choix contradictoires : vainqueur en finale d'une équipe éliminée plus tôt", () => {
    const errors = validateBracketPicks(tree, [
      pick(1, 1, "p4"),
      pick(1, 2, "p2"),
      pick(2, 1, "p1"),
    ]);
    expect(errors).toMatchObject([{ index: 2, code: "team_not_in_match" }]);
  });

  it("choix sur un exempt", () => {
    expect(validateBracketPicks(single(3), [pick(1, 1, "p1")])).toMatchObject([
      { code: "bye_match" },
    ]);
  });

  it("doublon sur un même match", () => {
    expect(validateBracketPicks(tree, [pick(1, 1, "p1"), pick(1, 1, "p4")])).toMatchObject([
      { index: 1, code: "duplicate_pick" },
    ]);
  });

  it("participant pas encore déterminé : choix amont manquant", () => {
    expect(validateBracketPicks(tree, [pick(2, 1, "p1")])).toMatchObject([
      { code: "participants_unknown" },
    ]);
  });

  it("plusieurs erreurs, triées par position ; un choix refusé ne propage pas", () => {
    const errors = validateBracketPicks(single(8), [
      pick(1, 1, "p8"), // ok
      pick(1, 2, "p1"), // faux : M1.2 = p4-p5
      pick(2, 1, "p8"), // M2.1 attend le vainqueur de M1.2
      pick(7, 7, "p1"),
    ]);
    expect(errors.map((e) => [e.index, e.code])).toEqual([
      [1, "team_not_in_match"],
      [2, "participants_unknown"],
      [3, "unknown_match"],
    ]);
    expect(errors.every((e) => e.message.length > 0)).toBe(true);
  });

  it("l'ordre de la liste n'a pas d'importance", () => {
    const picks = fill(single(8));
    const reversed = [...picks].reverse();
    expect(validateBracketPicks(single(8), reversed)).toEqual([]);
    expect(simulateBracketPicks(single(8), reversed).championId).toBe("p1");
  });
});

describe("simulation par les liens (arbre importé) = moteur", () => {
  const cases: [string, PredictableBracket, Picker | null][] = [
    ["simple 5", single(5), null],
    ["simple 8", single(8), null],
    ["simple 16", single(16), null],
    ["double 4", double(4), null],
    ["double 6", double(6), null],
    ["double 8 reset", double(8), "underdog" as never],
    ["double 4 sans reset", double(4, false), "underdog" as never],
  ];

  it.each(cases)("%s : mêmes participants, états, complétude et champion", (_, tree, mode) => {
    const picker = mode ? underdogFinal(tree) : favourite;
    const linked = toLinked(tree);
    for (const picks of [[], fill(tree, picker).slice(0, 3), fill(tree, picker)]) {
      const a = simulateBracketPicks(tree, picks);
      const b = simulateBracketPicks(linked, picks);
      expect(b).toEqual(a);
    }
  });

  it("mêmes erreurs sur des choix fautifs", () => {
    const tree = double(4);
    const picks = [pick(1, 1, "p2"), pick(2, 1, "p1"), pick(6, 1, "p1"), pick(1, 2, "p2")];
    expect(validateBracketPicks(toLinked(tree), picks)).toEqual(validateBracketPicks(tree, picks));
  });

  it("grande finale importée dont l'ordre des emplacements est inversé", () => {
    const linked = toLinked(double(2)) as Extract<PredictableBracket, { kind: "linked" }>;
    const swapped: LinkedMatch[] = linked.matches.map((m) =>
      key(m) === "2:1" ? { ...m, slots: [m.slots[1], m.slots[0]] } : m,
    );
    const tree: PredictableBracket = { ...linked, matches: swapped };
    // GF : [perdant de W1, vainqueur de W1] ; p2 (perdants) gagne → reset attendu
    const sim = simulateBracketPicks(tree, [pick(1, 1, "p1"), pick(2, 1, "p2"), pick(3, 1, "p1")]);
    expect(sim.errors).toEqual([]);
    expect(sim.complete).toBe(true);
    expect(sim.championId).toBe("p1");
  });

  it("lien circulaire : erreur de structure", () => {
    const loop: PredictableBracket = {
      kind: "linked",
      format: "single_elimination",
      winnersRoundCount: 1,
      matches: [
        {
          round: 1,
          number: 1,
          slots: [
            { participantId: null, isBye: false, from: ref(1, 1), fromResult: "winner" },
            { participantId: "p2", isBye: false, from: null, fromResult: null },
          ],
        },
      ],
    };
    expect(() => simulateBracketPicks(loop, [])).toThrow(BracketPredictionError);
  });

  it("match source supprimé : emplacement inconnu, sans erreur", () => {
    const linked = toLinked(single(4)) as Extract<PredictableBracket, { kind: "linked" }>;
    const tree = { ...linked, matches: linked.matches.filter((m) => key(m) !== "1:2") };
    const sim = simulateBracketPicks(tree, [pick(1, 1, "p1"), pick(2, 1, "p1")]);
    expect(sim.errors).toMatchObject([{ index: 1, code: "participants_unknown" }]);
  });
});

describe("scoreBracketPrediction", () => {
  const settings = DEFAULT_PREDICTION_SCORING;
  const tree = single(8);
  const picks = fill(tree); // favori partout : p1 champion
  const real = (winners: Record<string, string>) =>
    Object.entries(winners).map(([k, winnerId]) => {
      const [round, number] = k.split(":").map(Number) as [number, number];
      return { match: ref(round, number), outcome: { status: "resolved", winnerId } as const };
    });
  /** Résultats réels : favori partout. */
  const allFavourites = real({
    "1:1": "p1",
    "1:2": "p4",
    "1:3": "p2",
    "1:4": "p3",
    "2:1": "p1",
    "2:2": "p2",
    "3:1": "p1",
  });

  it("tous justes : 4×10 + 2×15 + 20 = 90 (barème par défaut, 8 équipes)", () => {
    const score = scoreBracketPrediction(tree, picks, allFavourites, settings);
    expect(score.points).toBe(90);
    expect(score.maxPoints).toBe(90);
    expect(score.breakdown.every((b) => b.status === "correct")).toBe(true);
  });

  it("tous faux : 0", () => {
    const upsets = real({
      "1:1": "p8",
      "1:2": "p5",
      "1:3": "p7",
      "1:4": "p6",
      "2:1": "p8",
      "2:2": "p7",
      "3:1": "p8",
    });
    const score = scoreBracketPrediction(tree, picks, upsets, settings);
    expect(score.points).toBe(0);
    expect(score.breakdown.every((b) => b.status === "wrong")).toBe(true);
  });

  it("partiel : juste si l'équipe choisie gagne CE match, même contre un autre adversaire", () => {
    // p5 bat p4 au tour 1 (faux) ; p1 bat p5 en demie (juste malgré l'adversaire)
    const outcomes = real({ "1:1": "p1", "1:2": "p5", "2:1": "p1" });
    const score = scoreBracketPrediction(tree, picks, outcomes, settings);
    expect(score.points).toBe(10 + 0 + 15);
    const status = Object.fromEntries(score.breakdown.map((b) => [key(b.match), b.status]));
    expect(status).toMatchObject({
      "1:1": "correct",
      "1:2": "wrong",
      "2:1": "correct",
      "3:1": "pending",
    });
  });

  it("barème personnalisé : multiplicateur ×2, 5 points au premier tour", () => {
    const custom: PredictionScoringSettings = {
      winnerPoints: 5,
      exactScoreBonus: 3,
      progression: { type: "multiplier", factor: 2 },
    };
    const score = scoreBracketPrediction(tree, picks, allFavourites, custom);
    expect(score.points).toBe(4 * 5 + 2 * 10 + 20);
    expect(score.breakdown.find((b) => key(b.match) === "3:1")!.roundPoints).toBe(20);
  });

  it("rien de joué : points null, jamais 0", () => {
    const score = scoreBracketPrediction(tree, picks, [], settings);
    expect(score.points).toBeNull();
    expect(score.breakdown.every((b) => b.status === "pending" && b.points === 0)).toBe(true);
  });

  it("match invalidé par une correction (pending) ou forfait (void) : 0", () => {
    const outcomes: { match: MatchRef; outcome: BracketMatchOutcome }[] = [
      { match: ref(1, 1), outcome: { status: "pending" } },
      { match: ref(1, 2), outcome: { status: "void" } },
      { match: ref(1, 3), outcome: { status: "resolved", winnerId: "p2" } },
    ];
    const score = scoreBracketPrediction(tree, picks, outcomes, settings);
    expect(score.points).toBe(10);
    const status = Object.fromEntries(score.breakdown.map((b) => [key(b.match), b.status]));
    expect(status).toMatchObject({ "1:1": "pending", "1:2": "void", "1:3": "correct" });
  });

  it("choix sur un exempt ou un match disparu : void, 0, hors maximum", () => {
    const score = scoreBracketPrediction(
      single(3),
      [pick(1, 1, "p1"), pick(5, 5, "p1")],
      [],
      settings,
    );
    expect(score.breakdown).toMatchObject([
      { status: "void", points: 0, roundPoints: 0 },
      { status: "void", points: 0, roundIndex: null },
    ]);
    expect(score.maxPoints).toBe(0);
  });

  it("élimination double : perdants et grande finale valent leur tour effectif", () => {
    const d = double(4);
    const p = fill(d);
    const score = scoreBracketPrediction(d, p, [], settings);
    // W1 ×2 (10), W2 (15), L1 (15), L2 (15), GF (20)
    expect(score.maxPoints).toBe(10 + 10 + 15 + 15 + 15 + 20);
  });

  it("idempotente et pure : même entrée → même sortie, entrées intactes", () => {
    const frozen = structuredClone({ tree, picks, allFavourites });
    const a = scoreBracketPrediction(tree, picks, allFavourites, settings);
    const b = scoreBracketPrediction(tree, picks, allFavourites, settings);
    expect(b).toEqual(a);
    simulateBracketPicks(tree, picks);
    simulateBracketPicks(toLinked(double(8)), fill(double(8)));
    expect({ tree, picks, allFavourites }).toEqual(frozen);
  });
});
