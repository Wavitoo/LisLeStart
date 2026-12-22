import { describe, expect, it } from "vitest";
import { toDeclarationPayload, toDifferences } from "./disputes.store";

describe("relecture du JSON stocké, sans lui faire confiance", () => {
  it("payload : manches mal formées écartées, statistiques filtrées", () => {
    expect(toDeclarationPayload(null)).toEqual({ kind: "duel", games: [] });
    expect(toDeclarationPayload({ games: "non" }).games).toEqual([]);
    const payload = toDeclarationPayload({
      games: [
        null,
        { scores: [1] },
        { scores: ["1", 2] },
        { scores: [2, 1], stats: { map: "A", kills: 4, bad: { x: 1 }, flag: true } },
        { scores: [0, 2], stats: 12 },
      ],
    });
    expect(payload.games).toEqual([
      { scores: [2, 1], stats: { map: "A", kills: 4 } },
      { scores: [0, 2], stats: {} },
    ]);
  });

  it("différences : seules les entrées complètes sont gardées", () => {
    expect(toDifferences("non")).toEqual([]);
    expect(
      toDifferences([
        null,
        { field: 3, values: {} },
        { field: "score", values: 1 },
        { field: "score", values: { a: 1 } },
      ]),
    ).toEqual([{ field: "score", values: { a: 1 } }]);
  });
});
