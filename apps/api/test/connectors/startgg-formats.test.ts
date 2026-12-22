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
      (n: Json) => (n.state = 99),
      (n: Json) => Object.assign(n, { state: 3, winnerId: null }),
      (n: Json) => n.slots.push({ ...structuredClone(n.slots[0]) }),
      (n: Json) => (n.slots[0].entrant = { id: 9999, name: "Inconnu" }),
      (n: Json) => (n.winnerId = 9999),
      (n: Json) =>
        (n.games = (n.games ?? []).map((g: Json) => ({
          ...g,
          winnerId: null,
          entrant1Score: 1,
          entrant2Score: 1,
        }))),
      (n: Json) =>
        Object.assign(n, {
          state: 3,
          games: Array.from({ length: 250 }, (_, i) => ({
            id: i,
            winnerId: n.winnerId,
            selections: [
              {
                entrant: { id: n.slots[0]?.entrant?.id },
                character: { id: i, name: `Perso ${i}` },
              },
            ],
            stage: { id: i, name: `Carte ${i}` },
          })),
        }),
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

  it("noms très longs, phase sans groupe", async () => {
    const long = "x".repeat(300);
    const h = harness({
      EventEntrants: (body: unknown) => {
        const b = body as Json;
        b.data.event.entrants.nodes[0].name = long;
        return b;
      },
      PhaseGroups: (body: unknown) => {
        const b = body as Json;
        b.data.phase.phaseGroups.nodes = [];
        return b;
      },
    });
    try {
      await h.connector.fetchEvent(EVENT_REFERENCE);
    } catch (error) {
      expect(String(error)).not.toMatch(/TypeError/);
    }
  });
});
