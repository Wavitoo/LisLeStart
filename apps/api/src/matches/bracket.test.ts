import { describe, expect, it } from "vitest";
import {
  BracketMismatchError,
  generateMatches,
  planUpdates,
  readSettings,
  rebuild,
  resolveStage,
} from "./bracket";
import type { StoredMatch } from "./matches.repository";

const teams = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, name: `Équipe ${i + 1}`, seed: i + 1 }));

/** Matchs générés, comme relus depuis la base. */
function stored(format: "single_elimination" | "double_elimination", n: number): StoredMatch[] {
  return generateMatches(format, teams(n), {}).map((m, i) => ({
    ...m,
    id: `m${i + 1}`,
    stageId: "s1",
    scheduledAt: null,
    startedAt: null,
    games: [],
  }));
}

describe("readSettings", () => {
  it("lit le BO, le BO de la finale et le reset, avec des valeurs par défaut", () => {
    expect(readSettings({})).toEqual({
      bestOf: 1,
      finalBestOf: 1,
      double: { grandFinalReset: true },
    });
    expect(readSettings({ bestOf: 3, finalBestOf: null, grandFinalReset: false })).toEqual({
      bestOf: 3,
      finalBestOf: 3,
      double: { grandFinalReset: false },
    });
  });
});

describe("rebuild", () => {
  it("retrouve le même arbre à partir des seeds du tour 1", () => {
    const matches = stored("double_elimination", 6);
    const tree = rebuild("double_elimination", matches, {});
    expect(tree.bracket.matches).toHaveLength(matches.length);
  });

  it("signale une base incohérente avec l'arbre", () => {
    const matches = stored("single_elimination", 8).slice(0, -1);
    expect(() => rebuild("single_elimination", matches, {})).toThrow(BracketMismatchError);
  });
});

describe("planUpdates", () => {
  it("ne réécrit rien quand seul l'ordre des clés JSON diffère (jsonb)", () => {
    const matches = stored("single_elimination", 4).map((m) => ({
      ...m,
      slots: m.slots.map((s) => Object.fromEntries(Object.entries(s).reverse()) as typeof s),
    }));
    const resolved = resolveStage("single_elimination", matches, [], {});
    expect(planUpdates(matches, resolved, null)).toEqual([]);
  });

  it("fait avancer le vainqueur et note les manches gagnées du match saisi", () => {
    const matches = stored("single_elimination", 4);
    const first = matches[0]!;
    const winnerId = first.slots[0]!.participantId!;
    const resolved = resolveStage("single_elimination", matches, [{ matchId: "m1", winnerId }], {});
    const updates = planUpdates(matches, resolved, { matchId: "m1", gamesWon: [2, 1] });
    expect(updates.map((u) => [u.match.id, u.status])).toEqual([
      ["m1", "done"],
      ["m3", "scheduled"],
    ]);
    expect(updates[0]!.slots.map((s) => s.score)).toEqual([2, 1]);
    expect(updates[1]!.slots[0]).toMatchObject({ participantId: winnerId, score: null });
  });
});
