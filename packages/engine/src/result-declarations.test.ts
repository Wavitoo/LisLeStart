import { describe, expect, it } from "vitest";
import {
  DeclarationError,
  normalizeDeclaredResult,
  reconcileDeclarations,
  type DeclarationInput,
  type DeclaredDuelGame,
  type ReconcileSpec,
} from "./result-declarations.js";

const duel = (bestOf: number): ReconcileSpec => ({ kind: "duel", sides: ["A", "B"], bestOf });
const ffa = (games = 2): ReconcileSpec => ({
  kind: "ffa",
  sides: ["A", "B", "C", "D"],
  bestOf: games,
});

const declare = (
  sideId: string,
  games: DeclaredDuelGame[],
  id = `decl-${sideId}`,
): DeclarationInput => ({ id, sideId, result: { kind: "duel", games } });

const g = (a: number, b: number, stats?: Record<string, string | number>): DeclaredDuelGame =>
  stats ? { scores: [a, b], stats } : { scores: [a, b] };

describe("reconcileDeclarations — duel", () => {
  it("attend tant qu'un camp n'a pas déclaré", () => {
    expect(reconcileDeclarations(duel(1), [])).toEqual({
      status: "pending",
      declaredSides: [],
      missingSides: ["A", "B"],
    });
    expect(reconcileDeclarations(duel(1), [declare("B", [g(13, 7)])])).toEqual({
      status: "pending",
      declaredSides: ["B"],
      missingSides: ["A"],
    });
  });

  it("BO1 : accord, vainqueur et manches recalculés", () => {
    const out = reconcileDeclarations(duel(1), [
      declare("A", [g(13, 7, { carte: "Mirage" })]),
      declare("B", [g(13, 7, { carte: "Mirage" })]),
    ]);
    expect(out).toEqual({
      status: "agreement",
      declarationIds: ["decl-A", "decl-B"],
      result: {
        kind: "duel",
        winnerId: "A",
        gamesWon: [1, 0],
        games: [{ number: 1, scores: [13, 7], winnerSlot: 0, stats: { carte: "Mirage" } }],
      },
    });
  });

  it("BO3 : accord en 3 manches, vainqueur emplacement 1", () => {
    const games = [g(2, 1), g(0, 2), g(1, 3)];
    const out = reconcileDeclarations(duel(3), [declare("A", games), declare("B", games)]);
    expect(out.status).toBe("agreement");
    if (out.status !== "agreement" || out.result.kind !== "duel") throw new Error("attendu");
    expect(out.result.winnerId).toBe("B");
    expect(out.result.gamesWon).toEqual([1, 2]);
    expect(out.result.games.map((x) => x.winnerSlot)).toEqual([0, 1, 1]);
  });

  it("BO5 : accord en 3 manches sèches", () => {
    const games = [g(3, 0), g(3, 1), g(3, 2)];
    const out = reconcileDeclarations(duel(5), [declare("B", games), declare("A", games)]);
    expect(out).toMatchObject({ status: "agreement", result: { winnerId: "A", gamesWon: [3, 0] } });
  });

  it("conflit sur le vainqueur : chaque champ en désaccord est listé", () => {
    const out = reconcileDeclarations(duel(1), [
      declare("A", [g(13, 7)]),
      declare("B", [g(7, 13)]),
    ]);
    expect(out).toEqual({
      status: "conflict",
      declarationIds: ["decl-A", "decl-B"],
      differences: [
        { field: "winnerId", values: { A: "A", B: "B" } },
        { field: "gamesWon", values: { A: "1-0", B: "0-1" } },
        { field: "games.0.scores", values: { A: "13-7", B: "7-13" } },
      ],
    });
  });

  it("conflit sur le score d'une seule manche, même vainqueur", () => {
    const out = reconcileDeclarations(duel(3), [
      declare("A", [g(2, 1), g(2, 0)]),
      declare("B", [g(2, 1), g(2, 1)]),
    ]);
    expect(out).toMatchObject({
      status: "conflict",
      differences: [{ field: "games.1.scores", values: { A: "2-0", B: "2-1" } }],
    });
  });

  it("conflit sur le nombre de manches : la manche absente vaut null", () => {
    const out = reconcileDeclarations(duel(3), [
      declare("A", [g(2, 0), g(2, 0)]),
      declare("B", [g(2, 0), g(0, 2), g(2, 0)]),
    ]);
    if (out.status !== "conflict") throw new Error("conflit attendu");
    expect(out.differences.map((d) => d.field)).toEqual([
      "gamesWon",
      "games.length",
      "games.1.scores",
      "games.2.scores",
    ]);
    expect(out.differences.at(-1)!.values).toEqual({ A: null, B: "2-0" });
  });

  it("conflit sur une statistique fournie par les deux camps", () => {
    const out = reconcileDeclarations(duel(1), [
      declare("A", [g(13, 7, { kills: 21, carte: "Dust2" })]),
      declare("B", [g(13, 7, { kills: 20, carte: "Dust2" })]),
    ]);
    expect(out).toMatchObject({
      status: "conflict",
      differences: [{ field: "games.0.stats.kills", values: { A: 21, B: 20 } }],
    });
  });

  it("statistique fournie par un seul camp : pas comparée, absente du résultat commun", () => {
    const out = reconcileDeclarations(duel(1), [
      declare("A", [g(13, 7, { kills: 21, carte: "Dust2" })]),
      declare("B", [g(13, 7, { carte: "Dust2" })]),
    ]);
    expect(out).toMatchObject({
      status: "agreement",
      result: { games: [{ stats: { carte: "Dust2" } }] },
    });
  });

  it("normalise les textes (espaces) avant de comparer", () => {
    const out = reconcileDeclarations(duel(1), [
      declare("A", [g(13, 7, { carte: " Mirage" })]),
      declare("B", [g(13, 7, { carte: "Mirage " })]),
    ]);
    expect(out.status).toBe("agreement");
  });

  it("refuse un résultat que la saisie de #35 refuserait (mêmes règles)", () => {
    const bad = [
      [g(13, 13)], // égalité
      [g(2, 0)], // BO3 incomplet
      [g(2, 0), g(2, 0), g(2, 0)], // manche de trop après la victoire
      [g(1.5, 0), g(2, 0)], // score non entier
    ];
    for (const games of bad) {
      expect(() =>
        reconcileDeclarations(duel(3), [declare("A", games), declare("B", games)]),
      ).toThrow(DeclarationError);
    }
    try {
      normalizeDeclaredResult(duel(3), { kind: "duel", games: [g(2, 0)] });
    } catch (error) {
      expect(error).toBeInstanceOf(DeclarationError);
      expect((error as DeclarationError).code).toBe("invalid_result");
      expect((error as DeclarationError).message).toContain("Match incomplet");
    }
  });

  it("refuse un camp étranger ou deux déclarations actives d'un même camp", () => {
    expect(() => reconcileDeclarations(duel(1), [declare("Z", [g(1, 0)])])).toThrow(
      /ne joue pas ce match/,
    );
    expect(() =>
      reconcileDeclarations(duel(1), [declare("A", [g(1, 0)], "x"), declare("A", [g(1, 0)], "y")]),
    ).toThrow(/plusieurs déclarations/);
  });

  it("refuse un classement FFA sur un duel", () => {
    expect(() =>
      normalizeDeclaredResult(duel(1), { kind: "ffa", games: [{ ranking: ["A", "B"] }] }),
    ).toThrow(/duel/);
  });
});

describe("reconcileDeclarations — FFA à 4 camps", () => {
  const rank = (sideId: string, rankings: string[][]): DeclarationInput => ({
    id: `decl-${sideId}`,
    sideId,
    result: { kind: "ffa", games: rankings.map((ranking) => ({ ranking })) },
  });
  const rankings = [
    ["C", "A", "D", "B"],
    ["A", "C", "B", "D"],
  ];

  it("accord quand les 4 camps donnent le même classement", () => {
    const out = reconcileDeclarations(
      ffa(),
      ["D", "B", "A", "C"].map((s) => rank(s, rankings)),
    );
    expect(out).toEqual({
      status: "agreement",
      declarationIds: ["decl-A", "decl-B", "decl-C", "decl-D"],
      result: {
        kind: "ffa",
        games: [
          { number: 1, ranking: ["C", "A", "D", "B"], stats: {} },
          { number: 2, ranking: ["A", "C", "B", "D"], stats: {} },
        ],
      },
    });
  });

  it("en attente tant que les 4 n'ont pas déclaré", () => {
    const out = reconcileDeclarations(ffa(), [rank("A", rankings), rank("C", rankings)]);
    expect(out).toEqual({ status: "pending", declaredSides: ["A", "C"], missingSides: ["B", "D"] });
  });

  it("conflit dès qu'un seul camp diverge", () => {
    const other = [["A", "C", "D", "B"], rankings[1]!];
    const out = reconcileDeclarations(ffa(), [
      rank("A", rankings),
      rank("B", rankings),
      rank("C", rankings),
      rank("D", other),
    ]);
    expect(out).toMatchObject({
      status: "conflict",
      differences: [
        {
          field: "games.0.ranking",
          values: { A: "C,A,D,B", B: "C,A,D,B", C: "C,A,D,B", D: "A,C,D,B" },
        },
      ],
    });
  });

  it("refuse un classement incomplet, en double ou avec un camp étranger", () => {
    for (const bad of [
      ["A", "B", "C"],
      ["A", "A", "C", "D"],
      ["A", "B", "C", "Z"],
    ]) {
      expect(() =>
        normalizeDeclaredResult(ffa(1), { kind: "ffa", games: [{ ranking: bad }] }),
      ).toThrow(/chaque camp du match une seule fois/);
    }
    expect(() =>
      normalizeDeclaredResult(ffa(2), { kind: "ffa", games: [{ ranking: rankings[0]! }] }),
    ).toThrow(/2 manche/);
  });
});

describe("pureté", () => {
  it("ne modifie pas les entrées et ne dépend pas de leur ordre", () => {
    const input = [
      declare("B", [g(2, 1, { kills: 3 }), g(2, 0)]),
      declare("A", [g(2, 1, { kills: 3 }), g(2, 0)]),
    ];
    const frozen = structuredClone(input);
    const first = reconcileDeclarations(duel(3), input);
    const reversed = reconcileDeclarations(duel(3), [...input].reverse());
    expect(input).toEqual(frozen);
    expect(reversed).toEqual(first);
    // Idempotent : rappeler la fonction donne exactement le même état
    expect(reconcileDeclarations(duel(3), input)).toEqual(first);
  });
});
