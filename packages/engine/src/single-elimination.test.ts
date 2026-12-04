import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  applyResults,
  BracketError,
  bracketSize,
  buildBracket,
  seedOrder,
  type MatchRef,
  type MatchResult,
  type SingleEliminationBracket,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

/** Tour 1 sous forme lisible : « 1-8 », « 1-exempt »… (seeds effectifs). */
const firstRound = (bracket: SingleEliminationBracket): string[] =>
  bracket.matches
    .filter((m) => m.round === 1)
    .map((m) => m.slots.map((s) => (s.isBye ? "exempt" : String(s.seed))).join("-"));

/** Joue le tournoi en entier : la meilleure tête de série gagne toujours. */
function simulate(bracket: SingleEliminationBracket): MatchResult[] {
  const results: MatchResult[] = [];
  for (;;) {
    const state = applyResults(bracket, results);
    const ready = state.matches.filter((m) => m.state === "ready");
    if (ready.length === 0) return results;
    for (const m of ready) {
      const [a, b] = m.slots;
      const winner = (a.seed ?? Infinity) < (b.seed ?? Infinity) ? a : b;
      results.push({
        match: { round: m.round, number: m.number },
        winnerId: winner.participantId!,
      });
    }
  }
}

/** Tour auquel deux têtes de série peuvent se croiser au plus tôt. */
function meetingRound(bracket: SingleEliminationBracket, seedA: number, seedB: number): number {
  const numberOf = (seed: number): number =>
    bracket.matches.find((m) => m.round === 1 && m.slots.some((s) => s.seed === seed))!.number;
  let [a, b] = [numberOf(seedA), numberOf(seedB)];
  let round = 1;
  while (a !== b) {
    a = Math.ceil(a / 2);
    b = Math.ceil(b / 2);
    round++;
  }
  return round;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Permutation déterministe (pas de Math.random dans les tests non plus). */
function shuffled<T>(list: readonly T[], step: number): T[] {
  let s = step;
  while (gcd(s, list.length) !== 1) s++; // un pas premier avec la longueur visite tout
  return list.map((_, i) => list[(i * s) % list.length]!);
}

const ref = (round: number, number: number): MatchRef => ({ round, number });

describe("seedOrder", () => {
  it("place les têtes de série 1 et 2 dans des moitiés opposées", () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  it("refuse une taille qui n'est pas une puissance de 2", () => {
    expect(() => seedOrder(6)).toThrow(RangeError);
  });
});

describe("bracketSize", () => {
  it.each([
    [2, 2],
    [5, 8],
    [8, 8],
    [9, 16],
  ])("%i participants → arbre de %i", (n, size) => {
    expect(bracketSize(n)).toBe(size);
  });
});

describe("élimination simple de 2 à 64 participants", () => {
  for (let n = 2; n <= 64; n++) {
    it(`${n} participants`, () => {
      const bracket = buildBracket(players(n));
      const size = bracketSize(n);
      const r1 = bracket.matches.filter((m) => m.round === 1);

      expect(bracket.size).toBe(size);
      expect(bracket.roundCount).toBe(Math.ceil(Math.log2(n)));
      expect(bracket.matches).toHaveLength(size - 1);
      expect(bracket.matches.filter((m) => !m.isBye)).toHaveLength(n - 1);

      // Chaque participant exactement une fois au tour 1.
      const ids = r1
        .flatMap((m) => m.slots.map((s) => s.participantId))
        .filter((id) => id !== null);
      expect([...ids].sort()).toEqual(
        players(n)
          .map((p) => p.id)
          .sort(),
      );

      // Exempts : size - n, jamais deux dans le même match, au profit des seeds 1, 2, 3…
      const byes = r1.filter((m) => m.isBye);
      expect(byes).toHaveLength(size - n);
      expect(r1.some((m) => m.slots[0].isBye && m.slots[1].isBye)).toBe(false);
      const byeSeeds = byes.map((m) => m.slots.find((s) => !s.isBye)!.seed).sort((a, b) => a! - b!);
      expect(byeSeeds).toEqual(Array.from({ length: size - n }, (_, i) => i + 1));

      // Têtes de série 1 et 2 : seulement en finale.
      expect(meetingRound(bracket, 1, 2)).toBe(bracket.roundCount);

      // Déterminisme.
      expect(buildBracket(players(n))).toEqual(bracket);

      // Tournoi simulé : la tête de série 1 gagne, n - 1 résultats saisis.
      const results = simulate(bracket);
      expect(results).toHaveLength(n - 1);
      const state = applyResults(bracket, results);
      expect(state.championId).toBe("p1");
      expect(state.playable).toEqual([]);
      expect(state.invalidated).toEqual([]);
      expect(applyResults(bracket, shuffled(results, 7))).toEqual(state);
    });
  }
});

describe("structure du tour 1", () => {
  it.each([
    [2, ["1-2"]],
    [3, ["1-exempt", "2-3"]],
    [5, ["1-exempt", "4-5", "2-exempt", "3-exempt"]],
    [6, ["1-exempt", "4-5", "2-exempt", "3-6"]],
    [7, ["1-exempt", "4-5", "2-7", "3-6"]],
    [8, ["1-8", "4-5", "2-7", "3-6"]],
  ])("%i participants", (n, expected) => {
    expect(firstRound(buildBracket(players(n)))).toEqual(expected);
  });

  it("9 participants : un seul vrai match au tour 1, 8-9, sous la tête de série 1", () => {
    const r1 = firstRound(buildBracket(players(9)));
    expect(r1.filter((m) => !m.includes("exempt"))).toEqual(["8-9"]);
    expect(r1[0]).toBe("1-exempt");
    expect(r1[1]).toBe("8-9");
  });

  it.each([
    [16, 0],
    [17, 15],
    [33, 31],
    [64, 0],
  ])("%i participants : %i exempts", (n, byes) => {
    const bracket = buildBracket(players(n));
    expect(bracket.matches.filter((m) => m.round === 1 && m.isBye)).toHaveLength(byes);
  });

  it("64 participants : 1-64 puis 32-33", () => {
    expect(firstRound(buildBracket(players(64))).slice(0, 2)).toEqual(["1-64", "32-33"]);
  });

  it("place d'office au tour 2 le bénéficiaire d'un exempt", () => {
    const bracket = buildBracket(players(3));
    const final = bracket.matches.find((m) => m.round === 2)!;
    expect(final.slots[0]).toMatchObject({ participantId: "p1", seed: 1, from: ref(1, 1) });
    expect(final.slots[1]).toMatchObject({ participantId: null, from: ref(1, 2) });
    expect(applyResults(bracket, []).playable).toEqual([ref(1, 2)]);
  });

  it("relie chaque match au suivant", () => {
    const bracket = buildBracket(players(8));
    const next = (round: number, number: number) =>
      bracket.matches.find((m) => m.round === round && m.number === number)!.next;
    expect(next(1, 1)).toEqual({ round: 2, number: 1, slot: 0 });
    expect(next(1, 2)).toEqual({ round: 2, number: 1, slot: 1 });
    expect(next(1, 4)).toEqual({ round: 2, number: 2, slot: 1 });
    expect(next(3, 1)).toBeNull();
  });
});

describe("seeding", () => {
  it("prend les seeds manuels, puis l'ordre d'entrée pour les autres", () => {
    const list: Participant[] = [
      { id: "a", name: "A", seed: null },
      { id: "b", name: "B", seed: 5 },
      { id: "c", name: "C", seed: null },
      { id: "d", name: "D", seed: 2 },
    ];
    expect(buildBracket(list).seeds).toEqual([
      { participantId: "d", seed: 1 },
      { participantId: "b", seed: 2 },
      { participantId: "a", seed: 3 },
      { participantId: "c", seed: 4 },
    ]);
  });

  it("sans aucun seed, suit l'ordre d'entrée", () => {
    const list = players(4).map((p) => ({ ...p, seed: null }));
    expect(buildBracket(list).seeds.map((s) => s.participantId)).toEqual(["p1", "p2", "p3", "p4"]);
  });
});

describe("erreurs à la génération", () => {
  const code = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (error) {
      return error instanceof BracketError ? error.code : "autre";
    }
    return undefined;
  };

  it("refuse moins de 2 participants", () => {
    expect(code(() => buildBracket(players(1)))).toBe("too_few_participants");
    expect(code(() => buildBracket([]))).toBe("too_few_participants");
    expect(() => buildBracket(players(1))).toThrow(/au moins 2 participants/);
  });

  it("refuse un identifiant en double", () => {
    const list = players(3);
    list[2]!.id = "p1";
    expect(code(() => buildBracket(list))).toBe("duplicate_participant");
  });

  it("refuse deux têtes de série identiques", () => {
    const list = players(3);
    list[2]!.seed = 1;
    expect(code(() => buildBracket(list))).toBe("duplicate_seed");
    expect(() => buildBracket(list)).toThrow(/unique/);
  });

  it("refuse une tête de série qui n'est pas un entier ≥ 1", () => {
    const list = players(3);
    list[0]!.seed = 0;
    expect(code(() => buildBracket(list))).toBe("invalid_seed");
  });
});

describe("applyResults", () => {
  const bracket = buildBracket(players(8));
  const win = (round: number, number: number, winnerId: string): MatchResult => ({
    match: ref(round, number),
    winnerId,
  });
  const quarters = [win(1, 1, "p1"), win(1, 2, "p4"), win(1, 3, "p2"), win(1, 4, "p3")];

  it("sans résultat, seuls les matchs du tour 1 sont jouables", () => {
    const state = applyResults(bracket, []);
    expect(state.playable).toEqual([ref(1, 1), ref(1, 2), ref(1, 3), ref(1, 4)]);
    expect(state.matches.filter((m) => m.state === "pending")).toHaveLength(3);
    expect(state.championId).toBeNull();
  });

  it("place les vainqueurs dans les matchs suivants", () => {
    const state = applyResults(bracket, quarters);
    const semi1 = state.matches.find((m) => m.round === 2 && m.number === 1)!;
    expect(semi1.slots.map((s) => [s.participantId, s.seed])).toEqual([
      ["p1", 1],
      ["p4", 4],
    ]);
    expect(state.playable).toEqual([ref(2, 1), ref(2, 2)]);
  });

  it("ne dépend pas de l'ordre des résultats", () => {
    const all = [...quarters, win(2, 1, "p4"), win(2, 2, "p2"), win(3, 1, "p4")];
    const expected = applyResults(bracket, all);
    expect(expected.championId).toBe("p4");
    expect(applyResults(bracket, [...all].reverse())).toEqual(expected);
    expect(applyResults(bracket, shuffled(all, 3))).toEqual(expected);
  });

  it("ne modifie pas l'arbre reçu", () => {
    const before = structuredClone(bracket);
    applyResults(bracket, quarters);
    expect(bracket).toEqual(before);
  });

  describe("résultats refusés", () => {
    const expectError = (results: MatchResult[], code: string, message: RegExp) => {
      expect(() => applyResults(bracket, results)).toThrow(BracketError);
      expect(() => applyResults(bracket, results)).toThrow(message);
      try {
        applyResults(bracket, results);
      } catch (error) {
        expect((error as BracketError).code).toBe(code);
      }
    };

    it("match inconnu", () => {
      expectError([win(4, 1, "p1")], "unknown_match", /match 1 du tour 4 n'existe pas/);
      expectError([win(1, 5, "p1")], "unknown_match", /n'existe pas/);
    });

    it("match d'exempt", () => {
      const withByes = buildBracket(players(3));
      expect(() => applyResults(withByes, [win(1, 1, "p1")])).toThrow(/est un exempt/);
    });

    it("deux résultats pour le même match", () => {
      expectError([win(1, 1, "p1"), win(1, 1, "p8")], "duplicate_result", /deux résultats/);
    });

    it("vainqueur étranger au tournoi", () => {
      expectError([win(1, 1, "inconnu")], "unknown_winner", /ne participe pas/);
    });

    it("match dont un emplacement est encore vide", () => {
      const state = applyResults(bracket, [win(1, 1, "p1"), win(2, 1, "p1")]);
      expect(state.invalidated).toEqual([
        {
          result: win(2, 1, "p1"),
          code: "slot_empty",
          message: "Résultat ignoré : le match 1 du tour 2 attend encore un participant.",
        },
      ]);
      expect(state.matches.find((m) => m.round === 2 && m.number === 1)!.state).toBe("pending");
    });

    it("vainqueur qui n'est pas dans le match", () => {
      const state = applyResults(bracket, [win(1, 1, "p2")]);
      expect(state.invalidated.map((i) => i.code)).toEqual(["winner_not_in_match"]);
      expect(state.invalidated[0]!.message).toMatch(/« p2 » ne joue pas le match 1 du tour 1/);
      expect(state.playable).toContainEqual(ref(1, 1));
    });
  });

  describe("correction d'un résultat en cours de tournoi", () => {
    // p1 a gagné son quart, sa demie et la finale ; on corrige le quart : p8 l'a emporté.
    const played = [...quarters, win(2, 1, "p1"), win(2, 2, "p2"), win(3, 1, "p1")];
    const corrected = played.map((r) =>
      r.match.round === 1 && r.match.number === 1 ? win(1, 1, "p8") : r,
    );
    const state = applyResults(bracket, corrected);

    it("signale les résultats des tours suivants devenus invalides", () => {
      expect(state.invalidated).toEqual([
        expect.objectContaining({ result: win(2, 1, "p1"), code: "winner_not_in_match" }),
        expect.objectContaining({ result: win(3, 1, "p1"), code: "slot_empty" }),
      ]);
    });

    it("recalcule un arbre cohérent", () => {
      const semi1 = state.matches.find((m) => m.round === 2 && m.number === 1)!;
      expect(semi1.slots.map((s) => s.participantId)).toEqual(["p8", "p4"]);
      expect(semi1.state).toBe("ready");
      const final = state.matches.find((m) => m.round === 3)!;
      expect(final.slots.map((s) => s.participantId)).toEqual([null, "p2"]);
      expect(state.championId).toBeNull();
      expect(state.playable).toEqual([ref(2, 1)]);
    });

    it("garde un résultat aval toujours valable après la correction", () => {
      // p4 avait battu p1 en demie ; après correction, p4 bat p8 : le résultat reste valable.
      const results = [
        ...quarters.map((r) => (r.match.number === 1 ? win(1, 1, "p8") : r)),
        win(2, 1, "p4"),
      ];
      const after = applyResults(bracket, results);
      expect(after.invalidated).toEqual([]);
      expect(after.matches.find((m) => m.round === 2 && m.number === 1)!.winnerId).toBe("p4");
    });
  });
});
