import type { BracketMatch, BracketRound, BracketStage, ScheduledMatch } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { dashboardRounds, findLiveMatch, latestResults, upNext } from "./dashboard";

const m = (id: string, status: BracketMatch["status"]): BracketMatch => ({
  id,
  number: 1,
  bestOf: 3,
  status,
  scheduledAt: null,
  slots: [],
  winnerId: null,
});
const r = (round: number, side: BracketRound["side"], matches: BracketMatch[]): BracketRound => ({
  round,
  label: `Tour ${round}`,
  matches,
  ...(side && { side }),
});
const stage = (id: string, rounds: BracketRound[]): BracketStage => ({
  id,
  name: id,
  format: "double_elimination",
  rounds,
});

describe("findLiveMatch", () => {
  it("trouve le premier match en direct, avec son tour et son étape", () => {
    const live = m("b", "live");
    const s = stage("s", [r(1, "winners", [m("a", "done")]), r(2, "winners", [live])]);
    expect(findLiveMatch([s])).toMatchObject({ stage: s, match: live });
  });

  it("renvoie null sans match en direct", () => {
    expect(findLiveMatch([stage("s", [r(1, undefined, [m("a", "done")])])])).toBeNull();
  });
});

describe("dashboardRounds", () => {
  const winners = [1, 2, 3, 4].map((n) => r(n, "winners", [m(`w${n}`, "done")]));
  const losers = [r(1, "losers", [m("l1", "live")])];

  it("garde les trois derniers tours de la partie du match en direct", () => {
    const s = stage("s", [...winners, ...losers]);
    expect(dashboardRounds([s], findLiveMatch([s]))).toEqual(losers);
  });

  it("sans match en direct, prend la première partie de la dernière étape", () => {
    const s = stage("s", winners);
    expect(dashboardRounds([stage("vide", []), s], null).map((x) => x.round)).toEqual([2, 3, 4]);
  });

  it("renvoie une liste vide sans arbre", () => {
    expect(dashboardRounds([], null)).toEqual([]);
  });
});

describe("upNext et latestResults", () => {
  const s = (id: string, status: ScheduledMatch["status"], at: string): ScheduledMatch => ({
    id,
    status,
    scheduledAt: at,
    stageName: "Phase finale",
    roundLabel: "Demie",
    station: null,
    slots: [],
    winnerId: null,
  });
  const schedule = [
    s("late", "scheduled", "2026-12-12T22:00:00Z"),
    s("soon", "called", "2026-12-12T21:00:00Z"),
    s("live", "live", "2026-12-12T20:30:00Z"),
    s("old", "done", "2026-12-12T19:00:00Z"),
    s("recent", "forfeit", "2026-12-12T20:00:00Z"),
  ];

  it("ordonne les prochains matchs du plus proche au plus lointain", () => {
    expect(upNext(schedule, 5).map((x) => x.id)).toEqual(["soon", "late"]);
  });

  it("ordonne les résultats du plus récent au plus ancien, forfaits compris", () => {
    expect(latestResults(schedule, 1).map((x) => x.id)).toEqual(["recent"]);
  });
});
