import type { BracketMatch, BracketStage } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { ffaRanking, participantPaths, resultFor, roundRobinPools } from "./formats";

const slot = (id: string, score: number | null = null) => ({
  participantId: id,
  name: id.toUpperCase(),
  seed: null,
  score,
  isBye: false,
});

function duel(id: string, a: string, b: string, score?: [number, number]): BracketMatch {
  const done = score !== undefined;
  return {
    id,
    number: 1,
    bestOf: 1,
    status: done ? "done" : "scheduled",
    scheduledAt: null,
    slots: [slot(a, score?.[0] ?? null), slot(b, score?.[1] ?? null)],
    winnerId: !done || score[0] === score[1] ? null : score[0] > score[1] ? a : b,
  };
}

const stage = (rounds: BracketMatch[][]): BracketStage => ({
  id: "s",
  name: "Étape",
  format: "swiss",
  rounds: rounds.map((matches, i) => ({ round: i + 1, label: `Ronde ${i + 1}`, matches })),
});

describe("roundRobinPools", () => {
  it("sépare les poules d'après qui rencontre qui", () => {
    const pools = roundRobinPools(
      stage([[duel("1", "a", "b", [2, 0]), duel("2", "c", "d")], [duel("3", "b", "e")]]),
    );
    expect(pools.map((p) => p.entrants.map((e) => e.id))).toEqual([
      ["a", "b", "e"],
      ["c", "d"],
    ]);
    expect(pools[0]?.between("b", "a")?.id).toBe("1");
    expect(pools[0]?.between("a", "e")).toBeUndefined();
  });
});

it("resultFor : victoire, défaite, nul et match à jouer vus par un participant", () => {
  expect(resultFor(duel("1", "a", "b", [2, 1]), "b")).toEqual({ outcome: "loss", score: "1-2" });
  expect(resultFor(duel("1", "a", "b", [2, 1]), "a")).toEqual({ outcome: "win", score: "2-1" });
  expect(resultFor(duel("1", "a", "b", [1, 1]), "a").outcome).toBe("draw");
  expect(resultFor(duel("1", "a", "b"), "a")).toEqual({ outcome: "pending", score: null });
});

describe("participantPaths", () => {
  const stage2 = stage([
    [duel("1", "a", "b", [1, 0]), duel("2", "c", "d", [0, 1])],
    [duel("3", "a", "d", [0, 1]), duel("4", "b", "c")],
  ]);

  it("une case par tour : résultat, score et adversaire ; classé par victoires", () => {
    const paths = participantPaths(stage2);
    expect(paths.map((p) => [p.entrant.id, p.wins, p.losses])).toEqual([
      ["d", 2, 0],
      ["a", 1, 1],
      ["b", 0, 1],
      ["c", 0, 1],
    ]);
    const a = paths[1];
    expect(a?.cells.map((c) => [c?.outcome, c?.score, c?.opponents])).toEqual([
      ["win", "1-0", "B"],
      ["loss", "0-1", "D"],
    ]);
    expect(paths[2]?.cells[1]?.outcome).toBe("pending");
  });

  it("tour sans match pour un participant : case vide", () => {
    const paths = participantPaths(stage([[duel("1", "a", "b", [1, 0])], [duel("2", "a", "c")]]));
    expect(paths.find((p) => p.entrant.id === "b")?.cells[1]).toBeNull();
  });
});

describe("ffaRanking", () => {
  const heat = (scores: (number | null)[]): BracketMatch => ({
    ...duel("h", "a", "b"),
    slots: scores.map((score, i) => slot(`p${i}`, score)),
  });

  it("classe par points et partage les places ex æquo", () => {
    expect(ffaRanking(heat([5, 10, 5, 1])).map((r) => [r.slot.participantId, r.rank])).toEqual([
      ["p1", 1],
      ["p0", 2],
      ["p2", 2],
      ["p3", 4],
    ]);
  });

  it("sans résultat : ordre d'inscription, pas de place", () => {
    expect(ffaRanking(heat([null, null])).map((r) => r.rank)).toEqual([null, null]);
  });
});

describe("cas limites des vues par format", () => {
  const unnamed = (id: string | null, score: number | null = null) => ({
    participantId: id,
    name: null,
    seed: null,
    score,
    isBye: false,
  });
  const m = (id: string, slots: BracketMatch["slots"], status: BracketMatch["status"] = "done") =>
    ({
      id,
      number: 1,
      bestOf: 1,
      status,
      scheduledAt: null,
      slots,
      winnerId: null,
    }) as BracketMatch;
  const stageOf = (rounds: BracketMatch[][]): BracketStage =>
    ({
      id: "s",
      name: "Poules",
      format: "round_robin",
      rounds: rounds.map((matches, i) => ({ round: i + 1, label: `Tour ${i + 1}`, matches })),
    }) as never;

  it("poules : chaînes fusionnées, nom absent remplacé par l'identifiant, emplacement vide ignoré", () => {
    const stage = stageOf([
      [m("1", [unnamed("a", 1), unnamed("b", 0)]), m("2", [unnamed("c", 1), unnamed("d", 0)])],
      [
        m("3", [unnamed("b", 1), unnamed("c", 0)]),
        m("4", [unnamed("e"), unnamed(null)], "scheduled"),
      ],
    ]);
    const pools = roundRobinPools(stage);
    expect(pools.map((p) => p.entrants.map((e) => e.id).sort())).toEqual([
      ["a", "b", "c", "d"],
      ["e"],
    ]);
    expect(pools[0]!.entrants.find((e) => e.id === "a")?.name).toBe("a");
    expect(pools[0]!.between("c", "b")?.id).toBe("3");

    const paths = participantPaths(stage);
    expect(paths[0]!.entrant.name).toBe(paths[0]!.entrant.id);
    expect(paths.find((p) => p.entrant.id === "e")?.cells[1]?.opponents).toBe("");
  });

  it("FFA : sans résultat, rang nul ; places partagées", () => {
    expect(ffaRanking(m("f", [unnamed("a"), unnamed("b", 3)])).every((r) => r.rank === null)).toBe(
      true,
    );
    const ranked = ffaRanking(
      m("g", [unnamed("a", 5), unnamed("b", 9), unnamed("c", 5), unnamed(null)]),
    );
    expect(ranked.map((r) => [r.slot.participantId, r.rank])).toEqual([
      ["b", 1],
      ["a", 2],
      ["c", 2],
    ]);
  });
});
