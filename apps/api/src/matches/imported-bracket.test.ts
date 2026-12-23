import { describe, expect, it } from "vitest";
import { resolveImportedStage } from "./imported-bracket";
import type { StageSnapshot, StoredMatch, StoredSlot } from "./matches.repository";

const slot = (participantId: string | null, isBye = false): StoredSlot => ({
  participantId,
  seed: null,
  isBye,
  from: null,
  fromResult: null,
  score: null,
});
const match = (id: string, round: number, number: number, a: string | null, b: string | null) =>
  ({
    id,
    stageId: "s",
    round,
    number,
    bestOf: 1,
    status: "scheduled",
    scheduledAt: null,
    startedAt: null,
    games: [],
    slots: [slot(a), slot(b)],
  }) as unknown as StoredMatch;
const event = (matchId: string, winnerId: string, participants?: [string, string]) => ({
  id: `e-${matchId}`,
  matchId,
  type: "IMPORTED" as const,
  source: "STARTGG" as const,
  actorId: null,
  createdAt: new Date("2027-01-01T10:00:00Z"),
  payload: { winnerId, gamesWon: [1, 0] as [number, number], games: [], participants },
});
const stage = (matches: StoredMatch[], events: ReturnType<typeof event>[]): StageSnapshot => ({
  id: "s",
  order: 1,
  format: "double_elimination",
  settings: { winnersRoundCount: 1 },
  tournament: { id: "t", gameId: "g", source: "startgg", readOnly: true },
  matches,
  events,
});

describe("étape importée : résultats rejetés et champion", () => {
  it("rejette un résultat dont les participants ont changé ou dont le vainqueur est étranger", () => {
    const matches = [match("m1", 1, 1, "a", "b"), match("m2", 1, 2, "c", "d")];
    const { rejected, applied } = resolveImportedStage(
      stage(matches, [event("m2", "z"), event("m1", "a", ["a", "y"])]),
    );
    expect(applied.size).toBe(0);
    expect(rejected.map((r) => r.code)).toEqual(["participants_changed", "winner_not_in_match"]);
    expect(rejected.map((r) => r.matchId)).toEqual(["m1", "m2"]);
  });

  it("grande finale sans reset joué : le vainqueur de la grande finale est champion", () => {
    // k = 1 : tour 1 gagnants, 2 = grande finale, 3 = reset
    const matches = [match("gf", 2, 1, "a", "b"), match("reset", 3, 1, "a", "b")];
    const played = resolveImportedStage(stage(matches, [event("gf", "a")]));
    expect(played.resolved.championId).toBeNull();
    const noReset = resolveImportedStage(stage([matches[0]!], [event("gf", "a")]));
    expect(noReset.resolved.championId).toBe("a");
    const none = resolveImportedStage(stage(matches, []));
    expect(none.resolved.championId).toBeNull();
  });
});
