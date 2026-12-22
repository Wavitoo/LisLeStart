import { describe, expect, it } from "vitest";
import { useNoNetwork } from "../startgg/no-network";
import { EVENT_REFERENCE, harness } from "./helpers";

useNoNetwork();

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const phaseType = (bracketType: string) => ({
  EventPhases: (body: unknown) => {
    const b = body as Json;
    for (const p of b.data.event.phases) p.bracketType = bracketType;
    return b;
  },
});

describe("phases d'autres formats", () => {
  it.each(["ROUND_ROBIN", "SWISS", "SINGLE_ELIMINATION", "MATCHMAKING", "CUSTOM_SCHEDULE"])(
    "%s : importé ou signalé, jamais un plantage",
    async (type) => {
      const h = harness(phaseType(type));
      try {
        const t = await h.connector.fetchEvent(EVENT_REFERENCE);
        expect(t.stages.length).toBeGreaterThan(0);
      } catch (error) {
        expect(error).toHaveProperty("message");
        expect(String(error)).not.toMatch(/TypeError/);
      }
    },
  );

  it("sets sans rondes numérotées, sans slots, ou avec statuts variés", async () => {
    for (const edit of [
      (n: Json) => (n.round = null),
      (n: Json) => (n.slots = []),
      (n: Json) => (n.state = 3),
      (n: Json) => (n.state = 2),
      (n: Json) => (n.winnerId = null),
      (n: Json) => (n.totalGames = null),
      (n: Json) => (n.games = []),
      (n: Json) => (n.startedAt = 1),
      (n: Json) => (n.slots = n.slots.slice(0, 1)),
      (n: Json) => (n.slots = n.slots.map((s: Json) => ({ ...s, entrant: null }))),
      (n: Json) => (n.slots = n.slots.map((s: Json) => ({ ...s, prereqType: "bye" }))),
    ]) {
      for (const type of ["DOUBLE_ELIMINATION", "ROUND_ROBIN", "SINGLE_ELIMINATION"]) {
        const h = harness({
          ...phaseType(type),
          EventSets: (body: unknown) => {
            const b = body as Json;
            b.data.event.sets.nodes.forEach(edit);
            return b;
          },
        });
        try {
          await h.connector.fetchEvent(EVENT_REFERENCE);
        } catch (error) {
          expect(String(error)).not.toMatch(/TypeError/);
        }
      }
    }
  });
});
