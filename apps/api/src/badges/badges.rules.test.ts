import { describe, expect, it } from "vitest";
import { computeBadges, type ResolvedPick } from "./badges.rules";

const day = (n: number) => new Date(Date.UTC(2026, 10, n));
const pick = (n: number, points: number, tournamentId = "t1"): ResolvedPick => ({
  tournamentId,
  at: day(n),
  points,
});
const empty = { predictions: [], pickems: [], wins: [] };
const badge = (result: ReturnType<typeof computeBadges>, id: string) =>
  result.badges.find((b) => b.id === id);

describe("computeBadges", () => {
  it("sans historique : tous les badges verrouillés, à zéro", () => {
    const result = computeBadges(empty);
    expect(result.badges.every((b) => b.earnedAt === null && b.progress === 0)).toBe(true);
    expect(result.stats).toEqual({
      points: 0,
      resolved: 0,
      correct: 0,
      bestStreak: 0,
      currentStreak: 0,
    });
  });

  it("série de 5 : obtenue au 5e prono juste d'affilée, dans l'ordre des matchs", () => {
    // Donné dans le désordre : le calcul trie par date
    const predictions = [pick(6, 3), pick(1, 3), pick(2, 3), pick(3, 0), pick(4, 3), pick(5, 3)];
    predictions.push(pick(7, 3), pick(8, 3), pick(9, 0), pick(10, 2));
    const result = computeBadges({ ...empty, predictions });
    expect(badge(result, "streak-5")?.earnedAt).toEqual(day(8));
    expect(badge(result, "streak-10")).toMatchObject({ earnedAt: null, progress: 5, target: 10 });
    expect(result.stats).toMatchObject({ resolved: 10, correct: 8, bestStreak: 5 });
    expect(result.stats.currentStreak).toBe(1);
  });

  it("série cassée avant 5 : progression = meilleure série", () => {
    const result = computeBadges({
      ...empty,
      predictions: [pick(1, 1), pick(2, 1), pick(3, 1), pick(4, 0), pick(5, 1)],
    });
    expect(badge(result, "streak-5")).toMatchObject({ earnedAt: null, progress: 3 });
  });

  it("meilleur pronostiqueur : un badge par tournoi gagné, avec son nom", () => {
    const result = computeBadges({
      ...empty,
      wins: [
        { tournamentId: "b", tournamentName: "Open d'hiver", at: day(20) },
        { tournamentId: "a", tournamentName: "Coupe d'automne", at: day(10) },
      ],
    });
    const top = result.badges.filter((b) => b.id.startsWith("top-predictor"));
    expect(top.map((b) => [b.id, b.tournamentName])).toEqual([
      ["top-predictor:a", "Coupe d'automne"],
      ["top-predictor:b", "Open d'hiver"],
    ]);
  });

  it("Pick'em et marathon comptent les bonnes réponses et les tournois distincts", () => {
    const pickems = Array.from({ length: 21 }, (_, i) => pick(i + 1, i === 0 ? 0 : 5));
    const predictions = ["t1", "t2", "t2", "t3", "t4", "t5"].map((t, i) => pick(i + 1, 0, t));
    const result = computeBadges({ ...empty, pickems, predictions });
    expect(badge(result, "pickem-20")?.earnedAt).toEqual(day(21));
    expect(badge(result, "marathon-5")?.earnedAt).toEqual(day(6));
    expect(result.stats.points).toBe(100);
  });
});

describe("badges calculés depuis #175", () => {
  it("Œil de lynx : 5e score exact ; Arbre parfait ; Rassembleur au 5e membre du groupe", () => {
    const predictions = [1, 2, 3, 4, 5, 6].map((n) => ({ ...pick(n, 5), exact: n !== 2 }));
    const result = computeBadges({
      ...empty,
      predictions,
      perfectBrackets: [day(9), day(7)],
      groups: [
        [day(1), day(2), day(3)],
        [day(5), day(1), day(4), day(3), day(2), day(8)],
      ],
    });
    expect(badge(result, "exact-5")?.earnedAt).toEqual(day(6));
    expect(badge(result, "perfect-bracket")?.earnedAt).toEqual(day(7));
    expect(badge(result, "group-5")).toMatchObject({ earnedAt: day(5), progress: 5 });
  });

  it("sans données : verrouillés, progression du plus grand groupe", () => {
    const result = computeBadges({ ...empty, groups: [[day(1), day(2)]] });
    expect(badge(result, "exact-5")?.earnedAt).toBeNull();
    expect(badge(result, "perfect-bracket")?.progress).toBe(0);
    expect(badge(result, "group-5")).toMatchObject({ earnedAt: null, progress: 2 });
  });
});
