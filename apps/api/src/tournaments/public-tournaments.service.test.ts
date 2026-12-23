import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { PublicTournamentsService, winnerOf } from "./public-tournaments.service";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const clock = { now: () => NOW } as never;

const summary = (over: Record<string, unknown> = {}) => ({
  id: "t1",
  name: "Tournoi fictif",
  source: "INTERNAL",
  location: "ONLINE",
  startsAt: NOW,
  endsAt: NOW,
  game: { name: "Jeu fictif" },
  _count: { teams: 2 },
  ...over,
});

const row = (
  id: string,
  round: number,
  number: number,
  slots: unknown[],
  over: Record<string, unknown> = {},
) => ({
  id,
  stageId: "s1",
  round,
  number,
  bestOf: 3,
  status: "SCHEDULED",
  scheduledAt: null,
  startedAt: null,
  slots,
  games: [],
  station: null,
  sourceRemovedAt: null,
  lockedAt: null,
  scheduleSource: null,
  ...over,
});

const slot = (participantId: string | null, score: number | null = null, extra = {}) => ({
  participantId,
  seed: null,
  isBye: false,
  score,
  ...extra,
});

const make = (prisma: Record<string, unknown>, matches?: unknown) =>
  new PublicTournamentsService({ tournament: prisma } as never, clock, matches as never);

describe("PublicTournamentsService", () => {
  it("list : filtre et ordre selon le statut", async () => {
    const findMany = vi.fn(async () => [summary()]);
    const s = make({ findMany });
    for (const status of ["live", "upcoming", "finished", "all"] as const) {
      const res = await s.list(status);
      expect(res.tournaments[0]!.game).toBe("Jeu fictif");
    }
    const wheres = findMany.mock.calls.map(
      (c) => (c as unknown as [{ where: object; orderBy: object[] }])[0],
    );
    expect(wheres[0]!.where).toHaveProperty("startsAt.lte");
    expect(wheres[1]!.orderBy[0]).toEqual({ startsAt: "asc" });
    expect(wheres[2]!.where).toHaveProperty("endsAt.lt");
    expect(wheres[3]!.where).toEqual({ isPublic: true });
    // Sans horloge injectée : l'heure système
    const res = await new PublicTournamentsService({ tournament: { findMany } } as never).list(
      "all",
    );
    expect(res.serverTime).toEqual(expect.any(String));
  });

  it("detail : mode, BO de la finale, 404 sur un tournoi privé", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        ...summary(),
        teamSize: 3,
        capacity: 8,
        description: null,
        stages: [
          { id: "s1", order: 1, format: "SWISS", matches: [] },
          {
            id: "s2",
            order: 2,
            format: "SINGLE_ELIMINATION",
            matches: [
              { round: 1, bestOf: 3 },
              { round: 2, bestOf: 5 },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        ...summary(),
        teamSize: 1,
        capacity: 8,
        description: "",
        stages: [],
      })
      .mockResolvedValueOnce(null);
    const s = make({ findFirst });
    expect(await s.detail("t1", true)).toMatchObject({ participantMode: "team", finalBestOf: 5 });
    expect(await s.detail("t1")).toMatchObject({
      participantMode: "solo",
      finalBestOf: null,
      stages: [],
    });
    await expect(s.detail("absent")).rejects.toBeInstanceOf(NotFoundException);
    expect(findFirst.mock.calls[0]![0]).toMatchObject({ where: { id: "t1" } });
    expect(findFirst.mock.calls[1]![0]).toMatchObject({ where: { isPublic: true } });
  });

  it("participants : check-in selon la clôture, taille d'équipe", async () => {
    const teams = [
      { id: "a", name: "A", seed: 1, checkedIn: true, _count: { members: 3 } },
      { id: "b", name: "B", seed: null, checkedIn: false, _count: { members: 2 } },
    ];
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({ teamSize: 3, checkInClosesAt: NOW, teams })
      .mockResolvedValueOnce({ teamSize: 1, checkInClosesAt: null, teams })
      .mockResolvedValueOnce(null);
    const s = make({ findFirst });
    const team = await s.participants("t1");
    expect(team.participants.map((p) => [p.checkIn, p.rosterSize])).toEqual([
      ["checked_in", 3],
      ["absent", 2],
    ]);
    const solo = await s.participants("t1");
    expect(solo.participants.map((p) => [p.checkIn, p.rosterSize])).toEqual([
      ["checked_in", null],
      ["pending", null],
    ]);
    await expect(s.participants("absent")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("bracket : tours, poste, emplacements à venir et côtés d'une double élimination importée", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        ...summary({ source: "STARTGG" }),
        teams: [{ id: "a", name: "A" }],
        stages: [
          {
            id: "s1",
            order: 1,
            format: "SINGLE_ELIMINATION",
            settings: {},
            matches: [
              row("m1", 1, 1, [slot("a", 2), slot("b", 0)], {
                status: "DONE",
                station: { name: "Poste 1" },
                scheduledAt: NOW,
              }),
              row("m2", 1, 2, [slot("c"), slot("d")]),
              row("m3", 2, 1, [
                slot(null, null, { from: { round: 1, number: 1 }, fromResult: "winner" }),
                slot(null, null, { from: { round: 1, number: 2 }, fromResult: "loser" }),
              ]),
            ],
          },
          {
            id: "s2",
            order: 2,
            format: "DOUBLE_ELIMINATION",
            settings: { winnersRoundCount: 2 },
            matches: [1, 2, 3, 4].map((r) => row(`d${r}`, r, 1, [slot("a"), slot(null)])),
          },
          {
            id: "s3",
            order: 3,
            format: "DOUBLE_ELIMINATION",
            settings: null,
            matches: [1, 2].map((r) => row(`e${r}`, r, 1, [slot("a"), slot(null)])),
          },
        ],
      })
      .mockResolvedValueOnce(null);
    const s = make({ findFirst });
    const res = await s.bracket("t1");
    const [single, double, guessed] = res.stages;
    expect(single!.rounds).toHaveLength(2);
    expect(single!.rounds[0]!.matches[0]).toMatchObject({
      winnerId: "a",
      station: "Poste 1",
      slots: [{ name: "A" }, { name: null }],
    });
    expect(single!.rounds[1]!.matches[0]!.slots.map((x) => x.placeholder)).toEqual([
      "Vainqueur tour 1, match 1",
      "Perdant tour 1, match 2",
    ]);
    expect(double!.rounds.map((r) => r.side)).toEqual(["winners", "winners", "losers", "losers"]);
    expect(guessed!.rounds.map((r) => r.side)).toEqual(["winners", "winners"]);
    await expect(s.bracket("absent")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("bracket : double élimination interne illisible, affichée sans côté", async () => {
    const findFirst = vi.fn(async () => ({
      ...summary(),
      teams: [],
      stages: [
        {
          id: "s1",
          order: 1,
          format: "DOUBLE_ELIMINATION",
          settings: {},
          matches: [row("x", 1, 1, [slot("a"), slot("b")])],
        },
        { id: "s2", order: 2, format: "DOUBLE_ELIMINATION", settings: {}, matches: [] },
      ],
    }));
    const res = await make({ findFirst }).bracket("t1");
    expect(res.stages[0]!.rounds[0]!.side).toBeUndefined();
    expect(res.stages[1]!.rounds).toEqual([]);
  });

  it("standings : 404 sans dépôt de matchs, phases vides ou incohérentes omises", async () => {
    const findFirst = vi.fn(async () => ({
      teams: [{ id: "a", name: "A", seed: 1 }],
      stages: [
        { id: "vide", order: 1 },
        { id: "absente", order: 2 },
        { id: "cassée", order: 3 },
      ],
    }));
    await expect(make({ findFirst }).standings("t1")).rejects.toBeInstanceOf(NotFoundException);
    const matches = {
      findStage: vi.fn(async (id: string) =>
        id === "vide"
          ? { matches: [] }
          : id === "absente"
            ? null
            : { format: "inconnu", settings: null, matches: [{ slots: null }] },
      ),
    };
    expect(await make({ findFirst }, matches).standings("t1")).toEqual({ stages: [] });
    await expect(
      make({ findFirst: async () => null }, matches).standings("t1"),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("winnerOf : seulement un duel terminé avec un meneur unique", () => {
    const m = (status: string, a: number | null, b: number | null) =>
      ({ status, slots: [slot("a", a), slot("b", b)] }) as never;
    expect(winnerOf(m("live", 2, 0))).toBeNull();
    expect(winnerOf(m("done", 1, 1))).toBeNull();
    expect(winnerOf(m("forfeit", null, 0))).toBe("b");
  });
});
