import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  applyDoubleResults,
  BracketError,
  bracketSize,
  buildDoubleBracket,
  DEFAULT_DOUBLE_ELIMINATION_SETTINGS,
  type DoubleEliminationBracket,
  type DoubleEliminationMatch,
  type DoubleEliminationResolvedMatch,
  type DoubleEliminationSlot,
  type MatchRef,
  type MatchResult,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

const ref = (round: number, number: number): MatchRef => ({ round, number });
const win = (round: number, number: number, winnerId: string): MatchResult => ({
  match: ref(round, number),
  winnerId,
});
const noReset = { grandFinalReset: false };
const key = (result: MatchResult): string => `${result.match.round}:${result.match.number}`;

/** Choisit le vainqueur d'un match jouable. */
type Picker = (match: DoubleEliminationResolvedMatch) => string;

/** Meilleure tête de série. */
const bestSeed: Picker = (m) => {
  const [a, b] = m.slots;
  return ((a.seed ?? Infinity) < (b.seed ?? Infinity) ? a : b).participantId!;
};

/** Meilleure tête de série, sauf en grande finale et au reset où le champion des perdants gagne. */
const losersChampionWins: Picker = (m) =>
  m.bracket === "grand_final" ? m.slots[1].participantId! : bestSeed(m);

/**
 * Joue le tournoi en entier. Vérifie à chaque étape qu'aucun participant éliminé n'apparaît dans un
 * match à venir et qu'aucun match n'oppose un participant à lui-même.
 */
function simulate(bracket: DoubleEliminationBracket, picker: Picker): MatchResult[] {
  const results: MatchResult[] = [];
  for (;;) {
    const state = applyDoubleResults(bracket, results);
    const eliminated = new Set(
      state.standings.filter((s) => s.eliminated).map((s) => s.participantId),
    );
    for (const m of state.matches) {
      const [a, b] = m.slots.map((s) => s.participantId);
      if (a && b) expect(a).not.toBe(b);
      if (m.state === "ready" || m.state === "pending") {
        for (const id of [a, b]) if (id) expect(eliminated.has(id)).toBe(false);
      }
    }
    const ready = state.matches.filter((m) => m.state === "ready");
    if (ready.length === 0) return results;
    for (const m of ready) {
      results.push({ match: ref(m.round, m.number), winnerId: picker(m) });
    }
  }
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Permutation déterministe (pas de Math.random dans les tests non plus). */
function shuffled<T>(list: readonly T[], step: number): T[] {
  let s = step;
  while (gcd(s, list.length) !== 1) s++;
  return list.map((_, i) => list[(i * s) % list.length]!);
}

/** Origine lisible d'un emplacement : « 3 » (seed), « exempt », « V2.1 », « P1.4 », « GF8.1 ». */
const source = (slot: DoubleEliminationSlot): string => {
  if (slot.isBye) return "exempt";
  if (!slot.from) return String(slot.seed);
  const at = `${slot.from.round}.${slot.from.number}`;
  if (slot.fromResult === "winner") return `V${at}`;
  if (slot.fromResult === "loser") return `P${at}`;
  return `GF${at}`;
};

/** Structure lisible : « L4.1 P1.1-P1.2 » (W gagnants, L perdants, G grande finale). */
const describeBracket = (bracket: DoubleEliminationBracket): string[] =>
  bracket.matches.map(
    (m) =>
      `${{ winners: "W", losers: "L", grand_final: "G" }[m.bracket]}${m.round}.${m.number} ` +
      m.slots.map(source).join("-"),
  );

const find = <T extends DoubleEliminationMatch>(matches: T[], round: number, number = 1): T =>
  matches.find((m) => m.round === round && m.number === number)!;

const errorCode = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return error instanceof BracketError ? error.code : "autre";
  }
  return undefined;
};

describe("élimination double de 2 à 64 participants", () => {
  for (let n = 2; n <= 64; n++) {
    it(`${n} participants`, () => {
      const bracket = buildDoubleBracket(players(n));
      const size = bracketSize(n);
      const k = Math.log2(size);

      // Structure : 2(k − 1) tours de perdants, numéros de tour propres à chaque bracket.
      expect(bracket.winnersRoundCount).toBe(k);
      expect(bracket.losersRoundCount).toBe(2 * (k - 1));
      const losersRounds = new Set(
        bracket.matches.filter((m) => m.bracket === "losers").map((m) => m.bracketRound),
      );
      expect(losersRounds.size).toBe(2 * (k - 1));
      const roundsBySide = new Map<number, string>();
      for (const m of bracket.matches) {
        expect(roundsBySide.get(m.round) ?? m.bracket).toBe(m.bracket);
        roundsBySide.set(m.round, m.bracket);
      }
      const keys = bracket.matches.map((m) => `${m.round}:${m.number}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(bracket.matches.filter((m) => !m.isBye)).toHaveLength(2 * n - 1); // reset compris
      for (const m of bracket.matches) {
        expect(m.slots[0].isBye && m.slots[1].isBye).toBe(false);
      }

      // Déterminisme.
      expect(buildDoubleBracket(players(n))).toEqual(bracket);

      // La meilleure tête de série gagne toujours : 2n − 2 matchs, pas de reset.
      const results = simulate(bracket, bestSeed);
      expect(results).toHaveLength(2 * n - 2);
      const state = applyDoubleResults(bracket, results);
      expect(state.championId).toBe("p1");
      expect(state.playable).toEqual([]);
      expect(state.invalidated).toEqual([]);
      expect(state.matches.every((m) => ["done", "bye", "skipped"].includes(m.state))).toBe(true);
      expect(find(state.matches, bracket.reset!.round).state).toBe("skipped");
      for (const s of state.standings) {
        expect(s.losses).toBe(s.participantId === "p1" ? 0 : 2);
        expect(s.eliminated).toBe(s.participantId !== "p1");
      }
      expect(applyDoubleResults(bracket, shuffled(results, 7))).toEqual(state);

      // Le champion des perdants gagne la grande finale puis le reset : 2n − 1 matchs.
      const withReset = simulate(bracket, losersChampionWins);
      expect(withReset).toHaveLength(2 * n - 1);
      const resetState = applyDoubleResults(bracket, withReset);
      expect(resetState.championId).toBe("p2");
      for (const s of resetState.standings) {
        expect(s.losses).toBe(s.participantId === "p2" ? 1 : 2);
        expect(s.eliminated).toBe(s.participantId !== "p2");
      }

      // Sans reset : une seule grande finale, le champion des gagnants sort avec 1 défaite.
      const single = buildDoubleBracket(players(n), noReset);
      expect(single.reset).toBeNull();
      expect(single.matches.filter((m) => m.bracket === "grand_final")).toHaveLength(1);
      const singleResults = simulate(single, losersChampionWins);
      expect(singleResults).toHaveLength(2 * n - 2);
      const singleState = applyDoubleResults(single, singleResults);
      expect(singleState.championId).toBe("p2");
      expect(singleState.standings.find((s) => s.participantId === "p1")).toMatchObject({
        losses: 1,
        eliminated: true,
      });
    });
  }
});

describe("exempts", () => {
  // Exempts du bracket des gagnants (taille − n), du tour 1 des perdants (une seule source réelle),
  // matchs du tour 1 des perdants non générés (aucune source) = exempts au tour 2 des perdants.
  it.each([
    [3, 1, 1, 0],
    [5, 3, 1, 1],
    [6, 2, 2, 0],
    [7, 1, 1, 0],
    [9, 7, 1, 3],
    [10, 6, 2, 2],
    [11, 5, 3, 1],
    [13, 3, 3, 0],
    [17, 15, 1, 7],
    [33, 31, 1, 15],
  ])(
    "%i participants : %i exempts gagnants, %i au tour 1 perdants, %i matchs vides",
    (n, wb, l1, empty) => {
      const bracket = buildDoubleBracket(players(n));
      const k = bracket.winnersRoundCount;
      const byes = (side: string, bracketRound: number) =>
        bracket.matches.filter(
          (m) => m.bracket === side && m.bracketRound === bracketRound && m.isBye,
        );
      expect(byes("winners", 1)).toHaveLength(wb);
      expect(byes("losers", 1)).toHaveLength(l1);
      expect(byes("losers", 2)).toHaveLength(empty);
      expect(bracket.matches.filter((m) => m.bracket === "losers")).toHaveLength(
        bracket.size - 2 - empty,
      );
      // Aucun exempt hors des deux premiers tours des perdants et du tour 1 des gagnants.
      expect(
        bracket.matches.filter(
          (m) =>
            m.isBye && !(m.bracketRound === 1 || (m.bracket === "losers" && m.bracketRound === 2)),
        ),
      ).toEqual([]);
      // Pas d'exempt contre exempt ; jamais de match généré sans participant.
      for (const m of bracket.matches)
        expect(m.slots.filter((s) => s.isBye).length).toBeLessThan(2);
      expect(bracket.matches.filter((m) => m.round === k + 1)).toHaveLength(
        bracket.size / 4 - empty,
      );

      // Les passages automatiques remontent jusqu'à la grande finale, avec 2n − 2 matchs joués.
      const results = simulate(bracket, bestSeed);
      expect(results).toHaveLength(2 * n - 2);
      const state = applyDoubleResults(bracket, results);
      const final = find(state.matches, bracket.grandFinal.round);
      expect(final.slots.map((s) => s.participantId)).toEqual(["p1", "p2"]);
      expect(state.championId).toBe("p1");
      for (const m of state.matches.filter((m) => m.isBye)) {
        expect(m.state).toBe("bye");
        expect(m.winnerId).not.toBeNull();
      }
    },
  );

  it("un exempt des perdants fait avancer d'office le perdant dès son résultat", () => {
    const bracket = buildDoubleBracket(players(5));
    // Tour 1 perdants (round 4) : match 1 = exempt (perdant de 4-5), match 2 non généré.
    expect(bracket.matches.some((m) => m.round === 4 && m.number === 2)).toBe(false);
    const state = applyDoubleResults(bracket, [win(1, 2, "p4")]);
    expect(find(state.matches, 4, 1)).toMatchObject({ state: "bye", winnerId: "p5" });
    expect(find(state.matches, 5, 1).slots[0].participantId).toBe("p5");
    // Tour 2 perdants, match 2 : exempt pour celui qui descend du match 1 du tour 2 des gagnants.
    expect(find(state.matches, 5, 2).isBye).toBe(true);
    const after = applyDoubleResults(bracket, [win(1, 2, "p4"), win(2, 1, "p1")]);
    expect(find(after.matches, 5, 2)).toMatchObject({ state: "bye", winnerId: "p4" });
    expect(find(after.matches, 6, 1).slots[1].participantId).toBe("p4");
  });
});

describe("structure écrite à la main", () => {
  it("2 participants : le perdant rejoue en grande finale", () => {
    const bracket = buildDoubleBracket(players(2));
    expect(bracket.losersRoundCount).toBe(0);
    expect(describeBracket(bracket)).toEqual(["W1.1 1-2", "G2.1 V1.1-P1.1", "G3.1 GF2.1-GF2.1"]);
    expect(bracket.matches[0]).toMatchObject({
      winnerNext: { round: 2, number: 1, slot: 0 },
      loserNext: { round: 2, number: 1, slot: 1 },
    });
    const state = applyDoubleResults(bracket, [win(1, 1, "p1"), win(2, 1, "p2")]);
    expect(state.playable).toEqual([ref(3, 1)]);
    const done = applyDoubleResults(bracket, [win(1, 1, "p1"), win(2, 1, "p2"), win(3, 1, "p1")]);
    expect(done.championId).toBe("p1");
    expect(done.standings.map((s) => s.losses)).toEqual([1, 2]);
  });

  it("3 participants : exempt au tour 1 des perdants", () => {
    const bracket = buildDoubleBracket(players(3));
    expect(describeBracket(bracket)).toEqual([
      "W1.1 1-exempt",
      "W1.2 2-3",
      "W2.1 V1.1-V1.2",
      "L3.1 exempt-P1.2",
      "L4.1 V3.1-P2.1",
      "G5.1 V2.1-V4.1",
      "G6.1 GF5.1-GF5.1",
    ]);
    expect(find(bracket.matches, 1, 1).loserNext).toBeNull();
    expect(find(bracket.matches, 3).isBye).toBe(true);
  });

  it("4 participants", () => {
    expect(describeBracket(buildDoubleBracket(players(4)))).toEqual([
      "W1.1 1-4",
      "W1.2 2-3",
      "W2.1 V1.1-V1.2",
      "L3.1 P1.1-P1.2",
      "L4.1 V3.1-P2.1",
      "G5.1 V2.1-V4.1",
      "G6.1 GF5.1-GF5.1",
    ]);
  });

  it("8 participants : descentes inversées au tour 2 des perdants", () => {
    const bracket = buildDoubleBracket(players(8));
    expect(describeBracket(bracket)).toEqual([
      "W1.1 1-8",
      "W1.2 4-5",
      "W1.3 2-7",
      "W1.4 3-6",
      "W2.1 V1.1-V1.2",
      "W2.2 V1.3-V1.4",
      "W3.1 V2.1-V2.2",
      "L4.1 P1.1-P1.2",
      "L4.2 P1.3-P1.4",
      "L5.1 V4.1-P2.2",
      "L5.2 V4.2-P2.1",
      "L6.1 V5.1-V5.2",
      "L7.1 V6.1-P3.1",
      "G8.1 V3.1-V7.1",
      "G9.1 GF8.1-GF8.1",
    ]);
    const loserNext = (round: number, number: number) =>
      find(bracket.matches, round, number).loserNext;
    expect(loserNext(1, 3)).toEqual({ round: 4, number: 2, slot: 0 });
    expect(loserNext(2, 1)).toEqual({ round: 5, number: 2, slot: 1 });
    expect(loserNext(3, 1)).toEqual({ round: 7, number: 1, slot: 1 });
    expect(loserNext(4, 1)).toBeNull();
    expect(find(bracket.matches, 5, 2).winnerNext).toEqual({ round: 6, number: 1, slot: 1 });
    expect(find(bracket.matches, 7).winnerNext).toEqual({ round: 8, number: 1, slot: 1 });
  });

  it("16 participants : demi-rotation pour les perdants du tour 3 des gagnants", () => {
    const bracket = buildDoubleBracket(players(16));
    // Tour 3 des gagnants (2 matchs) → tour 4 des perdants (round 8) : 1 → 2, 2 → 1.
    expect(find(bracket.matches, 3, 1).loserNext).toEqual({ round: 8, number: 2, slot: 1 });
    expect(find(bracket.matches, 3, 2).loserNext).toEqual({ round: 8, number: 1, slot: 1 });
    // Tour 2 des gagnants (4 matchs) → tour 2 des perdants (round 6), inversé.
    expect([1, 2, 3, 4].map((n) => find(bracket.matches, 2, n).loserNext!.number)).toEqual([
      4, 3, 2, 1,
    ]);
  });
});

describe("ordre des descentes", () => {
  /** Matchs du tour 1 des gagnants dont peuvent venir les participants d'un emplacement. */
  function origins(bracket: DoubleEliminationBracket, slot: DoubleEliminationSlot): Set<number> {
    if (!slot.from) return new Set();
    const from = find(bracket.matches, slot.from.round, slot.from.number);
    if (from.bracket === "winners") {
      const span = 2 ** (from.round - 1);
      return new Set(Array.from({ length: span }, (_, i) => (from.number - 1) * span + i + 1));
    }
    return new Set([...origins(bracket, from.slots[0]), ...origins(bracket, from.slots[1])]);
  }

  it.each([16, 32, 64])(
    "%i places : aux deux premiers tours de descente (≥ 4 matchs), aucune revanche possible",
    (n) => {
      const bracket = buildDoubleBracket(players(n));
      for (const wbRound of [2, 3]) {
        const count = n / 2 ** wbRound;
        if (count < 4) continue;
        const drops = bracket.matches.filter(
          (m) => m.bracket === "losers" && m.bracketRound === 2 * (wbRound - 1),
        );
        expect(drops).toHaveLength(count);
        for (const m of drops) {
          const survivor = origins(bracket, m.slots[0]);
          const dropper = origins(bracket, m.slots[1]);
          expect([...dropper].filter((x) => survivor.has(x))).toEqual([]);
        }
      }
    },
  );
});

describe("seeding et erreurs à la génération", () => {
  it("accepte des participants sans tête de série (ordre d'entrée)", () => {
    const list: Participant[] = [
      { id: "a", name: "A", seed: null },
      { id: "b", name: "B", seed: 3 },
      { id: "c", name: "C", seed: null },
    ];
    const bracket = buildDoubleBracket(list);
    expect(bracket.seeds).toEqual([
      { participantId: "b", seed: 1 },
      { participantId: "a", seed: 2 },
      { participantId: "c", seed: 3 },
    ]);
    const state = applyDoubleResults(bracket, simulate(bracket, bestSeed));
    expect(state.championId).toBe("b");
  });

  it("utilise le reset par défaut", () => {
    expect(DEFAULT_DOUBLE_ELIMINATION_SETTINGS).toEqual({ grandFinalReset: true });
    expect(buildDoubleBracket(players(4)).reset).toEqual(ref(6, 1));
  });

  it("refuse moins de 2 participants", () => {
    expect(errorCode(() => buildDoubleBracket(players(1)))).toBe("too_few_participants");
    expect(errorCode(() => buildDoubleBracket([]))).toBe("too_few_participants");
  });

  it("refuse un identifiant en double", () => {
    const list = players(3);
    list[2]!.id = "p1";
    expect(errorCode(() => buildDoubleBracket(list))).toBe("duplicate_participant");
  });

  it("ne modifie pas les entrées et ne dépend pas de l'ordre de la liste", () => {
    const list = players(6);
    const before = structuredClone(list);
    const bracket = buildDoubleBracket(list);
    expect(list).toEqual(before);
    expect(buildDoubleBracket([...list].reverse())).toEqual(bracket);
  });
});

describe("applyDoubleResults", () => {
  const bracket = buildDoubleBracket(players(8));
  // Tour 1 : les meilleures têtes de série gagnent ; perdants : p8, p5, p7, p6.
  const round1 = [win(1, 1, "p1"), win(1, 2, "p4"), win(1, 3, "p2"), win(1, 4, "p3")];

  it("sans résultat, seul le tour 1 des gagnants est jouable", () => {
    const state = applyDoubleResults(bracket, []);
    expect(state.playable).toEqual([ref(1, 1), ref(1, 2), ref(1, 3), ref(1, 4)]);
    expect(state.championId).toBeNull();
    expect(state.standings.every((s) => s.losses === 0 && !s.eliminated)).toBe(true);
  });

  it("place les vainqueurs et les perdants", () => {
    const state = applyDoubleResults(bracket, round1);
    expect(find(state.matches, 4, 1).slots.map((s) => s.participantId)).toEqual(["p8", "p5"]);
    expect(find(state.matches, 4, 2).slots.map((s) => s.participantId)).toEqual(["p7", "p6"]);
    expect(find(state.matches, 1, 2)).toMatchObject({ winnerId: "p4", loserId: "p5" });
    expect(state.playable).toEqual([ref(2, 1), ref(2, 2), ref(4, 1), ref(4, 2)]);
  });

  it("élimine après la seconde défaite", () => {
    const state = applyDoubleResults(bracket, [...round1, win(4, 1, "p5")]);
    expect(state.standings.find((s) => s.participantId === "p8")).toMatchObject({
      losses: 2,
      eliminated: true,
    });
    expect(state.standings.find((s) => s.participantId === "p5")).toMatchObject({
      losses: 1,
      eliminated: false,
    });
  });

  it("ne dépend pas de l'ordre des résultats et ne modifie pas ses entrées", () => {
    const all = simulate(bracket, losersChampionWins);
    const before = structuredClone(bracket);
    const resultsBefore = structuredClone(all);
    const expected = applyDoubleResults(bracket, all);
    expect(applyDoubleResults(bracket, [...all].reverse())).toEqual(expected);
    expect(applyDoubleResults(bracket, shuffled(all, 5))).toEqual(expected);
    expect(bracket).toEqual(before);
    expect(all).toEqual(resultsBefore);
  });

  describe("résultats refusés", () => {
    const expectError = (
      b: DoubleEliminationBracket,
      results: MatchResult[],
      code: string,
      message: RegExp,
    ) => {
      expect(errorCode(() => applyDoubleResults(b, results))).toBe(code);
      expect(() => applyDoubleResults(b, results)).toThrow(message);
    };

    it("match inconnu", () => {
      expectError(bracket, [win(10, 1, "p1")], "unknown_match", /match 1 du tour 10 n'existe pas/);
      expectError(bracket, [win(4, 3, "p1")], "unknown_match", /n'existe pas/);
    });

    it("match des perdants non généré (aucun participant)", () => {
      expectError(
        buildDoubleBracket(players(5)),
        [win(4, 2, "p1")],
        "unknown_match",
        /n'existe pas/,
      );
    });

    it("reset alors que l'étape n'en prévoit pas", () => {
      const single = buildDoubleBracket(players(8), noReset);
      expectError(single, [win(9, 1, "p1")], "unknown_match", /n'existe pas/);
    });

    it("exempt du bracket des gagnants ou des perdants", () => {
      const withByes = buildDoubleBracket(players(3));
      expectError(withByes, [win(1, 1, "p1")], "bye_match", /bracket des gagnants\) est un exempt/);
      expectError(withByes, [win(3, 1, "p3")], "bye_match", /bracket des perdants\) est un exempt/);
    });

    it("deux résultats pour le même match", () => {
      expectError(
        bracket,
        [win(1, 1, "p1"), win(1, 1, "p8")],
        "duplicate_result",
        /deux résultats/,
      );
    });

    it("vainqueur étranger au tournoi", () => {
      expectError(bracket, [win(1, 1, "inconnu")], "unknown_winner", /ne participe pas/);
    });

    it("match dont un emplacement est encore vide", () => {
      const state = applyDoubleResults(bracket, [win(1, 1, "p1"), win(4, 1, "p8")]);
      expect(state.invalidated).toEqual([
        {
          result: win(4, 1, "p8"),
          code: "slot_empty",
          message:
            "Résultat ignoré : le match 1 du tour 4 (bracket des perdants) attend encore un participant.",
        },
      ]);
    });

    it("vainqueur qui n'est pas dans le match", () => {
      const state = applyDoubleResults(bracket, [...round1, win(4, 1, "p7")]);
      expect(state.invalidated.map((i) => i.code)).toEqual(["winner_not_in_match"]);
      expect(state.invalidated[0]!.message).toMatch(/« p7 » ne joue pas le match 1 du tour 4/);
      expect(state.playable).toContainEqual(ref(4, 1));
    });

    it("reset avant la grande finale", () => {
      const results = simulate(bracket, bestSeed).filter((r) => r.match.round !== 8);
      const state = applyDoubleResults(bracket, [...results, win(9, 1, "p1")]);
      expect(state.invalidated.map((i) => i.code)).toEqual(["slot_empty"]);
      expect(state.playable).toEqual([ref(8, 1)]);
    });

    it("reset non déclenché (le champion des gagnants a gagné la grande finale)", () => {
      const results = simulate(bracket, bestSeed);
      const state = applyDoubleResults(bracket, [...results, win(9, 1, "p2")]);
      expect(state.invalidated).toEqual([
        {
          result: win(9, 1, "p2"),
          code: "reset_not_needed",
          message:
            "Résultat ignoré : le match 1 du tour 9 (reset de la grande finale) n'a pas lieu, le champion du bracket des gagnants a remporté la grande finale.",
        },
      ]);
      expect(state.championId).toBe("p1");
    });
  });

  describe("correction d'un résultat en cours de tournoi", () => {
    // p4 a battu p5 au tour 1 ; puis tour 1 des perdants (p5 bat p8, p6 bat p7), tour 2 des
    // gagnants (p1 bat p4, p2 bat p3) et p3 bat p5 au tour 2 des perdants.
    const played = [
      ...round1,
      win(4, 1, "p5"),
      win(4, 2, "p6"),
      win(2, 1, "p1"),
      win(2, 2, "p2"),
      win(5, 1, "p3"),
    ];
    // Correction : p5 a en fait battu p4 (un perdant devenu gagnant).
    const corrected = played.map((r) => (key(r) === "1:2" ? win(1, 2, "p5") : r));
    const state = applyDoubleResults(bracket, corrected);

    it("signale les résultats des perdants devenus invalides", () => {
      expect(state.invalidated).toEqual([
        expect.objectContaining({ result: win(4, 1, "p5"), code: "winner_not_in_match" }),
        expect.objectContaining({ result: win(5, 1, "p3"), code: "slot_empty" }),
      ]);
    });

    it("recalcule les deux brackets de façon cohérente", () => {
      expect(find(state.matches, 4, 1).slots.map((s) => s.participantId)).toEqual(["p8", "p4"]);
      expect(find(state.matches, 4, 1).state).toBe("ready");
      // p1 bat toujours le nouveau qualifié p5, qui descend au tour 2 des perdants (match 2).
      expect(find(state.matches, 2, 1)).toMatchObject({ winnerId: "p1", loserId: "p5" });
      expect(find(state.matches, 5, 2).slots.map((s) => s.participantId)).toEqual(["p6", "p5"]);
      expect(find(state.matches, 5, 1).slots.map((s) => s.participantId)).toEqual([null, "p3"]);
      expect(state.playable).toEqual([ref(3, 1), ref(4, 1), ref(5, 2)]);
      const losses = Object.fromEntries(state.standings.map((s) => [s.participantId, s.losses]));
      expect(losses).toMatchObject({ p4: 1, p5: 1, p8: 1, p3: 1 });
    });
  });

  it("corriger la grande finale annule le reset et le signale", () => {
    const played = simulate(bracket, losersChampionWins);
    expect(applyDoubleResults(bracket, played).championId).toBe("p2");
    const corrected = played.map((r) => (r.match.round === 8 ? win(8, 1, "p1") : r));
    const state = applyDoubleResults(bracket, corrected);
    expect(state.championId).toBe("p1");
    expect(find(state.matches, 9).state).toBe("skipped");
    expect(state.invalidated.map((i) => i.code)).toEqual(["reset_not_needed"]);
  });
});
