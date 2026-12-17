/**
 * Forfaits, doubles forfaits et disqualifications dans les arbres à élimination (#45).
 * Données fictives : équipes p1…pN, p1 = meilleure tête de série.
 */
import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  applyDoubleResults,
  buildDoubleBracket,
  type DoubleEliminationBracket,
  type DoubleEliminationState,
} from "./double-elimination.js";
import {
  applyResults,
  buildBracket,
  type EliminationResultInput,
  type SingleEliminationState,
} from "./single-elimination.js";

const teams = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Équipe ${i + 1}`, seed: i + 1 }));

const at = <M extends { round: number; number: number }>(
  state: { matches: M[] },
  round: number,
  number = 1,
): M => state.matches.find((m) => m.round === round && m.number === number)!;

/** Match où joue `id` à un tour donné (élimination simple). */
const matchOf = (state: SingleEliminationState, round: number, id: string) =>
  state.matches.find((m) => m.round === round && m.slots.some((s) => s.participantId === id))!;

describe("élimination simple : forfait", () => {
  it("forfait au premier tour : l'adversaire avance, le match est marqué forfait", () => {
    const bracket = buildBracket(teams(4));
    const r1 = bracket.matches.find((m) => m.round === 1 && m.number === 1)!;
    const [a, b] = r1.slots.map((s) => s.participantId!) as [string, string];
    const state = applyResults(bracket, [{ match: r1, winnerId: a, outcome: "forfeit" }]);
    expect(at(state, 1, 1)).toMatchObject({ state: "done", winnerId: a, outcome: "forfeit" });
    expect(at(state, 2).slots[0].participantId).toBe(a);
    expect(state.matches.flatMap((m) => m.slots).some((s) => s.participantId === b && s.from)).toBe(
      false,
    );
  });

  it("forfait au tour suivant (finale) : le vainqueur est champion", () => {
    const bracket = buildBracket(teams(4));
    const base = applyResults(bracket, [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, winnerId: "p2" },
    ]);
    expect(at(base, 2).state).toBe("ready");
    const state = applyResults(bracket, [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, winnerId: "p2" },
      { match: { round: 2, number: 1 }, winnerId: "p2", outcome: "forfeit" },
    ]);
    expect(state.championId).toBe("p2");
    expect(at(state, 2).outcome).toBe("forfeit");
  });

  it("double forfait : les deux sont éliminées, l'équipe du match suivant avance d'office", () => {
    const bracket = buildBracket(teams(4));
    const state = applyResults(bracket, [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, outcome: "double_forfeit" },
    ]);
    expect(at(state, 1, 2)).toMatchObject({
      state: "done",
      winnerId: null,
      outcome: "double_forfeit",
    });
    expect(at(state, 2)).toMatchObject({ state: "done", winnerId: "p1", outcome: "walkover" });
    expect(at(state, 2).slots[1]).toMatchObject({ participantId: null, isVoid: true });
    expect(state.championId).toBe("p1");
  });

  it("double forfait des deux côtés : la finale n'a pas de vainqueur", () => {
    const state = applyResults(buildBracket(teams(4)), [
      { match: { round: 1, number: 1 }, outcome: "double_forfeit" },
      { match: { round: 1, number: 2 }, outcome: "double_forfeit" },
    ]);
    expect(at(state, 2)).toMatchObject({
      state: "done",
      winnerId: null,
      outcome: "double_forfeit",
    });
    expect(state.championId).toBeNull();
  });
});

describe("élimination simple : disqualification (CONSERVER)", () => {
  it("disqualification avant son prochain match : victoires d'office en chaîne", () => {
    const bracket = buildBracket(teams(8));
    // p1 et p8 se rencontrent au tour 1 et sont disqualifiés tous les deux
    const disqualified = new Set(["p1", "p8"]);
    const before = applyResults(bracket, [], { disqualified });
    const first = matchOf(before, 1, "p1");
    expect(first).toMatchObject({ state: "done", winnerId: null, outcome: "double_forfeit" });
    // L'adversaire du tour 2 n'est pas encore connu : le match attend
    const semi = at(before, 2, Math.ceil(first.number / 2));
    expect(semi.state).toBe("pending");

    // Le match voisin se joue : son vainqueur gagne d'office le tour 2
    const neighbour = at(before, 1, first.number % 2 === 1 ? first.number + 1 : first.number - 1);
    const winner = neighbour.slots[0].participantId!;
    const after = applyResults(bracket, [{ match: neighbour, winnerId: winner }], { disqualified });
    expect(at(after, 2, semi.number)).toMatchObject({
      state: "done",
      winnerId: winner,
      outcome: "walkover",
    });
    expect(after.playable).not.toContainEqual({ round: 2, number: semi.number });
  });

  it("disqualification d'une équipe dont l'adversaire n'est pas encore connu", () => {
    const bracket = buildBracket(teams(4));
    const played = [{ match: { round: 1, number: 1 }, winnerId: "p1" }];
    const state = applyResults(bracket, played, { disqualified: new Set(["p1"]) });
    expect(at(state, 2).state).toBe("pending");
    const done = applyResults(
      bracket,
      [...played, { match: { round: 1, number: 2 }, winnerId: "p3" }],
      { disqualified: new Set(["p1"]) },
    );
    expect(at(done, 2)).toMatchObject({ winnerId: "p3", outcome: "walkover" });
    expect(done.championId).toBe("p3");
  });

  it("un match déjà joué par le disqualifié est conservé", () => {
    const bracket = buildBracket(teams(4));
    const state = applyResults(bracket, [{ match: { round: 1, number: 1 }, winnerId: "p1" }], {
      disqualified: new Set(["p1"]),
    });
    expect(at(state, 1, 1)).toMatchObject({ state: "done", winnerId: "p1" });
    expect(at(state, 1, 1).outcome).toBeUndefined();
  });

  it.each([4, 8, 16])("tableau de %i : le disqualifié perd d'office au premier tour", (n) => {
    const bracket = buildBracket(teams(n));
    const state = applyResults(bracket, [], { disqualified: new Set([`p${n}`]) });
    expect(matchOf(state, 1, "p1")).toMatchObject({ winnerId: "p1", outcome: "walkover" });
    expect(state.playable).toHaveLength(n / 2 - 1);
  });

  it("avec exempts : les exempts sont inchangés, le disqualifié exempté perd au tour 2", () => {
    const bracket = buildBracket(teams(6));
    const plain = applyResults(bracket, []);
    const state = applyResults(bracket, [], { disqualified: new Set(["p1"]) });
    const byes = (s: SingleEliminationState) => s.matches.filter((m) => m.isBye);
    expect(byes(state)).toEqual(byes(plain));
    const r2 = matchOf(state, 2, "p1");
    expect(r2.state).toBe("pending");
    const r1 = at(state, 1, r2.slots[1].from!.number);
    const winner = r1.slots[0].participantId!;
    const after = applyResults(bracket, [{ match: r1, winnerId: winner }], {
      disqualified: new Set(["p1"]),
    });
    expect(at(after, 2, r2.number)).toMatchObject({ winnerId: winner, outcome: "walkover" });
  });

  it("un résultat d'un match décidé d'office est écarté (signalé, jamais en silence)", () => {
    const bracket = buildBracket(teams(4));
    const results: EliminationResultInput[] = [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, winnerId: "p2" },
      { match: { round: 2, number: 1 }, winnerId: "p2" },
    ];
    const corrected: EliminationResultInput[] = [
      results[0]!,
      { match: { round: 1, number: 2 }, outcome: "double_forfeit" },
      results[2]!,
    ];
    const state = applyResults(bracket, corrected);
    expect(state.invalidated).toEqual([
      expect.objectContaining({ code: "decided_by_walkover", result: results[2] }),
    ]);
    expect(state.championId).toBe("p1");
  });
});

/** Arbre double à 4 : vainqueurs des matchs en jouant les meilleures têtes de série. */
function doubleFour(reset = true): DoubleEliminationBracket {
  return buildDoubleBracket(teams(4), { grandFinalReset: reset });
}

const side = (state: DoubleEliminationState, bracket: string, bracketRound: number, n = 1) =>
  state.matches.filter((m) => m.bracket === bracket && m.bracketRound === bracketRound)[n - 1]!;

describe("élimination double", () => {
  it("forfait chez les gagnants : l'équipe forfait descend chez les perdants", () => {
    const bracket = doubleFour();
    const wb = bracket.matches.find((m) => m.bracket === "winners" && m.round === 1)!;
    const [a, b] = wb.slots.map((s) => s.participantId!) as [string, string];
    const state = applyDoubleResults(bracket, [{ match: wb, winnerId: a, outcome: "forfeit" }]);
    const lb = side(state, "losers", 1);
    expect(lb.slots.map((s) => s.participantId)).toContain(b);
    expect(state.standings.find((s) => s.participantId === b)).toMatchObject({
      losses: 1,
      eliminated: false,
    });
  });

  it("forfait chez les perdants : l'équipe forfait est éliminée", () => {
    const bracket = doubleFour();
    const base: EliminationResultInput[] = [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, winnerId: "p2" },
    ];
    const lb = side(applyDoubleResults(bracket, base), "losers", 1);
    const [x, y] = lb.slots.map((s) => s.participantId!) as [string, string];
    const state = applyDoubleResults(bracket, [
      ...base,
      { match: lb, winnerId: x, outcome: "forfeit" },
    ]);
    expect(state.standings.find((s) => s.participantId === y)).toMatchObject({
      losses: 2,
      eliminated: true,
    });
    expect(side(state, "losers", 2).slots[0].participantId).toBe(x);
  });

  it("disqualification : éliminée des deux arbres, victoires d'office des deux côtés", () => {
    const bracket = doubleFour();
    const state = applyDoubleResults(
      bracket,
      [{ match: { round: 1, number: 1 }, winnerId: "p1" }],
      { disqualified: new Set(["p2"]) },
    );
    const wb2 = bracket.matches.find(
      (m) => m.bracket === "winners" && m.number === 2 && m.round === 1,
    )!;
    const other = wb2.slots.map((s) => s.participantId).find((id) => id !== "p2")!;
    expect(at(state, 1, 2)).toMatchObject({ winnerId: other, outcome: "walkover" });
    // p2 descend mais ne joue pas : l'autre perdant gagne d'office chez les perdants
    const lb = side(state, "losers", 1);
    expect(lb).toMatchObject({ state: "done", outcome: "walkover", winnerId: "p4" });
    expect(lb.loserId).toBe("p2");
    expect(state.standings.find((s) => s.participantId === "p2")).toMatchObject({
      eliminated: true,
      disqualified: true,
    });
  });

  it("disqualification après une défaite chez les gagnants : elle ne joue pas chez les perdants", () => {
    const bracket = doubleFour();
    const state = applyDoubleResults(
      bracket,
      [
        { match: { round: 1, number: 1 }, winnerId: "p1" },
        { match: { round: 1, number: 2 }, winnerId: "p2" },
      ],
      { disqualified: new Set(["p4"]) },
    );
    const lb = side(state, "losers", 1);
    expect(lb).toMatchObject({ state: "done", outcome: "walkover", winnerId: "p3" });
  });

  it("double forfait chez les gagnants : la mieux classée avance, l'autre descend", () => {
    const bracket = doubleFour();
    const state = applyDoubleResults(bracket, [
      { match: { round: 1, number: 2 }, outcome: "double_forfeit" },
    ]);
    expect(at(state, 1, 2)).toMatchObject({
      winnerId: "p2",
      loserId: "p3",
      outcome: "double_forfeit",
    });
    expect(side(state, "losers", 1).slots.map((s) => s.participantId)).toContain("p3");
  });

  it("double forfait chez les perdants : la mieux classée avance, l'autre est éliminée", () => {
    const bracket = doubleFour();
    const base: EliminationResultInput[] = [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, winnerId: "p2" },
    ];
    const lb = side(applyDoubleResults(bracket, base), "losers", 1);
    const state = applyDoubleResults(bracket, [...base, { match: lb, outcome: "double_forfeit" }]);
    expect(side(state, "losers", 1)).toMatchObject({ winnerId: "p3", loserId: "p4" });
    expect(state.standings.find((s) => s.participantId === "p4")?.eliminated).toBe(true);
  });

  /** Joue l'arbre à 4 jusqu'à la grande finale : p1 champion des gagnants, p2 des perdants. */
  function toGrandFinal(bracket: DoubleEliminationBracket): EliminationResultInput[] {
    const results: EliminationResultInput[] = [
      { match: { round: 1, number: 1 }, winnerId: "p1" },
      { match: { round: 1, number: 2 }, winnerId: "p2" },
      { match: { round: 2, number: 1 }, winnerId: "p1" },
    ];
    let state = applyDoubleResults(bracket, results);
    for (const bracketRound of [1, 2]) {
      const lb = side(state, "losers", bracketRound);
      const winner = lb.slots.map((s) => s.participantId!).sort()[0]!;
      results.push({ match: lb, winnerId: winner });
      state = applyDoubleResults(bracket, results);
    }
    expect(at(state, bracket.grandFinal.round).slots.map((s) => s.participantId)).toEqual([
      "p1",
      "p2",
    ]);
    return results;
  }

  it("grande finale : forfait du champion des perdants, pas de reset", () => {
    const bracket = doubleFour();
    const results = toGrandFinal(bracket);
    const state = applyDoubleResults(bracket, [
      ...results,
      { match: bracket.grandFinal, winnerId: "p1", outcome: "forfeit" },
    ]);
    expect(state.championId).toBe("p1");
    expect(at(state, bracket.reset!.round).state).toBe("skipped");
  });

  it("grande finale : forfait du champion des gagnants, le reset se joue", () => {
    const bracket = doubleFour();
    const state = applyDoubleResults(bracket, [
      ...toGrandFinal(bracket),
      { match: bracket.grandFinal, winnerId: "p2", outcome: "forfeit" },
    ]);
    expect(state.championId).toBeNull();
    expect(at(state, bracket.reset!.round).state).toBe("ready");
  });

  it("disqualification avant la grande finale : l'autre est championne, avec ou sans reset", () => {
    for (const reset of [true, false]) {
      const bracket = doubleFour(reset);
      const state = applyDoubleResults(bracket, toGrandFinal(bracket), {
        disqualified: new Set(["p1"]),
      });
      expect(state.championId).toBe("p2");
      expect(at(state, bracket.grandFinal.round).outcome).toBe("walkover");
    }
  });

  it("disqualification entre la grande finale et le reset : reset gagné d'office", () => {
    const bracket = doubleFour();
    const results = [...toGrandFinal(bracket), { match: bracket.grandFinal, winnerId: "p2" }];
    const state = applyDoubleResults(bracket, results, { disqualified: new Set(["p2"]) });
    expect(at(state, bracket.reset!.round)).toMatchObject({ winnerId: "p1", outcome: "walkover" });
    expect(state.championId).toBe("p1");
  });

  it("exempts inchangés par une disqualification : mêmes matchs, toujours exempts", () => {
    const bracket = buildDoubleBracket(teams(6));
    const byes = (s: DoubleEliminationState) =>
      s.matches.filter((m) => m.isBye).map((m) => [m.round, m.number, m.state]);
    const state = applyDoubleResults(bracket, [], { disqualified: new Set(["p6"]) });
    expect(byes(state)).toEqual(byes(applyDoubleResults(bracket, [])));
    // p6 perd d'office chez les gagnants, passe l'exempt des perdants puis y perd d'office
    expect(state.standings.find((s) => s.participantId === "p6")?.eliminated).toBe(true);
    const lbMatches = state.matches.filter(
      (m) => m.bracket === "losers" && !m.isBye && m.slots.some((s) => s.participantId === "p6"),
    );
    expect(lbMatches.every((m) => m.outcome === "walkover" || m.state === "pending")).toBe(true);
  });
});

describe("propriétés", () => {
  const bracket = buildBracket(teams(8));
  const results: EliminationResultInput[] = [
    { match: { round: 1, number: 1 }, winnerId: "p1", outcome: "forfeit" },
    { match: { round: 1, number: 2 }, outcome: "double_forfeit" },
    { match: { round: 1, number: 3 }, winnerId: "p3" },
  ];
  const disqualified = new Set(["p3"]);

  it("même entrée, même sortie ; ordre des résultats sans effet", () => {
    const one = applyResults(bracket, results, { disqualified });
    expect(applyResults(bracket, results, { disqualified })).toEqual(one);
    expect(applyResults(bracket, [...results].reverse(), { disqualified })).toEqual(one);
  });

  it("entrées non mutées", () => {
    const copy = structuredClone({ bracket, results, d: [...disqualified] });
    applyResults(bracket, results, { disqualified });
    applyDoubleResults(buildDoubleBracket(teams(8)), results, { disqualified });
    expect({ bracket, results, d: [...disqualified] }).toEqual(copy);
  });

  it("sans option, l'arbre est celui d'avant #45 ; ensemble vide = aucune disqualification", () => {
    const played: EliminationResultInput[] = [{ match: { round: 1, number: 1 }, winnerId: "p1" }];
    expect(applyResults(bracket, played, { disqualified: new Set() })).toEqual(
      applyResults(bracket, played),
    );
  });
});
