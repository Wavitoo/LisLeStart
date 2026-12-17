/**
 * Événements d'équipe et charge utile des forfaits (#45). Identifiants fictifs.
 */
import { describe, expect, it } from "vitest";
import { buildBracket, applyResults } from "./single-elimination.js";
import { replayResultEvents, ResultEventError, type ResultEventInput } from "./result-events.js";
import {
  deriveDisqualifications,
  disqualificationPolicies,
  TeamEventError,
  type TeamEventInput,
} from "./sanctions.js";

const at = (minute: number) => new Date(Date.UTC(2027, 0, 23, 10, minute));

const ev = (
  id: string,
  type: TeamEventInput["type"],
  minute: number,
  teamId = "t1",
  stageId: string | null = "s1",
  policy: "keep" | "void" = "keep",
): TeamEventInput => ({
  id,
  type,
  teamId,
  stageId,
  occurredAt: at(minute),
  payload: type === "DISQUALIFIED" ? { policy, reason: "Comportement" } : {},
});

describe("deriveDisqualifications", () => {
  it("aucune disqualification sans événement", () => {
    expect(deriveDisqualifications([], { stageId: "s1" }).size).toBe(0);
  });

  it("disqualification de phase : en vigueur pour cette phase seulement", () => {
    const events = [ev("e1", "DISQUALIFIED", 0)];
    expect(deriveDisqualifications(events, { stageId: "s1" }).get("t1")).toMatchObject({
      scope: "stage",
      policy: "keep",
      eventId: "e1",
    });
    expect(deriveDisqualifications(events, { stageId: "s2" }).size).toBe(0);
  });

  it("portée tournoi : toutes les phases, et elle l'emporte sur la phase", () => {
    const events = [
      ev("e1", "DISQUALIFIED", 0, "t1", "s1", "keep"),
      ev("e2", "DISQUALIFIED", 1, "t1", null, "void"),
    ];
    for (const stageId of ["s1", "s2"]) {
      expect(deriveDisqualifications(events, { stageId }).get("t1")).toMatchObject({
        scope: "tournament",
        policy: "void",
      });
    }
  });

  it("réintégration : rétablit l'état précédent, par portée", () => {
    const dq = ev("e1", "DISQUALIFIED", 0);
    const back = ev("e2", "REINSTATED", 5);
    expect(deriveDisqualifications([dq, back], { stageId: "s1" }).size).toBe(0);
    // Réintégrée puis disqualifiée de nouveau : la plus récente compte
    const again = ev("e3", "DISQUALIFIED", 9, "t1", "s1", "void");
    expect(deriveDisqualifications([again, back, dq], { stageId: "s1" }).get("t1")?.policy).toBe(
      "void",
    );
    // Réintégration de phase sans effet sur une disqualification de tournoi
    const t = ev("e4", "DISQUALIFIED", 0, "t1", null);
    expect(deriveDisqualifications([t, back], { stageId: "s1" }).has("t1")).toBe(true);
  });

  it("rejouer dans n'importe quel ordre donne le même état ; entrées non mutées", () => {
    const events = [
      ev("e1", "DISQUALIFIED", 0, "t1"),
      ev("e2", "LATE", 1, "t2"),
      ev("e3", "DISQUALIFIED", 2, "t2", null),
      ev("e4", "REINSTATED", 3, "t1"),
    ];
    const copy = structuredClone(events);
    const one = deriveDisqualifications(events, { stageId: "s1" });
    expect(deriveDisqualifications([...events].reverse(), { stageId: "s1" })).toEqual(one);
    expect(events).toEqual(copy);
    expect([...disqualificationPolicies(one)]).toEqual([["t2", "keep"]]);
  });

  it("réintégration : l'arbre redevient celui d'avant la disqualification", () => {
    const bracket = buildBracket(
      ["t1", "t2", "t3", "t4"].map((id, i) => ({ id, name: id, seed: i + 1 })),
    );
    const d = deriveDisqualifications([ev("e1", "DISQUALIFIED", 0), ev("e2", "REINSTATED", 1)], {
      stageId: "s1",
    });
    expect(applyResults(bracket, [], { disqualified: new Set(d.keys()) })).toEqual(
      applyResults(bracket, []),
    );
  });

  it("événement invalide : refusé avec un message en français", () => {
    const bad = { ...ev("e1", "DISQUALIFIED", 0), payload: { policy: "autre" } };
    expect(() => deriveDisqualifications([bad], { stageId: "s1" })).toThrow(TeamEventError);
    expect(() =>
      deriveDisqualifications([{ ...ev("e2", "LATE", 0), type: "PENALTY" as never }], {
        stageId: "s1",
      }),
    ).toThrow(/type « PENALTY » inconnu/);
  });
});

describe("charge utile d'un forfait (ResultEvent)", () => {
  const event = (type: ResultEventInput["type"], payload: unknown): ResultEventInput => ({
    id: "r1",
    matchId: "m1",
    type,
    source: "INTERNAL",
    occurredAt: at(0),
    payload,
  });
  const forfeit = {
    outcome: "forfeit",
    forfeitingId: "b",
    winnerId: "a",
    gamesWon: [2, 0],
    games: [],
    participants: ["a", "b"],
  };

  it("forfait et double forfait acceptés, sans manche", () => {
    expect(replayResultEvents([event("ENTERED", forfeit)]).effective).toHaveLength(1);
    const double = {
      outcome: "double_forfeit",
      winnerId: null,
      gamesWon: [0, 0],
      games: [],
      participants: ["a", "b"],
    };
    const out = replayResultEvents([event("CORRECTED", double)]);
    expect(out.effective[0]!.event.payload.winnerId).toBeNull();
  });

  it.each([
    ["vainqueur = équipe forfait", { ...forfeit, winnerId: "b" }],
    ["équipe forfait étrangère", { ...forfeit, forfeitingId: "z" }],
    [
      "avec des manches",
      { ...forfeit, games: [{ number: 1, scores: [1, 0], winnerSlot: 0, stats: {} }] },
    ],
    ["sans participants", { ...forfeit, participants: undefined }],
    ["nature inconnue", { ...forfeit, outcome: "abandon" }],
  ])("refusé : %s", (_label, payload) => {
    expect(() => replayResultEvents([event("ENTERED", payload)])).toThrow(ResultEventError);
  });

  it("refusé sur un import : la source fournit déjà son état", () => {
    expect(() => replayResultEvents([event("IMPORTED", forfeit)])).toThrow(
      /saisie ou une correction/,
    );
  });

  it("sans « outcome », une saisie sans manche reste refusée (comportement d'avant #45)", () => {
    const plain = { ...forfeit } as Record<string, unknown>;
    delete plain.outcome;
    delete plain.forfeitingId;
    expect(() => replayResultEvents([event("ENTERED", plain)])).toThrow(/au moins une manche/);
  });
});
