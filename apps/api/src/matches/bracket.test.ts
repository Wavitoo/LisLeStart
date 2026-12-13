import { replayResultEvents, type ResultEventInput } from "@lislestart/engine";
import { describe, expect, it } from "vitest";
import {
  BracketMismatchError,
  generateMatches,
  invalidations,
  planStage,
  readSettings,
  rebuild,
  resolveFromEvents,
  type PlannedUpdate,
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

let clock = 0;
/** Événement ENTERED (ou CORRECTED) : `winner` = emplacement vainqueur, participants donnés. */
function result(
  matchId: string,
  participants: [string, string] | undefined,
  winner: 0 | 1,
  type: ResultEventInput["type"] = "ENTERED",
  gamesWon: [number, number] = winner === 0 ? [1, 0] : [0, 1],
): ResultEventInput {
  const winnerId = participants ? participants[winner] : `t${winner + 1}`;
  return {
    id: `e${String(++clock).padStart(3, "0")}`,
    matchId,
    type,
    source: "INTERNAL",
    occurredAt: new Date(Date.UTC(2027, 0, 23, 10, 0, clock)),
    payload: {
      winnerId,
      gamesWon,
      games: [{ number: 1, scores: winner === 0 ? [1, 0] : [0, 1], winnerSlot: winner, stats: {} }],
      ...(participants ? { participants } : {}),
    },
  };
}

const resolveEvents = (
  format: "single_elimination" | "double_elimination",
  matches: StoredMatch[],
  events: ResultEventInput[],
) => resolveFromEvents(format, matches, replayResultEvents(events).effective, {});

/** Applique un plan, comme le ferait le recalcul en base. */
function apply(matches: StoredMatch[], updates: PlannedUpdate[]): StoredMatch[] {
  return matches.map((m) => {
    const u = updates.find((x) => x.match.id === m.id);
    return u ? { ...m, status: u.status, slots: u.slots, games: u.games ?? m.games } : m;
  });
}

const byKey = (matches: StoredMatch[], round: number, number: number) =>
  matches.find((m) => m.round === round && m.number === number)!;

describe("planStage", () => {
  it("ne réécrit rien quand seul l'ordre des clés JSON diffère (jsonb)", () => {
    const matches = stored("single_elimination", 4).map((m) => ({
      ...m,
      slots: m.slots.map((s) => Object.fromEntries(Object.entries(s).reverse()) as typeof s),
    }));
    expect(planStage(matches, resolveEvents("single_elimination", matches, []))).toEqual([]);
  });

  it("fait avancer le vainqueur et note les manches gagnées et les manches du match joué", () => {
    const matches = stored("single_elimination", 4);
    const [a, b] = matches[0]!.slots.map((s) => s.participantId!);
    const resolution = resolveEvents("single_elimination", matches, [
      result("m1", [a!, b!], 0, "ENTERED", [2, 1]),
    ]);
    const updates = planStage(matches, resolution);
    expect(updates.map((u) => [u.match.id, u.status])).toEqual([
      ["m1", "done"],
      ["m3", "scheduled"],
    ]);
    expect(updates[0]!.slots.map((s) => s.score)).toEqual([2, 1]);
    expect(updates[0]!.games).toEqual([{ number: 1, scores: [1, 0], winnerSlot: 0, stats: {} }]);
    expect(updates[1]!.slots[0]).toMatchObject({ participantId: a, score: null });
    expect(updates[1]!.games).toBeNull();
  });

  it("est idempotent : appliqué une fois, il ne propose plus rien", () => {
    const matches = stored("single_elimination", 4);
    const [a, b] = matches[0]!.slots.map((s) => s.participantId!);
    const events = [result("m1", [a!, b!], 1)];
    const once = apply(
      matches,
      planStage(matches, resolveEvents("single_elimination", matches, events)),
    );
    expect(planStage(once, resolveEvents("single_elimination", once, events))).toEqual([]);
  });
});

describe("resolveFromEvents : règle des participants", () => {
  /** 8 équipes : quarts m1-m4 (1-8, 4-5, 2-7, 3-6), demies m5 (m1, m2) et m6, finale m7. */
  function eight() {
    const matches = stored("single_elimination", 8);
    const players = (id: string) =>
      matches.find((m) => m.id === id)!.slots.map((s) => s.participantId!) as [string, string];
    return { matches, players };
  }

  it("une correction de quart change le vainqueur : la demie jouée est écartée", () => {
    const { matches, players } = eight();
    const qf1 = players("m1"); // t1 contre t8
    const qf2 = players("m2"); // t4 contre t5
    // t4 bat t1 en demie : le vainqueur (t4) jouerait encore la demie après la correction
    const events = [
      result("m1", qf1, 0),
      result("m2", qf2, 0),
      result(byKey(matches, 2, 1).id, [qf1[0], qf2[0]], 1),
    ];
    const before = resolveEvents("single_elimination", matches, events);
    const played = apply(matches, planStage(matches, before));
    expect(before.applied.size).toBe(3);

    const corrected = [...events, result("m1", qf1, 1, "CORRECTED")];
    const after = resolveEvents("single_elimination", played, corrected);
    const semi = byKey(played, 2, 1);
    expect(after.applied.has(semi.id)).toBe(false);
    expect(after.rejected).toEqual([
      expect.objectContaining({ matchId: semi.id, code: "participants_changed" }),
    ]);
    expect(invalidations(played, after).map((i) => [i.matchId, i.round, i.number])).toEqual([
      [semi.id, 2, 1],
    ]);
    const update = planStage(played, after).find((u) => u.match.id === semi.id)!;
    expect(update.status).toBe("scheduled");
    expect(update.games).toEqual([]);
    expect(update.slots.map((s) => [s.participantId, s.score])).toEqual([
      [qf1[1], null],
      [qf2[0], null],
    ]);
  });

  it("sans participants (événement de #35), seules les règles du moteur s'appliquent", () => {
    const { matches, players } = eight();
    const qf1 = players("m1");
    const qf2 = players("m2");
    const semiId = byKey(matches, 2, 1).id;
    const legacySemi = result(semiId, undefined, 1);
    (legacySemi.payload as { winnerId: string }).winnerId = qf2[0];
    const events = [
      result("m1", qf1, 0),
      result("m2", qf2, 0),
      legacySemi,
      result("m1", qf1, 1, "CORRECTED"),
    ];
    expect(resolveEvents("single_elimination", matches, events).applied.has(semiId)).toBe(true);
  });

  it("revenir sur la correction rétablit la demie jouée par ces participants", () => {
    const { matches, players } = eight();
    const qf1 = players("m1");
    const qf2 = players("m2");
    const semiId = byKey(matches, 2, 1).id;
    const events = [
      result("m1", qf1, 0),
      result("m2", qf2, 0),
      result(semiId, [qf1[0], qf2[0]], 0),
      result("m1", qf1, 1, "CORRECTED"),
      result("m1", qf1, 0, "CORRECTED"),
    ];
    const resolution = resolveEvents("single_elimination", matches, events);
    expect(resolution.applied.has(semiId)).toBe(true);
    expect(resolution.rejected).toEqual([]);
  });
});
