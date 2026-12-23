import type { BracketStage } from "@lislestart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHttpPublicApi,
  PublicApiError,
  toScheduledMatches,
  type ApiSchedule,
} from "./public-api";

const stages: BracketStage[] = [
  {
    id: "s1",
    name: "Phase 1",
    format: "single_elimination",
    rounds: [
      {
        round: 1,
        label: "Demi-finales",
        matches: [
          {
            id: "m1",
            number: 1,
            bestOf: 3,
            status: "done",
            scheduledAt: "2027-01-23T10:00:00.000Z",
            slots: [
              { participantId: "a", name: "Alpha", seed: 1, score: 2, isBye: false },
              { participantId: "b", name: "Bravo", seed: 4, score: 0, isBye: false },
            ],
            winnerId: "a",
          },
        ],
      },
      {
        round: 2,
        label: "Finale",
        matches: [
          {
            id: "m3",
            number: 1,
            bestOf: 3,
            status: "scheduled",
            scheduledAt: null,
            slots: [
              { participantId: "a", name: "Alpha", seed: 1, score: null, isBye: false },
              {
                participantId: null,
                name: null,
                seed: null,
                score: null,
                isBye: false,
                placeholder: "Vainqueur demie 2",
              },
            ],
            winnerId: null,
          },
        ],
      },
    ],
  },
];

const schedule: ApiSchedule = {
  days: [
    {
      rounds: [
        {
          matches: [
            {
              matchId: "m1",
              status: "done",
              scheduledAt: "2027-01-23T10:00:00.000Z",
              station: { name: "Table 1" },
              participants: [
                { teamId: "a", name: "Alpha" },
                { teamId: "b", name: "Bravo" },
              ],
            },
            {
              matchId: "m3",
              status: "scheduled",
              scheduledAt: "2027-01-23T14:00:00.000Z",
              station: null,
              participants: [{ teamId: "a", name: "Alpha" }, null],
            },
          ],
        },
      ],
    },
  ],
  unscheduled: [],
};

describe("planning : horaires de l'API complétés par l'arbre", () => {
  it("étape, tour, scores, vainqueur et emplacement à déterminer", () => {
    expect(toScheduledMatches(schedule, stages)).toEqual([
      {
        id: "m1",
        stageName: "Phase 1",
        roundLabel: "Demi-finales",
        scheduledAt: "2027-01-23T10:00:00.000Z",
        station: "Table 1",
        status: "done",
        slots: [
          { participantId: "a", name: "Alpha", score: 2, placeholder: null },
          { participantId: "b", name: "Bravo", score: 0, placeholder: null },
        ],
        winnerId: "a",
      },
      {
        id: "m3",
        stageName: "Phase 1",
        roundLabel: "Finale",
        scheduledAt: "2027-01-23T14:00:00.000Z",
        station: null,
        status: "scheduled",
        slots: [
          { participantId: "a", name: "Alpha", score: null, placeholder: null },
          { participantId: null, name: null, score: null, placeholder: "Vainqueur demie 2" },
        ],
        winnerId: null,
      },
    ]);
  });

  it("un match absent de l'arbre garde ses horaires, sans étape ni score", () => {
    const [match] = toScheduledMatches(schedule, []);
    expect(match).toMatchObject({ id: "m1", stageName: "", roundLabel: "", winnerId: null });
  });
});

describe("client HTTP de la lecture publique", () => {
  const urls: string[] = [];
  afterEach(() => {
    urls.length = 0;
    vi.unstubAllGlobals();
  });
  const respond = (bodies: Record<string, unknown>, status = 200) =>
    vi.fn(async (url: string) => {
      urls.push(url);
      const path = new URL(url).pathname;
      return new Response(JSON.stringify(bodies[path] ?? {}), { status });
    });
  const api = createHttpPublicApi("http://api");

  it("liste, détail, arbre, participants, classement et planning", async () => {
    vi.stubGlobal(
      "fetch",
      respond({
        "/tournaments": { serverTime: "x", tournaments: [{ id: "t1" }] },
        "/tournaments/t1": { id: "t1" },
        "/tournaments/t1/bracket": { stages },
        "/tournaments/t1/participants": { participantMode: "solo", participants: [] },
        "/tournaments/t1/standings": { stages: [{ stageId: "s1" }] },
        "/tournaments/t1/schedule": schedule,
      }),
    );
    expect(await api.list()).toEqual([{ id: "t1" }]);
    expect(await api.tournament("t1")).toEqual({ id: "t1" });
    expect(await api.bracket("t1")).toEqual(stages);
    expect((await api.participants("t1")).participantMode).toBe("solo");
    expect(await api.standings("t1")).toEqual([{ stageId: "s1" }]);
    expect((await api.schedule("t1")).map((m) => m.id)).toEqual(["m1", "m3"]);
    expect(urls).toContain("http://api/tournaments/t1/schedule");
  });

  it("tournoi inconnu : null ; autre erreur : PublicApiError avec le statut", async () => {
    vi.stubGlobal("fetch", respond({}, 404));
    expect(await api.tournament("x")).toBeNull();
    await expect(api.bracket("x")).rejects.toEqual(new PublicApiError(404));
  });

  it("API injoignable : PublicApiError sans statut", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(api.list()).rejects.toMatchObject({ status: null });
  });
});
