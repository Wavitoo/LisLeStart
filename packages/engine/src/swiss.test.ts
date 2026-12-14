import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  computeSwissStandings,
  generateRound,
  resolveSwissOptions,
  type SwissOptions,
  type SwissPairing,
  type SwissPlayedRound,
  type SwissResult,
  type SwissRound,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

const seedOf = (id: string): number => Number(id.slice(1));

/** Scores des deux emplacements d'un appariement. */
type Decide = (pairing: SwissPairing) => [number, number];

const result = (pairing: SwissPairing, [a, b]: [number, number]): SwissResult => ({
  round: pairing.round,
  number: pairing.number,
  slots: [
    { participantId: pairing.slots[0], score: a },
    { participantId: pairing.slots[1], score: b },
  ],
});

const play = (round: SwissRound, decide: Decide): SwissPlayedRound => ({
  ...round,
  results: round.pairings.map((p) => result(p, decide(p))),
});

/** Tour écrit à la main : paires « a-b » avec leurs scores, et l'exempt éventuel. */
const handRound = (
  round: number,
  matches: [string, string, number, number][],
  bye: string | null = null,
): SwissPlayedRound => {
  const pairings = matches.map(([a, b], i): SwissPairing => ({
    round,
    number: i + 1,
    slots: [a, b],
  }));
  return {
    round,
    pairings,
    bye,
    results: pairings.map((p, i) => result(p, [matches[i]![2], matches[i]![3]])),
  };
};

const pairsOf = (round: SwissRound): string[][] => round.pairings.map((p) => [...p.slots]);

// Générateurs de résultats déterministes.
const favoriteWins: Decide = (p) => (seedOf(p.slots[0]) < seedOf(p.slots[1]) ? [2, 0] : [0, 2]);
const underdogWins: Decide = (p) => (seedOf(p.slots[0]) > seedOf(p.slots[1]) ? [2, 1] : [1, 2]);
const alternate: Decide = (p) => (p.number % 2 === 1 ? [2, 1] : [0, 2]);

/** Petit générateur pseudo-aléatoire à graine (mulberry32), réservé aux tests. */
const seeded = (seed: number): Decide => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => {
    const roll = next();
    if (roll < 0.45) return [2, Math.floor(next() * 2)];
    if (roll < 0.9) return [Math.floor(next() * 2), 2];
    return [1, 1];
  };
};

/** Joue un tournoi complet en vérifiant les invariants à chaque tour. */
const simulate = (n: number, decide: Decide, options: SwissOptions = {}): SwissPlayedRound[] => {
  const list = players(n);
  const expectedRounds = resolveSwissOptions(n, options).rounds;
  const rounds: SwissPlayedRound[] = [];
  const met = new Set<string>();
  const byes = new Set<string>();

  for (let r = 1; r <= expectedRounds; r++) {
    const round = generateRound(list, rounds, options);
    expect(round.round).toBe(r);
    expect(round.pairings).toHaveLength(Math.floor(n / 2));
    expect(round.pairings.map((p) => p.number)).toEqual(round.pairings.map((_, i) => i + 1));

    const seen = round.pairings.flatMap((p) => p.slots);
    if (n % 2 === 1) {
      expect(round.bye).not.toBeNull();
      expect(byes.has(round.bye!)).toBe(false);
      byes.add(round.bye!);
      seen.push(round.bye!);
    } else {
      expect(round.bye).toBeNull();
    }
    expect([...seen].sort()).toEqual(list.map((p) => p.id).sort());

    for (const { slots } of round.pairings) {
      const key = [...slots].sort().join("|");
      expect(met.has(key), `rematch ${key} au tour ${r}`).toBe(false);
      met.add(key);
    }
    rounds.push(play(round, decide));
  }
  expect(() => generateRound(list, rounds, options)).toThrow(/tournoi est terminé/);
  return rounds;
};

describe("resolveSwissOptions", () => {
  it.each([
    [8, 3],
    [16, 4],
    [13, 4],
    [64, 6],
  ])("%i participants → %i tours par défaut", (n, rounds) => {
    expect(resolveSwissOptions(n).rounds).toBe(rounds);
  });

  it("applique le barème par défaut, exempt = victoire", () => {
    expect(resolveSwissOptions(8).points).toEqual({ win: 3, draw: 1, loss: 0, bye: 3 });
    expect(resolveSwissOptions(8, { points: { win: 2 } }).points.bye).toBe(2);
  });
});

describe("generateRound : simulations complètes", () => {
  const scenarios: [string, Decide][] = [
    ["la meilleure tête de série gagne", favoriteWins],
    ["la moins bonne tête de série gagne", underdogWins],
    ["alternance fixe", alternate],
    ["générateur à graine 42", seeded(42)],
    ["générateur à graine 2027", seeded(2027)],
  ];

  for (const n of [8, 16, 13]) {
    describe(`${n} participants`, () => {
      it.each(scenarios)("%s", (_, decide) => {
        const rounds = simulate(n, decide);
        expect(rounds).toHaveLength(n === 8 ? 3 : 4);
      });
    });
  }

  it("est déterministe : mêmes entrées, même sortie", () => {
    for (const n of [8, 13, 16]) {
      expect(simulate(n, seeded(7))).toEqual(simulate(n, seeded(7)));
    }
  });

  it("joue un tournoi de 64 participants en 6 tours sans erreur", () => {
    const rounds = simulate(64, seeded(64));
    expect(rounds).toHaveLength(6);
  });
});

describe("generateRound : appariement par score", () => {
  it("tour 1 pour 8 : moitié haute contre moitié basse", () => {
    const round = generateRound(players(8), []);
    expect(pairsOf(round)).toEqual([
      ["p1", "p5"],
      ["p2", "p6"],
      ["p3", "p7"],
      ["p4", "p8"],
    ]);
    expect(round.bye).toBeNull();
  });

  it("tour 1 pour 13 : la tête de série 13 est exemptée, 1-7 … 6-12", () => {
    const round = generateRound(players(13), []);
    expect(pairsOf(round)).toEqual([
      ["p1", "p7"],
      ["p2", "p8"],
      ["p3", "p9"],
      ["p4", "p10"],
      ["p5", "p11"],
      ["p6", "p12"],
    ]);
    expect(round.bye).toBe("p13");
  });

  it("place les participants sans tête de série après les autres, dans l'ordre d'entrée", () => {
    const list: Participant[] = [
      { id: "p3", name: "Joueur 3", seed: null },
      { id: "p2", name: "Joueur 2", seed: 2 },
      { id: "p4", name: "Joueur 4", seed: null },
      { id: "p1", name: "Joueur 1", seed: 1 },
    ];
    expect(pairsOf(generateRound(list, []))).toEqual([
      ["p1", "p3"],
      ["p2", "p4"],
    ]);
  });

  it("tour 2 pour 8 : gagnants entre eux, perdants entre eux", () => {
    const r1 = handRound(1, [
      ["p1", "p5", 2, 0],
      ["p2", "p6", 0, 2],
      ["p3", "p7", 2, 1],
      ["p4", "p8", 1, 2],
    ]);
    // Gagnants : p1, p3, p6, p8 ; perdants : p2, p4, p5, p7.
    expect(pairsOf(generateRound(players(8), [r1]))).toEqual([
      ["p1", "p6"],
      ["p3", "p8"],
      ["p2", "p5"],
      ["p4", "p7"],
    ]);
  });

  it("refuse de générer un tour si un match du tour précédent n'a pas de résultat", () => {
    const r1 = play(generateRound(players(8), []), favoriteWins);
    r1.results.pop();
    expect(() => generateRound(players(8), [r1])).toThrow(
      /tour 2 : le match 4 du tour 1 n'a pas de résultat/,
    );
  });
});

describe("generateRound : retour arrière", () => {
  it("sort d'une impasse du choix glouton", () => {
    const rounds = [
      handRound(
        1,
        [
          ["p1", "p3", 0, 2],
          ["p2", "p4", 2, 0],
        ],
        "p5",
      ),
      handRound(
        2,
        [
          ["p2", "p3", 0, 2],
          ["p5", "p1", 1, 1],
        ],
        "p4",
      ),
    ];
    // Points : p3 6, p5 4, p2 3, p4 3, p1 1. Exempt : p1.
    // Choix glouton : p3-p5 (score le plus proche), puis p2-p4… déjà joué : impasse.
    // Le retour arrière essaie p3-p2 (déjà joué) puis p3-p4, et p5-p2 complète le tour.
    const round = generateRound(players(5), rounds, { rounds: 5 });
    expect(round.bye).toBe("p1");
    expect(pairsOf(round)).toEqual([
      ["p3", "p4"],
      ["p5", "p2"],
    ]);
  });

  it("renvoie une erreur quand aucun appariement sans rematch n'existe (6 participants)", () => {
    // Deux triangles {p1,p2,p3} et {p4,p5,p6} : tous les matchs croisés ont été joués.
    const draw = (round: number, pairs: [string, string][]): SwissPlayedRound =>
      handRound(
        round,
        pairs.map(([a, b]) => [a, b, 1, 1]),
      );
    const rounds = [
      draw(1, [
        ["p1", "p4"],
        ["p2", "p5"],
        ["p3", "p6"],
      ]),
      draw(2, [
        ["p1", "p5"],
        ["p2", "p6"],
        ["p3", "p4"],
      ]),
      draw(3, [
        ["p1", "p6"],
        ["p2", "p4"],
        ["p3", "p5"],
      ]),
    ];
    expect(() => generateRound(players(6), rounds, { rounds: 5 })).toThrow(
      /Aucun appariement sans rematch n'est possible pour le tour 4/,
    );
  });

  it("renvoie une erreur quand aucun exempt ne permet d'apparier (5 participants)", () => {
    const rounds = [
      handRound(
        1,
        [
          ["p4", "p2", 1, 0],
          ["p5", "p3", 1, 0],
        ],
        "p1",
      ),
      handRound(
        2,
        [
          ["p4", "p3", 1, 0],
          ["p5", "p1", 1, 0],
        ],
        "p2",
      ),
      handRound(
        3,
        [
          ["p4", "p1", 1, 0],
          ["p5", "p2", 1, 0],
        ],
        "p3",
      ),
    ];
    // Exempt possible : p4 ou p5, mais chacun a déjà rencontré tous les autres sauf l'autre.
    expect(() => generateRound(players(5), rounds, { rounds: 5 })).toThrow(
      /Aucun appariement sans rematch/,
    );
  });

  it("refuse plus de tours que de rencontres possibles (4 participants)", () => {
    expect(() => generateRound(players(4), [], { rounds: 4 })).toThrow(/Nombre de tours invalide/);
  });
});

describe("generateRound : exempt", () => {
  it("va au moins bien classé qui n'a pas encore été exempté", () => {
    const list = players(5);
    const r1 = play(generateRound(list, []), favoriteWins);
    expect(r1.bye).toBe("p5");
    // p1 et p2 gagnent ; p5 a 3 points d'exempt ; p3 et p4 ont 0 : p4 est le dernier.
    const r2round = generateRound(list, [r1]);
    expect(r2round.bye).toBe("p4");
    expect(pairsOf(r2round)).toEqual([
      ["p1", "p2"],
      ["p5", "p3"],
    ]);
    const r2: SwissPlayedRound = {
      ...r2round,
      results: [result(r2round.pairings[0]!, [0, 2]), result(r2round.pairings[1]!, [0, 2])],
    };
    // Points : p2 6, puis p1, p3, p4, p5 à 3. p5 et p4 ont déjà eu l'exempt : il va à p3.
    expect(generateRound(list, [r1, r2]).bye).toBe("p3");
  });

  it("rapporte les points d'une victoire, sans compter dans les manches", () => {
    const list = players(3);
    const r1 = play(generateRound(list, []), favoriteWins);
    const byeRow = computeSwissStandings(list, [r1]).find((row) => row.participant.id === "p3")!;
    expect(byeRow).toMatchObject({
      points: 3,
      wins: 1,
      hadBye: true,
      gamesFor: 0,
      gamesAgainst: 0,
      buchholz: 0,
    });
    const custom = computeSwissStandings(list, [r1], { points: { bye: 1 } });
    expect(custom.find((row) => row.participant.id === "p3")!.points).toBe(1);
  });

  it("écarte le candidat idéal quand il rendrait l'appariement impossible", () => {
    // Tournoi de 9 joué par le moteur ; résultats par match : A = 1er emplacement gagne,
    // B = 2e emplacement gagne, = = nul. Au tour 7, l'exempt « idéal » bloquerait le tour.
    const outcomes = ["===A", "A=B=", "=BBA", "BAAA", "AB=A", "===="];
    const list = players(9);
    const options = { rounds: 9 };
    const rounds: SwissPlayedRound[] = [];
    for (const code of outcomes) {
      const round = generateRound(list, rounds, options);
      rounds.push({
        ...round,
        results: round.pairings.map((p, i) => {
          const c = code[i];
          return result(p, c === "A" ? [1, 0] : c === "B" ? [0, 1] : [1, 1]);
        }),
      });
    }
    const hadBye = new Set(rounds.map((r) => r.bye));
    const ideal = computeSwissStandings(list, rounds, options)
      .sort((x, y) => x.points - y.points || y.participant.seed! - x.participant.seed!)
      .find((row) => !hadBye.has(row.participant.id))!.participant.id;

    const round7 = generateRound(list, rounds, options);
    expect(round7.bye).not.toBe(ideal);
    expect(hadBye.has(round7.bye!)).toBe(false);

    // Vérification indépendante : sans l'idéal, les 8 autres n'ont aucun appariement possible.
    const met = new Set(
      rounds.flatMap((r) => r.pairings.map((p) => [...p.slots].sort().join("|"))),
    );
    const canPair = (rest: string[]): boolean => {
      if (rest.length === 0) return true;
      const [first, ...others] = rest;
      return others.some(
        (o) => !met.has([first!, o].sort().join("|")) && canPair(others.filter((x) => x !== o)),
      );
    };
    expect(canPair(list.map((p) => p.id).filter((id) => id !== ideal))).toBe(false);
  });
});

describe("computeSwissStandings : Buchholz et départage", () => {
  // 8 participants, 3 tours, résultats écrits à la main.
  const tournament = [
    handRound(1, [
      ["p1", "p5", 2, 0],
      ["p2", "p6", 2, 1],
      ["p3", "p7", 2, 0],
      ["p4", "p8", 1, 2],
    ]),
    handRound(2, [
      ["p1", "p3", 2, 1],
      ["p2", "p8", 0, 2],
      ["p4", "p6", 0, 2],
      ["p5", "p7", 2, 1],
    ]),
    handRound(3, [
      ["p1", "p8", 2, 0],
      ["p2", "p5", 1, 1],
      ["p3", "p6", 0, 2],
      ["p4", "p7", 2, 1],
    ]),
  ];

  it("calcule points, manches et Buchholz vérifiés à la main", () => {
    const table = computeSwissStandings(players(8), tournament);
    const summary = table.map((r) => [
      r.rank,
      r.participant.id,
      r.points,
      r.buchholz,
      r.gameDifference,
    ]);
    // Points finaux : p1 9, p8 6, p6 6, p2 4, p5 4, p3 3, p4 3, p7 0.
    // Buchholz de p8 : p4 (3) + p2 (4) + p1 (9) = 16 ; de p6 : p2 (4) + p4 (3) + p3 (3) = 10.
    expect(summary).toEqual([
      [1, "p1", 9, 13, 5],
      [2, "p8", 6, 16, 1],
      [3, "p6", 6, 10, 3],
      [4, "p2", 4, 16, -1],
      [5, "p5", 4, 13, -1],
      [6, "p3", 3, 15, -1],
      [7, "p4", 3, 12, -2],
      [8, "p7", 0, 10, -4],
    ]);
    expect(table[3]).toMatchObject({ wins: 1, draws: 1, losses: 1, gamesFor: 3, gamesAgainst: 4 });
    expect(table.every((r) => !r.exAequo && !r.hadBye)).toBe(true);
  });

  it("départage l'égalité de points par le Buchholz, même si les manches disent l'inverse", () => {
    const [, second, third] = computeSwissStandings(players(8), tournament);
    expect(second!.participant.id).toBe("p8");
    expect(third!.participant.id).toBe("p6");
    expect(second!.gameDifference).toBeLessThan(third!.gameDifference);
  });

  it("à Buchholz égal, départage par la différence de manches puis par la tête de série", () => {
    const table = computeSwissStandings(players(4), [
      handRound(1, [
        ["p1", "p3", 2, 1],
        ["p2", "p4", 2, 0],
      ]),
    ]);
    // p1 et p2 : 3 points, Buchholz 0 ; p2 a la meilleure différence (+2 contre +1).
    // p3 et p4 : 0 point, Buchholz 3 ; p3 -1, p4 -2.
    expect(table.map((r) => r.participant.id)).toEqual(["p2", "p1", "p3", "p4"]);

    const bySeed = computeSwissStandings(players(4), [
      handRound(1, [
        ["p1", "p3", 2, 0],
        ["p2", "p4", 2, 0],
      ]),
    ]);
    // Égalité parfaite : la tête de série tranche, exAequo reste faux.
    expect(bySeed.map((r) => r.participant.id)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(bySeed.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(bySeed.every((r) => !r.exAequo)).toBe(true);
  });

  it("ne compte pas l'exempt dans le Buchholz", () => {
    const table = computeSwissStandings(players(3), [handRound(1, [["p1", "p2", 2, 0]], "p3")]);
    expect(table.map((r) => [r.participant.id, r.points, r.buchholz])).toEqual([
      ["p1", 3, 0],
      ["p3", 3, 0],
      ["p2", 0, 3],
    ]);
  });

  it("ignore l'ordre des résultats et des emplacements", () => {
    const shuffled = tournament.map((r) => ({
      ...r,
      results: [...r.results]
        .reverse()
        .map((res): SwissResult => ({ ...res, slots: [res.slots[1], res.slots[0]] })),
    }));
    expect(computeSwissStandings(players(8), shuffled)).toEqual(
      computeSwissStandings(players(8), tournament),
    );
  });

  it("ne modifie jamais ses entrées", () => {
    const list = players(8);
    const before = structuredClone({ list, tournament });
    computeSwissStandings(list, tournament);
    expect(() => generateRound(list, tournament, { rounds: 4 })).not.toThrow();
    expect({ list, tournament }).toEqual(before);
  });
});

describe("validation", () => {
  const list = players(4);
  const valid = (): SwissPlayedRound =>
    handRound(1, [
      ["p1", "p3", 2, 0],
      ["p2", "p4", 2, 1],
    ]);

  it("refuse moins de 2 participants", () => {
    expect(() => generateRound(players(1), [])).toThrow(/au moins 2 participants/);
    expect(() => computeSwissStandings([], [])).toThrow(/au moins 2 participants/);
  });

  it("refuse un identifiant en double", () => {
    const dup = [...players(3), { id: "p1", name: "Copie", seed: 4 }];
    expect(() => generateRound(dup, [])).toThrow(/Identifiant de participant en double : « p1 »/);
  });

  it("refuse une tête de série en double", () => {
    const dup = [...players(3), { id: "p4", name: "Joueur 4", seed: 1 }];
    expect(() => generateRound(dup, [])).toThrow(/tête de série unique/);
  });

  it.each([0, -1, 2.5, 4, Number.NaN])("refuse un nombre de tours invalide : %s", (rounds) => {
    expect(() => generateRound(list, [], { rounds })).toThrow(/Nombre de tours invalide/);
  });

  it("refuse des points non finis", () => {
    expect(() => generateRound(list, [], { points: { win: Infinity } })).toThrow(/nombre fini/);
  });

  it("refuse un résultat pour un match inconnu", () => {
    const r = valid();
    r.results.push({ ...r.results[0]!, number: 9 });
    expect(() => computeSwissStandings(list, [r])).toThrow(/match inconnu : match 9 du tour 1/);
  });

  it("refuse deux résultats pour le même match", () => {
    const r = valid();
    r.results.push(r.results[0]!);
    expect(() => computeSwissStandings(list, [r])).toThrow(/Deux résultats pour le match 1/);
  });

  it.each([-1, 1.5])("refuse un score négatif ou non entier : %s", (score) => {
    const r = valid();
    r.results[0] = result(r.pairings[0]!, [score, 0]);
    expect(() => computeSwissStandings(list, [r])).toThrow(/Score invalide/);
  });

  it("refuse un participant inconnu dans un appariement ou un résultat", () => {
    const r = valid();
    r.pairings[0] = { ...r.pairings[0]!, slots: ["p1", "inconnu"] };
    expect(() => computeSwissStandings(list, [r])).toThrow(/Participant inconnu « inconnu »/);

    const r2 = valid();
    r2.results[0] = {
      ...r2.results[0]!,
      slots: [r2.results[0]!.slots[0], { participantId: "fantôme", score: 0 }],
    };
    expect(() => computeSwissStandings(list, [r2])).toThrow(/Participant inconnu « fantôme »/);
  });

  it("refuse un résultat dont les participants ne sont pas ceux du match", () => {
    const r = valid();
    r.results[0] = {
      ...r.results[0]!,
      slots: [r.results[0]!.slots[0], { participantId: "p2", score: 0 }],
    };
    expect(() => computeSwissStandings(list, [r])).toThrow(/ne correspond pas à ses participants/);
  });

  it("refuse un rematch, un participant absent ou en double dans un tour", () => {
    const r2 = handRound(2, [
      ["p1", "p3", 2, 0],
      ["p2", "p4", 2, 0],
    ]);
    expect(() => computeSwissStandings(list, [valid(), r2])).toThrow(/Rematch interdit/);

    const missing = handRound(1, [["p1", "p3", 2, 0]]);
    expect(() => computeSwissStandings(list, [missing])).toThrow(/chaque participant doit jouer/);

    const twice = handRound(1, [
      ["p1", "p3", 2, 0],
      ["p1", "p4", 2, 0],
    ]);
    expect(() => computeSwissStandings(list, [twice])).toThrow(/apparaît deux fois/);
  });

  it("refuse un exempt manquant, en trop ou donné deux fois", () => {
    expect(() => computeSwissStandings(list, [{ ...valid(), bye: "p1" }])).toThrow(
      /ne peut pas avoir d'exempt/,
    );
    const three = players(3);
    expect(() => computeSwissStandings(three, [handRound(1, [["p1", "p2", 1, 0]])])).toThrow(
      /exactement un exempt/,
    );
    const rounds = [
      handRound(
        1,
        [
          ["p1", "p2", 1, 0],
          ["p3", "p4", 1, 0],
        ],
        "p5",
      ),
      handRound(
        2,
        [
          ["p1", "p3", 1, 0],
          ["p2", "p4", 1, 0],
        ],
        "p5",
      ),
    ];
    expect(() => computeSwissStandings(players(5), rounds)).toThrow(/exempté deux fois/);
  });

  it("refuse des tours mal numérotés ou trop nombreux", () => {
    expect(() => computeSwissStandings(list, [{ ...valid(), round: 2 }])).toThrow(
      /numérotés à partir de 1/,
    );
    expect(() => computeSwissStandings(list, [valid(), valid()], { rounds: 1 })).toThrow(
      /Trop de tours/,
    );
  });
});
