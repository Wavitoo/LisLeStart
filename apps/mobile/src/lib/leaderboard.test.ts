import type { FriendGroup, LeaderboardResponse } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { inviteMessage, isInTop, positionLabel } from "./leaderboard";

const entry = (userId: string, rank: number) => ({ userId, displayName: userId, points: 1, rank });
const board = (over: Partial<LeaderboardResponse>): LeaderboardResponse =>
  ({
    scope: "global",
    title: "Général",
    entries: [entry("a", 1)],
    me: null,
    participantCount: 1,
    ...over,
  }) as LeaderboardResponse;

describe("lib/leaderboard", () => {
  it("isInTop : sans position, dans le haut, ou plus bas", () => {
    expect(isInTop(board({}))).toBe(false);
    expect(isInTop(board({ me: entry("a", 1) }))).toBe(true);
    expect(isInTop(board({ me: entry("z", 40) }))).toBe(false);
  });

  it("positionLabel : rang, pluriel et séparateur de milliers", () => {
    expect(positionLabel(board({}))).toBe("");
    expect(positionLabel(board({ me: entry("a", 1) }))).toBe("1er sur 1 pronostiqueur");
    expect(positionLabel(board({ me: entry("a", 3), participantCount: 13 }))).toBe(
      "3e sur 13 pronostiqueurs",
    );
    expect(positionLabel(board({ me: entry("a", 2), participantCount: 1240 }))).toMatch(
      /^2e sur 1\s240 pronostiqueurs$/,
    );
  });

  it("inviteMessage : nom du groupe et code, sans marque tierce", () => {
    const message = inviteMessage({ name: "Les amis", inviteCode: "ABC123" } as FriendGroup);
    expect(message).toContain("« Les amis »");
    expect(message).toContain("ABC123");
    expect(message).toContain("Seedline");
  });
});
