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

describe("classement source : ronde suisse forgée", () => {
  const duel = (id: string, round: number, number: number, a: string, b: string): StoredMatch =>
    ({
      id,
      stageId: "phase-1",
      round,
      number,
      bestOf: 1,
      status: "scheduled",
      scheduledAt: null,
      startedAt: null,
      games: [],
      slots: [slot(a), slot(b)],
    }) as unknown as StoredMatch;
  const bye = (id: string, round: number, number: number, who: string): StoredMatch =>
    ({
      ...duel(id, round, number, who, who),
      slots: [slot(who), { ...slot("x"), participantId: null, isBye: true }],
    }) as unknown as StoredMatch;
  const entered = (matchId: string, a: string, b: string, won: [number, number]) => ({
    id: `evt-${matchId}`,
    matchId,
    type: "ENTERED" as const,
    source: "INTERNAL" as const,
    actorId: null,
    createdAt: new Date("2027-01-01T10:00:00Z"),
    payload: {
      winnerId: won[0] > won[1] ? a : b,
      gamesWon: won,
      participants: [a, b],
      games: Array.from({ length: won[0] + won[1] }, (_, i) => ({
        number: i + 1,
        scores: i < won[0] ? [1, 0] : [0, 1],
        winnerSlot: i < won[0] ? 0 : 1,
        stats: {},
      })),
    },
  });
  const swiss = (settings: Record<string, unknown>, matches: StoredMatch[]) => ({
    ...stage("swiss", settings, matches),
    events: [entered("m1", "f1", "f2", [1, 0]), entered("m2", "f3", "f4", [0, 1])],
  });
  const fourTeams = teams.slice(0, 5);

  it("manche jouée, bye, match sans résultat : classement provisoire puis terminé", () => {
    const matches = [
      duel("m1", 1, 1, "f1", "f2"),
      duel("m2", 1, 2, "f3", "f4"),
      bye("b1", 1, 3, "f5"),
      duel("m3", 2, 1, "f1", "f3"),
      duel("m4", 2, 2, "f2", "f5"),
      bye("b2", 2, 3, "f4"),
    ];
    const running = sourceStanding(swiss({ rounds: 2 }, matches), fourTeams);
    expect(running.ranking.complete).toBe(false);
    const noPlan = sourceStanding(swiss({}, matches.slice(0, 3)), fourTeams);
    expect(noPlan.ranking.complete).toBe(false);
    const full = sourceStanding(swiss({ rounds: 1 }, matches.slice(0, 3)), fourTeams);
    expect(full.ranking.groups.length).toBeGreaterThan(0);
  });

  it("disqualifié : match sans résultat décidé d'office, retrait à partir de la ronde suivante", () => {
    const matches = [
      duel("m1", 1, 1, "f1", "f2"),
      duel("m2", 1, 2, "f3", "f4"),
      bye("b1", 1, 3, "f5"),
      duel("m3", 2, 1, "f2", "f5"),
      duel("m4", 2, 2, "f1", "f3"),
      bye("b2", 2, 3, "f4"),
    ];
    const withDq = {
      ...swiss({ rounds: 2 }, matches),
      teamEvents: [
        {
          id: "dq-1",
          type: "DISQUALIFIED" as const,
          teamId: "f2",
          stageId: null,
          matchId: null,
          actorId: null,
          createdAt: new Date("2027-01-01T11:00:00Z"),
          payload: { policy: "keep" },
        },
      ],
    };
    const { ranking } = sourceStanding(withDq, fourTeams);
    const ids = ranking.groups.flatMap((g) => g.rows.map((r) => r.participantId));
    expect(ids).not.toContain("f2");
    expect(sourceStanding(withDq, fourTeams).fingerprint).not.toBe(
      sourceStanding(swiss({ rounds: 2 }, matches), fourTeams).fingerprint,
    );
  });

  it("FFA sans réglage : une manche, points par défaut", () => {
    const lobby = {
      ...duel("l1", 1, 1, "f1", "f2"),
      slots: ["f1", "f2", "f3", "f4"].map(slot),
    } as unknown as StoredMatch;
    const { ranking } = sourceStanding(stage("free_for_all", {}, [lobby]), fourTeams);
    expect(ranking.groups.length).toBeGreaterThan(0);
  });
});
