import type { BracketMatch, BracketRound, BracketSlot } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { resolvePicks } from "./bracket-picks";

const team = (id: string): BracketSlot => ({
  participantId: id,
  name: id.toUpperCase(),
  seed: null,
  score: null,
  isBye: false,
});
const tbd: BracketSlot = { ...team("x"), participantId: null, name: null, placeholder: "?" };
const bye: BracketSlot = { ...tbd, isBye: true, placeholder: null };
const match = (id: string, number: number, slots: BracketSlot[]): BracketMatch => ({
  id,
  number,
  bestOf: 3,
  status: "scheduled",
  scheduledAt: null,
  slots,
  winnerId: null,
});
const rounds: BracketRound[] = [
  {
    round: 1,
    label: "Demi-finales",
    matches: [match("d1", 1, [team("a"), team("b")]), match("d2", 2, [team("c"), bye])],
  },
  { round: 2, label: "Finale", matches: [match("f", 1, [tbd, tbd])] },
];

describe("resolvePicks", () => {
  it("fait passer les vainqueurs pronostiqués et les exempts au tour suivant", () => {
    const result = resolvePicks(rounds, { d1: "b", f: "c" });
    const final = result.rounds[1]?.[0];
    expect(final?.slots.map((s) => s.participantId)).toEqual(["b", "c"]);
    expect(result.rounds[0]?.[1]).toMatchObject({ winnerId: "c", open: false });
    expect(result.picks).toEqual({ d1: "b", f: "c" });
  });

  it("efface la finale quand le finaliste pronostiqué change", () => {
    const result = resolvePicks(rounds, { d1: "a", f: "b" });
    expect(result.picks).toEqual({ d1: "a" });
    expect(result.rounds[1]?.[0]?.winnerId).toBeNull();
  });

  it("laisse la finale à déterminer tant que la demie n'est pas pronostiquée", () => {
    const final = resolvePicks(rounds, {}).rounds[1]?.[0];
    expect(final?.slots[0]?.participantId).toBeNull();
    expect(final?.slots[1]?.participantId).toBe("c");
  });
});
