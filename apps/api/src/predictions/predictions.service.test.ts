import { NotFoundException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { PredictionsService } from "./predictions.service";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const PAST = new Date("2026-12-20T09:00:00.000Z");

function service(isPublic = true) {
  return new PredictionsService({
    tournament: async (id: string) => (id === "t1" ? { isPublic } : null),
    matches: async () => [
      { id: "m1", status: "live", startedAt: PAST, participantIds: ["a", "b"] },
      { id: "m2", status: "scheduled", startedAt: null, participantIds: ["c", "d"] },
    ],
    winnerCounts: async () => [
      { matchId: "m1", value: "a", count: 3 },
      { matchId: "m1", value: "b", count: 1 },
    ],
    scoreCounts: async () => [
      { matchId: "m1", value: "2-1", count: 2 },
      { matchId: "m1", value: "illisible", count: 1 },
    ],
    groupNames: async () => ["Amis"],
    friendPredictions: async () => [
      { matchId: "m1", userId: "f1", displayName: "Ami", winner: "b", score: null },
      { matchId: "m1", userId: "u1", displayName: "Moi", winner: "a", score: "2-1" },
    ],
  } as never);
}

describe("PredictionsService : répartition et amis après verrouillage", () => {
  it("seuls les matchs verrouillés ; scores illisibles ignorés", async () => {
    const res = await service().crowd("t1", NOW);
    expect(res.matches.map((m) => m.matchId)).toEqual(["m1"]);
    expect(res.matches[0]).toMatchObject({
      predictionCount: 4,
      scores: [{ count: 2, percent: 100 }],
    });
    expect(res.matches[0]!.winners.map((w) => w.percent)).toEqual([75, 25]);
  });

  it("pronostics des amis : ma ligne d'abord ; tournoi privé ou inconnu : 404", async () => {
    const res = await service().friends("t1", "u1", NOW);
    expect(res.matches[0]!.predictions.map((p) => p.isMe)).toEqual([true, false]);
    await expect(service(false).crowd("t1", NOW)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service().friends("absent", "u1", NOW)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("aucun match verrouillé : réponse vide", async () => {
    const empty = new PredictionsService({
      tournament: async () => ({ isPublic: true }),
      matches: async () => [],
      groupNames: async () => [],
    } as never);
    expect((await empty.crowd("t1", NOW)).matches).toEqual([]);
    expect((await empty.friends("t1", "u1", NOW)).matches).toEqual([]);
  });
});
