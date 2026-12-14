import { describe, expect, it } from "vitest";
import {
  replayResultEvents,
  ResultEventError,
  type ResultEventInput,
  type ResultEventType,
} from "./index.js";

const payload = (winnerId: string, loserId = "x") => ({
  winnerId,
  gamesWon: [1, 0],
  games: [{ number: 1, scores: [13, 9], winnerSlot: 0, stats: { carte: "Mirage" } }],
  participants: [winnerId, loserId],
});

let seq = 0;
function event(
  matchId: string,
  type: ResultEventType,
  minute: number,
  winnerId = "a",
  id = `e${String(++seq).padStart(3, "0")}`,
): ResultEventInput {
  return {
    id,
    matchId,
    type,
    source: "INTERNAL",
    occurredAt: new Date(Date.UTC(2027, 0, 23, 10, minute)),
    payload: payload(winnerId),
  };
}

const winners = (events: ResultEventInput[]) =>
  Object.fromEntries(
    replayResultEvents(events).effective.map((r) => [
      r.matchId,
      (r.event.payload as { winnerId: string }).winnerId,
    ]),
  );

describe("replayResultEvents", () => {
  it("liste vide : aucun résultat, rien d'ignoré", () => {
    expect(replayResultEvents([])).toEqual({ effective: [], ignored: [] });
  });

  it("un résultat par match, le plus récent gagne", () => {
    const events = [event("m1", "ENTERED", 0, "a"), event("m1", "SYNCED", 5, "b")];
    expect(winners(events)).toEqual({ m1: "b" });
  });

  it("CORRECTED remplace ENTERED, qui est listé comme remplacé", () => {
    const entered = event("m1", "ENTERED", 0, "a");
    const corrected = event("m1", "CORRECTED", 3, "b");
    const outcome = replayResultEvents([entered, corrected, event("m2", "ENTERED", 1, "c")]);
    expect(outcome.effective.map((r) => [r.matchId, r.event.id])).toEqual([
      ["m1", corrected.id],
      ["m2", expect.any(String)],
    ]);
    expect(outcome.ignored).toEqual([
      { eventId: entered.id, matchId: "m1", reason: "superseded", supersededBy: corrected.id },
    ]);
  });

  it("DECLARED est ignoré, même plus récent", () => {
    const declared = event("m1", "DECLARED", 9, "b");
    const outcome = replayResultEvents([event("m1", "ENTERED", 0, "a"), declared]);
    expect(winners([event("m1", "ENTERED", 0, "a"), declared])).toEqual({ m1: "a" });
    expect(outcome.ignored).toEqual([
      { eventId: declared.id, matchId: "m1", reason: "declared", supersededBy: null },
    ]);
    expect(replayResultEvents([declared]).effective).toEqual([]);
  });

  it("CONFIRMED et IMPORTED sont effectifs", () => {
    expect(winners([event("m1", "CONFIRMED", 0, "a"), event("m2", "IMPORTED", 0, "b")])).toEqual({
      m1: "a",
      m2: "b",
    });
  });

  it("égalité de date : départagée par l'identifiant", () => {
    const events = [event("m1", "ENTERED", 4, "b", "e-b"), event("m1", "CORRECTED", 4, "a", "e-a")];
    expect(winners(events)).toEqual({ m1: "b" });
  });

  it("l'ordre de la liste fournie est sans effet", () => {
    const events = [
      event("m1", "ENTERED", 0, "a"),
      event("m2", "ENTERED", 1, "c"),
      event("m1", "CORRECTED", 2, "b"),
      event("m1", "DECLARED", 3, "a"),
      event("m2", "CORRECTED", 2, "d", "z"),
      event("m2", "CORRECTED", 2, "e", "y"),
    ];
    const expected = replayResultEvents(events);
    expect(expected.effective.map((r) => r.event.id)).toEqual([events[2]!.id, "z"]);
    for (const shuffled of [[...events].reverse(), [3, 1, 5, 0, 4, 2].map((i) => events[i]!)]) {
      expect(replayResultEvents(shuffled)).toEqual(expected);
    }
  });

  it("ne modifie pas les entrées (copie profonde)", () => {
    const events = [event("m1", "ENTERED", 0, "a"), event("m1", "CORRECTED", 1, "b")];
    const before = structuredClone(events);
    const outcome = replayResultEvents(events);
    (outcome.effective[0]!.event.payload.games[0]!.stats as Record<string, string>).carte = "X";
    expect(events).toEqual(before);
  });

  it("résultat lu à la source (IMPORTED, SYNCED) : la liste des manches peut être vide", () => {
    for (const type of ["IMPORTED", "SYNCED"] as const) {
      const imported = { ...event("m1", type, 0, "a"), payload: { ...payload("a"), games: [] } };
      expect(winners([imported])).toEqual({ m1: "a" });
    }
    // Une saisie interne garde la règle : au moins une manche
    const entered = { ...event("m1", "ENTERED", 0, "a"), payload: { ...payload("a"), games: [] } };
    expect(() => replayResultEvents([entered])).toThrow(/au moins une manche/);
  });

  it("accepte un payload sans participants (événements antérieurs à #49)", () => {
    const legacy = { ...event("m1", "ENTERED", 0), payload: { ...payload("a") } };
    delete (legacy.payload as { participants?: unknown }).participants;
    expect(winners([legacy])).toEqual({ m1: "a" });
  });

  it.each<[string, Partial<ResultEventInput>, string]>([
    ["sans match", { matchId: "" }, "unknown_match"],
    ["type inconnu", { type: "GUESSED" as ResultEventType }, "invalid_type"],
    ["date invalide", { occurredAt: new Date("pas une date") }, "invalid_date"],
    ["sans identifiant", { id: "" }, "missing_id"],
    ["payload vide", { payload: {} }, "invalid_payload"],
    ["sans manche", { payload: { ...payload("a"), games: [] } }, "invalid_payload"],
    ["gamesWon négatif", { payload: { ...payload("a"), gamesWon: [-1, 0] } }, "invalid_payload"],
    [
      "manche mal formée",
      { payload: { ...payload("a"), games: [{ scores: [1] }] } },
      "invalid_payload",
    ],
    [
      "vainqueur hors match",
      { payload: { ...payload("a"), participants: ["b", "c"] } },
      "invalid_payload",
    ],
  ])("refuse un événement invalide : %s", (_, patch, code) => {
    const bad = { ...event("m1", "ENTERED", 0), ...patch };
    let error: unknown;
    try {
      replayResultEvents([event("m2", "ENTERED", 0), bad]);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ResultEventError);
    expect((error as ResultEventError).code).toBe(code);
    expect((error as Error).message).toMatch(/refusé/);
  });

  it("refuse un match absent de l'étape quand la liste des matchs est fournie", () => {
    expect(() => replayResultEvents([event("m9", "ENTERED", 0)], { matchIds: ["m1"] })).toThrow(
      "le match m9 n'existe pas dans cette étape",
    );
  });
});

describe("retrait par la source (VOIDED, #57)", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 12, minute));
  const result = (winnerId: string) => ({ winnerId, gamesWon: [2, 0], games: [] });

  it("un VOIDED plus récent retire le résultat en vigueur ; rien n'est effacé", () => {
    const out = replayResultEvents([
      {
        id: "e1",
        matchId: "m1",
        type: "SYNCED",
        source: "STARTGG",
        occurredAt: at(1),
        payload: result("a"),
      },
      {
        id: "e2",
        matchId: "m1",
        type: "VOIDED",
        source: "STARTGG",
        occurredAt: at(2),
        payload: {},
      },
    ]);
    expect(out.effective).toEqual([]);
    expect(out.ignored).toEqual([
      { eventId: "e1", matchId: "m1", reason: "superseded", supersededBy: "e2" },
    ]);
  });

  it("un résultat plus récent qu'un VOIDED redevient le résultat en vigueur", () => {
    const out = replayResultEvents([
      {
        id: "e1",
        matchId: "m1",
        type: "IMPORTED",
        source: "STARTGG",
        occurredAt: at(1),
        payload: result("a"),
      },
      {
        id: "e2",
        matchId: "m1",
        type: "VOIDED",
        source: "STARTGG",
        occurredAt: at(2),
        payload: {},
      },
      {
        id: "e3",
        matchId: "m1",
        type: "SYNCED",
        source: "STARTGG",
        occurredAt: at(3),
        payload: result("b"),
      },
    ]);
    expect(out.effective.map((e) => e.event.id)).toEqual(["e3"]);
    expect(out.ignored.map((i) => [i.eventId, i.supersededBy])).toEqual([
      ["e1", "e3"],
      ["e2", "e3"],
    ]);
  });

  it("un VOIDED sans résultat antérieur ne change rien ; un autre match n'est pas touché", () => {
    const out = replayResultEvents([
      {
        id: "e1",
        matchId: "m2",
        type: "SYNCED",
        source: "STARTGG",
        occurredAt: at(1),
        payload: result("a"),
      },
      {
        id: "e2",
        matchId: "m1",
        type: "VOIDED",
        source: "STARTGG",
        occurredAt: at(2),
        payload: {},
      },
    ]);
    expect(out.effective.map((e) => e.event.id)).toEqual(["e1"]);
  });

  it("charge utile mal formée : refusée", () => {
    expect(() =>
      replayResultEvents([
        {
          id: "e1",
          matchId: "m1",
          type: "VOIDED",
          source: "STARTGG",
          occurredAt: at(1),
          payload: null,
        },
      ]),
    ).toThrow(ResultEventError);
    expect(() =>
      replayResultEvents([
        {
          id: "e1",
          matchId: "m1",
          type: "VOIDED",
          source: "STARTGG",
          occurredAt: at(1),
          payload: { reason: 3 },
        },
      ]),
    ).toThrow(/retrait de résultat mal formé/);
  });
});
