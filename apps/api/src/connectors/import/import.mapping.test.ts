import { describe, expect, it } from "vitest";
import type { ConnectorWarning, ImportedMatch } from "../connector.types";
import { matchRow, resultPayload } from "./import.mapping";

const match = (over: Partial<ImportedMatch> = {}): ImportedMatch => ({
  externalId: "m1",
  groupRef: "g",
  round: 1,
  number: 1,
  bracket: null,
  bestOf: 3,
  status: "scheduled",
  scheduledAt: null,
  startedAt: null,
  slots: [
    { participantRef: "a", seed: 1, isBye: false, from: null, fromResult: null },
    { participantRef: "b", seed: 2, isBye: false, from: null, fromResult: null },
  ],
  winnerRef: null,
  gamesWon: null,
  games: [],
  ...over,
});
const teamOf = (ref: string | null) => (ref === null ? null : `team-${ref}`);
const now = new Date("2027-01-01T10:00:00Z");

describe("ligne d'un match importé", () => {
  it("terminé sans résultat exploitable : « en cours » avec avertissement", () => {
    const warnings: ConnectorWarning[] = [];
    const row = matchRow(match({ status: "done", winnerRef: null }), teamOf, now, warnings);
    expect(row.status).toBe("live");
    expect(warnings.map((w) => w.code)).toContain("result_missing");
  });

  it("commencé sans date de début : l'heure du serveur fait foi", () => {
    const warnings: ConnectorWarning[] = [];
    const row = matchRow(match({ status: "live" }), teamOf, now, warnings);
    expect(row.startedAt).toEqual(now);
  });
});

describe("résultat normalisé", () => {
  it("aucun résultat : match non terminé, sans vainqueur ou sans score", () => {
    expect(resultPayload(match(), teamOf, new Set())).toBeNull();
    expect(resultPayload(match({ status: "done", winnerRef: "a" }), teamOf, new Set())).toBeNull();
    expect(
      resultPayload(match({ status: "done", gamesWon: [2, 0] }), teamOf, new Set()),
    ).toBeNull();
  });

  it("vainqueur et score connus : charge utile complète", () => {
    const payload = resultPayload(
      match({
        status: "done",
        winnerRef: "a",
        gamesWon: [2, 0],
        games: [
          { number: 1, scores: [1, 0], winnerSlot: 0, stats: {} },
          { number: 2, scores: [1, 0], winnerSlot: 0, stats: {} },
        ],
      }),
      teamOf,
      new Set(),
    );
    expect(payload).toMatchObject({ winnerId: "team-a", gamesWon: [2, 0] });
  });
});
