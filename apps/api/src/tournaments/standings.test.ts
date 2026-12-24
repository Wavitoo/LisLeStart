import { describe, expect, it } from "vitest";
import type { StageSnapshot, StoredMatch, StoredSlot } from "../matches/matches.repository";
import { standingGroups } from "./public-tournaments.service";

const slot = (participantId: string | null, score: number | null = null): StoredSlot => ({
  participantId,
  seed: null,
  isBye: participantId === null,
  from: null,
  fromResult: null,
  score,
});

const duel = (id: string, a: string, b: string | null, won?: [number, number]): StoredMatch =>
  ({
    id,
    stageId: "phase-1",
    round: 1,
    number: Number(id.slice(1)),
    bestOf: 1,
    status: won ? "done" : "scheduled",
    scheduledAt: null,
    startedAt: null,
    games: [],
    slots: [slot(a, won?.[0] ?? null), slot(b, won?.[1] ?? null)],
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
    games: [{ number: 1, scores: won, winnerSlot: won[0] > won[1] ? 0 : 1, stats: {} }],
  },
});

const stage = (format: StageSnapshot["format"], settings: Record<string, unknown>) =>
  ({
    id: "phase-1",
    order: 1,
    format,
    settings,
    tournament: { id: "tournoi-1", gameId: "jeu", source: "internal", readOnly: false },
    matches: [],
    events: [],
  }) as StageSnapshot;

const teams = ["f1", "f2", "f3", "f4", "f5"].map((id, i) => ({
  id,
  name: `Équipe ${i + 1}`,
  seed: i + 1,
}));

describe("classement public d'une étape", () => {
  it("ronde suisse jouée : un seul groupe sans nom, bilan des duels et points du moteur", () => {
    const swiss: StageSnapshot = {
      ...stage("swiss", { rounds: 1 }),
      matches: [
        duel("m1", "f1", "f2", [1, 0]),
        duel("m2", "f3", "f4", [0, 1]),
        duel("m3", "f5", null),
      ],
      events: [entered("m1", "f1", "f2", [1, 0]), entered("m2", "f3", "f4", [0, 1])],
    };
    const [group, ...others] = standingGroups(swiss, teams);
    expect(others).toEqual([]);
    expect(group?.name).toBeNull();
    const f1 = group?.rows.find((r) => r.participantId === "f1");
    const f2 = group?.rows.find((r) => r.participantId === "f2");
    expect(f1).toMatchObject({ name: "Équipe 1", wins: 1, losses: 0, draws: null });
    expect(f2).toMatchObject({ wins: 0, losses: 1 });
    expect(typeof f1?.points).toBe("number");
    expect(f1!.rank).toBeLessThan(f2!.rank);
  });

  it("élimination pas encore finie : aucun rang connu, aucun groupe", () => {
    const elim = stage("single_elimination", { bestOf: 1 });
    expect(standingGroups(elim, teams)).toEqual([]);
  });
});
