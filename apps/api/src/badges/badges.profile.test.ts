import { describe, expect, it } from "vitest";
import { isExactScore, isPerfectBracket } from "./badges.repository";
import { BadgesService, recentView } from "./badges.service";

const row = (winnerIndex: number, score: string | null, points = 3) => ({
  matchId: "m1",
  teams: ["Alpha", null] as [string | null, string | null],
  winnerIndex,
  score,
  points,
});

describe("profil : derniers pronostics, rang et règles de données", () => {
  it("libellés du point de vue du choix", () => {
    expect(recentView(row(0, "2-1"))).toEqual({
      matchId: "m1",
      matchName: "Alpha – À déterminer",
      pick: "Alpha 2 – 1",
      correct: true,
    });
    expect(recentView(row(1, "2-1", 0))).toMatchObject({
      pick: "À déterminer 1 – 2",
      correct: false,
    });
    expect(recentView(row(-1, null)).pick).toBe("Équipe retirée");
  });

  it("score exact et arbre parfait", () => {
    const slots = [{ score: 2 }, { score: 1 }];
    expect(isExactScore("2-1", slots, true)).toBe(true);
    expect(isExactScore("2-1", slots, false)).toBe(false);
    expect(isExactScore("1-2", slots, true)).toBe(false);
    expect(isExactScore(null, slots, true)).toBe(false);
    expect(isExactScore("2-1", null, true)).toBe(false);
    expect(isPerfectBracket([{ status: "correct" }, { status: "void" }])).toBe(true);
    expect(isPerfectBracket([{ status: "correct" }, { status: "pending" }])).toBe(false);
    expect(isPerfectBracket([{ status: "void" }])).toBe(false);
    expect(isPerfectBracket(null)).toBe(false);
  });

  it("rang général : ma ligne et le total, null sans point", async () => {
    const repo = {
      history: async () => ({ predictions: [], pickems: [], wins: [] }),
      titleOf: async () => null,
      recentPredictions: async () => [row(0, "2-0")],
    };
    const ranked = { ranking: async () => ({ me: { rank: 3 }, participantCount: 12 }) };
    const profile = await new BadgesService(repo as never, ranked as never).profile("u1");
    expect(profile.rank).toEqual({ position: 3, total: 12 });
    expect(profile.recentPredictions).toHaveLength(1);
    const unranked = { ranking: async () => ({ me: null, participantCount: 0 }) };
    expect(
      (await new BadgesService(repo as never, unranked as never).profile("u1")).rank,
    ).toBeNull();
    expect((await new BadgesService(repo as never).profile("u1")).rank).toBeNull();
  });
});
