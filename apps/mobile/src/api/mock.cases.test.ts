import { beforeEach, describe, expect, it } from "vitest";
import { ApiError, api, DEMO_ACCOUNT } from "./index";

const demo = { email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password };
const rejects = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error("refus attendu");
};

beforeEach(async () => {
  await api.logout();
});

describe("API simulée : refus", () => {
  it("pronostic : session, match inconnu, participant étranger", async () => {
    expect((await rejects(api.savePrediction("x", { winnerId: "a", score: null }))).status).toBe(
      401,
    );
    await api.login(demo);
    expect(
      (await rejects(api.savePrediction("inconnu", { winnerId: "a", score: null }))).status,
    ).toBe(404);
    const feed = await api.predictionFeed();
    const open = feed.matches.find(
      (m) => m.status === "scheduled" && m.slots.every((s) => s.participantId),
    )!;
    expect(
      (await rejects(api.savePrediction(open.id, { winnerId: "étranger", score: null }))).status,
    ).toBe(400);
  });

  it("Pick'em : session, question inconnue, option étrangère", async () => {
    expect((await rejects(api.answerPickem("q", "o"))).status).toBe(401);
    await api.login(demo);
    expect((await rejects(api.answerPickem("inconnue", "o"))).status).toBe(404);
    const feed = await api.pickemFeed();
    const open = feed.questions.find((q) => q.status === "open")!;
    expect((await rejects(api.answerPickem(open.id, "étrangère"))).status).toBe(400);
    await expect(api.answerPickem(open.id, open.options[0]!.id)).resolves.toBeTruthy();
  });

  it("groupes et badges : vides pour un autre compte que la démo", async () => {
    const email = `autre-${Date.now()}@example.test`;
    await api.register({
      email,
      password: "Mot-de-passe-solide-42",
      displayName: "Autre",
      role: "spectator",
    });
    expect(await api.myGroups()).toEqual([]);
    expect(await api.myBadges()).toEqual([]);
    const board = await api.leaderboard("global");
    expect(board.me?.displayName).toBe("Autre");
  });

  it("classements : tournoi, groupe, inconnus", async () => {
    await api.login(demo);
    const tournaments = (await api.liveTournaments()).tournaments;
    expect(
      (await api.leaderboard("tournament", tournaments[0]!.id)).entries.length,
    ).toBeGreaterThan(0);
    const groups = await api.myGroups();
    if (groups[0])
      expect((await api.leaderboard("group", groups[0].id)).entries.length).toBeGreaterThan(0);
    await expect(api.leaderboard("group", "inconnu")).rejects.toBeInstanceOf(ApiError);
    await expect(api.leaderboard("tournament", "inconnu")).rejects.toBeInstanceOf(ApiError);
    await expect(api.leaderboard("season")).resolves.toBeTruthy();
  });
});
