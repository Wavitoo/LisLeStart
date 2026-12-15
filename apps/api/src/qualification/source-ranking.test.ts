import { describe, expect, it } from "vitest";
import type { StageSnapshot, StoredMatch, StoredSlot } from "../matches/matches.repository";
import { sourceShape, sourceStanding } from "./source-ranking";
import { qualificationFields, withoutQualificationSettings } from "./stage-settings";

const slot = (participantId: string): StoredSlot => ({
  participantId,
  seed: null,
  isBye: false,
  from: null,
  fromResult: null,
  score: null,
});

const stage = (
  format: StageSnapshot["format"],
  settings: Record<string, unknown>,
  matches: StoredMatch[] = [],
): StageSnapshot => ({
  id: "phase-1",
  order: 1,
  format,
  settings,
  tournament: { id: "tournoi-1", gameId: "jeu", source: "internal", readOnly: false },
  matches,
  events: [],
});

const teams = Array.from({ length: 8 }, (_, i) => ({
  id: `f${i + 1}`,
  name: `Équipe ${i + 1}`,
  seed: i + 1,
}));

describe("classement source : FFA (forme de stockage #43)", () => {
  it("un lobby par match, une manche = MatchGame.result.ranking ; terminé quand toutes les manches sont jouées", () => {
    const ranking = ["f3", "f1", "f2", "f4"];
    const lobby = (id: string, number: number, ids: string[], games: string[][]): StoredMatch => ({
      id,
      stageId: "phase-1",
      round: 1,
      number,
      bestOf: 1,
      status: "done",
      scheduledAt: null,
      startedAt: null,
      slots: ids.map(slot),
      games: games.map((r, i) => ({
        number: i + 1,
        scores: [0, 0],
        winnerSlot: 0,
        stats: {},
        ranking: r,
      })),
    });
    const ffa = stage("free_for_all", { lobbySize: 4, rounds: 2, placementPoints: [10, 6, 3, 1] }, [
      lobby("m1", 1, ["f1", "f2", "f3", "f4"], [ranking, ranking]),
      lobby("m2", 2, ["f5", "f6", "f7", "f8"], [["f5", "f6", "f7", "f8"]]),
    ]);
    const { ranking: result, fingerprint } = sourceStanding(ffa, teams);
    expect(result.complete).toBe(false); // le lobby B n'a joué qu'une manche sur 2
    expect(result.groups.map((g) => g.id)).toEqual(["A", "B"]);
    expect(result.groups[0]!.rows.map((r) => [r.participantId, r.rank, r.stats.points])).toEqual([
      ["f3", 1, 20],
      ["f1", 2, 12],
      ["f2", 3, 6],
      ["f4", 4, 2],
    ]);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceShape(ffa, teams, 8)).toEqual({
      groups: [
        { id: "A", size: 4 },
        { id: "B", size: 4 },
      ],
    });
  });
});

describe("forme du classement source avant génération", () => {
  it("poules sans affectation enregistrée : serpentin du moteur (tailles à 1 près)", () => {
    expect(sourceShape(stage("round_robin", { groups: 3 }), teams, 10)).toEqual({
      groups: [
        { id: "A", size: 3 },
        { id: "B", size: 3 },
        { id: "C", size: 4 },
      ],
    });
  });

  it("élimination non générée : un classement unique, aucun qualifié connu", () => {
    const elim = stage("single_elimination", { bestOf: 1 });
    expect(sourceShape(elim, teams, 8)).toEqual({ groups: [{ id: "A", size: 8 }] });
    expect(sourceStanding(elim, teams).ranking).toMatchObject({
      complete: false,
      provisional: false,
    });
  });
});

describe("réglages de phase (#43)", () => {
  it("duplication : les clés de qualification ne sont jamais recopiées", () => {
    const settings = {
      bestOf: 3,
      seeding: "manual",
      qualification: { sourceStageId: "x" },
      seedingOrder: ["a"],
      generation: { generatedAt: "2026-12-14T18:00:00.000Z" },
    };
    expect(withoutQualificationSettings(settings)).toEqual({ bestOf: 3, seeding: "manual" });
    expect(settings.qualification).toBeDefined(); // entrée non modifiée
  });

  it("lecture : champs absents sur une phase jamais configurée (réponse inchangée)", () => {
    expect(qualificationFields({ bestOf: 1, seeding: "auto" })).toEqual({});
    expect(qualificationFields({ seeding: "manual", seedingOrder: ["a", "b"] })).toEqual({
      qualification: null,
      seedingMode: "MANUAL",
    });
  });
});
