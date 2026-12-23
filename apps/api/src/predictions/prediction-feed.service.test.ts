import { describe, expect, it, vi } from "vitest";
import { PredictionFeedService } from "./prediction-feed.service";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const LATER = new Date("2026-12-20T12:00:00.000Z");
const stage = {
  format: "SINGLE_ELIMINATION",
  tournament: { id: "t1", name: "T", teams: [{ id: "a", name: "A" }] },
  matches: [{ round: 1 }, { round: 2 }],
};
const row = (id: string, slots: unknown[], over: Record<string, unknown> = {}) => ({
  id,
  round: 1,
  number: 1,
  bestOf: 3,
  status: "SCHEDULED",
  startedAt: null,
  scheduledAt: LATER,
  lockedAt: null,
  slots,
  stage,
  ...over,
});
const duel = [
  { participantId: "a", score: null },
  { participantId: "b", score: null },
];

function prisma(rows: unknown[]) {
  return {
    match: { findMany: vi.fn(async () => rows) },
    prediction: {
      findMany: vi.fn(async () => [{ matchId: "open", winner: "a", score: "2-1" }]),
      groupBy: vi.fn(async () => [
        { matchId: "live", winner: "a", _count: { _all: 3 } },
        { matchId: "live", winner: "b", _count: { _all: 1 } },
      ]),
    },
  };
}

describe("PredictionFeedService.feed", () => {
  it("duels jouables seulement ; mon prono ; répartition après verrouillage", async () => {
    const db = prisma([
      row("open", duel),
      row("live", duel, { status: "LIVE", startedAt: NOW }),
      row("exempt", [{ participantId: "a", isBye: true }, { participantId: null }]),
      row("seul", [{ participantId: "a" }]),
    ]);
    const service = new PredictionFeedService(db as never, { now: () => NOW } as never);
    const { matches, serverTime } = await service.feed({ id: "u1" } as never);
    expect(serverTime).toBe(NOW.toISOString());
    expect(matches.map((m) => m.id)).toEqual(["open", "live"]);
    const [open, live] = matches;
    expect(open).toMatchObject({
      myPrediction: { winnerId: "a" },
      distribution: null,
      predictionCount: 0,
      slots: [{ name: "A" }, { name: null }],
    });
    expect(live).toMatchObject({ myPrediction: null, predictionCount: 4 });
    expect(live!.distribution!.map((d) => d.percent)).toEqual([75, 25]);
  });

  it("anonyme ou flux vide : aucune lecture des pronostics", async () => {
    const db = prisma([row("open", duel)]);
    const service = new PredictionFeedService(db as never);
    expect((await service.feed(undefined)).matches[0]!.myPrediction).toBeNull();
    expect(db.prediction.findMany).not.toHaveBeenCalled();
    const empty = prisma([]);
    expect(
      (await new PredictionFeedService(empty as never).feed({ id: "u1" } as never)).matches,
    ).toEqual([]);
    expect(empty.prediction.groupBy).not.toHaveBeenCalled();
  });
});
