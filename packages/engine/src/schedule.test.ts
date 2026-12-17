import { describe, expect, it } from "vitest";
import {
  blockingConflicts,
  detectScheduleConflicts,
  differsByAMinute,
  effectiveSchedule,
  ScheduleError,
  shiftSchedule,
  suggestStations,
  type ConflictSlot,
  type SchedulableMatch,
} from "./index.js";

const at = (hhmm: string, day = "20") => new Date(`2026-12-${day}T${hhmm}:00.000Z`);

const match = (over: Partial<SchedulableMatch> = {}): SchedulableMatch => ({
  id: "m1",
  stageId: "phase-1",
  round: 1,
  number: 1,
  scheduledAt: null,
  scheduleSource: null,
  estimatedDurationMinutes: null,
  ...over,
});

const defaults = { gameMinutes: null, fallbackMinutes: 30 };

describe("effectiveSchedule : hiérarchie match > tour > phase > jeu > constante", () => {
  it("sans rien : aucun début, durée constante", () => {
    expect(effectiveSchedule([match()], [], defaults)).toEqual([
      {
        matchId: "m1",
        startsAt: null,
        durationMinutes: 30,
        endsAt: null,
        startSource: null,
        durationSource: "default",
      },
    ]);
  });

  it("durée : jeu, puis phase, puis tour, puis match", () => {
    const round = { stageId: "phase-1", round: 1, startsAt: at("10:00"), durationMinutes: 40 };
    const of = (m: SchedulableMatch, rounds = [round]) =>
      effectiveSchedule([m], rounds, {
        gameMinutes: 20,
        fallbackMinutes: 30,
        stageMinutes: { "phase-1": 25 },
      })[0]!;
    expect(
      effectiveSchedule([match()], [], { gameMinutes: 20, fallbackMinutes: 30 })[0]!,
    ).toMatchObject({ durationMinutes: 20, durationSource: "game" });
    expect(of(match(), [])).toMatchObject({ durationMinutes: 25, durationSource: "stage" });
    expect(of(match())).toMatchObject({ durationMinutes: 40, durationSource: "round" });
    expect(of(match({ estimatedDurationMinutes: 55 }))).toMatchObject({
      durationMinutes: 55,
      durationSource: "match",
    });
  });

  it("début : celui du tour, sauf un horaire MANUAL sur le match", () => {
    const rounds = [{ stageId: "phase-1", round: 1, startsAt: at("10:00"), durationMinutes: null }];
    const [fromRound, manual] = effectiveSchedule(
      [
        match({ id: "a", scheduledAt: at("10:00"), scheduleSource: "ROUND" }),
        match({ id: "b", scheduledAt: at("11:15"), scheduleSource: "MANUAL" }),
      ],
      rounds,
      defaults,
    );
    expect(fromRound).toMatchObject({
      startsAt: at("10:00"),
      endsAt: at("10:30"),
      startSource: "round",
    });
    expect(manual).toMatchObject({
      startsAt: at("11:15"),
      endsAt: at("11:45"),
      startSource: "match",
    });
  });

  it("match importé ou ancien (source null) : l'horaire enregistré fait foi", () => {
    const [m] = effectiveSchedule([match({ scheduledAt: at("09:00") })], [], defaults);
    expect(m).toMatchObject({ startsAt: at("09:00"), startSource: "match" });
  });

  it("MANUAL sans horaire : aucun début, même si le tour en a un", () => {
    const rounds = [{ stageId: "phase-1", round: 1, startsAt: at("10:00"), durationMinutes: null }];
    const [m] = effectiveSchedule([match({ scheduleSource: "MANUAL" })], rounds, defaults);
    expect(m!.startsAt).toBeNull();
  });

  it("le tour d'une autre phase ne s'applique pas", () => {
    const rounds = [{ stageId: "phase-2", round: 1, startsAt: at("10:00"), durationMinutes: null }];
    expect(effectiveSchedule([match()], rounds, defaults)[0]!.startsAt).toBeNull();
  });

  it("refuse une durée invalide ou une date invalide", () => {
    expect(() => effectiveSchedule([match({ estimatedDurationMinutes: 0 })], [], defaults)).toThrow(
      ScheduleError,
    );
    expect(() => effectiveSchedule([match({ scheduledAt: new Date("x") })], [], defaults)).toThrow(
      ScheduleError,
    );
  });

  it("pure et idempotente : entrée intacte, même sortie", () => {
    const input = [match({ scheduledAt: at("10:00"), scheduleSource: "MANUAL" })];
    const copy = structuredClone(input);
    const first = effectiveSchedule(input, [], defaults);
    expect(effectiveSchedule(input, [], defaults)).toEqual(first);
    expect(input).toEqual(copy);
  });
});

const slot = (over: Partial<ConflictSlot> & { matchId: string }): ConflictSlot => ({
  stageId: "phase-1",
  round: 1,
  branch: "main",
  startsAt: at("10:00"),
  endsAt: at("10:30"),
  stationId: null,
  teamIds: [],
  ...over,
});

describe("detectScheduleConflicts", () => {
  it("poste : chevauchement exact → erreur", () => {
    const conflicts = detectScheduleConflicts({
      slots: [slot({ matchId: "a", stationId: "p1" }), slot({ matchId: "b", stationId: "p1" })],
      window: null,
    });
    expect(conflicts).toEqual([
      { code: "STATION_OVERLAP", severity: "error", matchIds: ["a", "b"], stationId: "p1" },
    ]);
  });

  it("poste : bornes adjacentes sans conflit", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "a", stationId: "p1" }),
        slot({ matchId: "b", stationId: "p1", startsAt: at("10:30"), endsAt: at("11:00") }),
      ],
      window: null,
    });
    expect(conflicts).toEqual([]);
  });

  it("poste : chevauchement partiel, postes différents sans conflit", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "a", stationId: "p1" }),
        slot({ matchId: "b", stationId: "p1", startsAt: at("10:29"), endsAt: at("11:00") }),
        slot({ matchId: "c", stationId: "p2" }),
      ],
      window: null,
    });
    expect(conflicts.map((c) => c.matchIds)).toEqual([["a", "b"]]);
  });

  it("équipe connue dans deux matchs qui se chevauchent → erreur", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "a", teamIds: ["equipe-1", "equipe-2"] }),
        slot({ matchId: "b", teamIds: ["equipe-3", "equipe-1"], startsAt: at("10:15") }),
        slot({ matchId: "c", teamIds: ["equipe-4"] }),
      ],
      window: null,
    });
    expect(conflicts).toEqual([
      { code: "TEAM_OVERLAP", severity: "error", matchIds: ["a", "b"], teamId: "equipe-1" },
    ]);
    expect(blockingConflicts(conflicts)).toHaveLength(1);
  });

  it("match planifié avant la fin estimée de son match d'alimentation → avertissement", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "demi", round: 1 }),
        slot({ matchId: "finale", round: 2, startsAt: at("10:20"), endsAt: at("10:50") }),
      ],
      feeds: [{ fromMatchId: "demi", toMatchId: "finale" }],
      window: null,
    });
    expect(conflicts).toContainEqual({
      code: "BEFORE_FEEDER_END",
      severity: "warning",
      matchIds: ["demi", "finale"],
    });
    expect(blockingConflicts(conflicts)).toEqual([]);
  });

  it("alimentation : à la fin exacte, aucun avertissement", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "demi" }),
        slot({ matchId: "finale", round: 2, startsAt: at("10:30"), endsAt: at("11:00") }),
      ],
      feeds: [{ fromMatchId: "demi", toMatchId: "finale" }],
      window: null,
    });
    expect(conflicts).toEqual([]);
  });

  it("hors des dates du tournoi → avertissement", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "tot", startsAt: at("08:00"), endsAt: at("08:30") }),
        slot({ matchId: "tard", startsAt: at("17:45"), endsAt: at("18:15") }),
        slot({ matchId: "ok", startsAt: at("12:00"), endsAt: at("12:30") }),
      ],
      window: { startsAt: at("09:00"), endsAt: at("18:00") },
    });
    expect(conflicts.filter((c) => c.code === "OUTSIDE_TOURNAMENT").map((c) => c.matchIds)).toEqual(
      [["tard"], ["tot"]],
    );
  });

  it("tour ultérieur avant un tour antérieur de la même branche → avertissement", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "t1", round: 1, startsAt: at("11:00"), endsAt: at("11:30") }),
        slot({ matchId: "t2", round: 2, startsAt: at("10:00"), endsAt: at("10:30") }),
        // Autre branche : jamais comparée
        slot({
          matchId: "perdants",
          round: 3,
          branch: "losers",
          startsAt: at("09:00"),
          endsAt: at("09:30"),
        }),
      ],
      window: null,
    });
    expect(conflicts).toEqual([
      { code: "ROUND_ORDER", severity: "warning", matchIds: ["t1", "t2"] },
    ]);
  });

  it("un match sans horaire n'est jamais en conflit", () => {
    const conflicts = detectScheduleConflicts({
      slots: [
        slot({ matchId: "a", stationId: "p1", teamIds: ["x"] }),
        slot({ matchId: "b", stationId: "p1", teamIds: ["x"], startsAt: null, endsAt: null }),
      ],
      window: { startsAt: at("12:00"), endsAt: at("13:00") },
    });
    expect(conflicts.map((c) => c.matchIds)).toEqual([["a"]]);
  });

  it("déterministe : l'ordre d'entrée ne change pas la sortie", () => {
    const slots = [
      slot({ matchId: "c", stationId: "p1", teamIds: ["x"] }),
      slot({ matchId: "a", stationId: "p1", teamIds: ["x"] }),
      slot({ matchId: "b", stationId: "p1" }),
    ];
    const one = detectScheduleConflicts({ slots, window: null });
    const two = detectScheduleConflicts({ slots: [...slots].reverse(), window: null });
    expect(two).toEqual(one);
    expect(one.map((c) => c.code)).toEqual([
      "STATION_OVERLAP",
      "STATION_OVERLAP",
      "STATION_OVERLAP",
      "TEAM_OVERLAP",
    ]);
  });
});

describe("suggestStations", () => {
  const stations = [
    { id: "poste-b", order: 2 },
    { id: "poste-a", order: 1 },
  ];
  const candidate = (matchId: string, start: string, end: string, number = 1) => ({
    matchId,
    round: 1,
    number,
    startsAt: at(start),
    endsAt: at(end),
  });

  it("répartit par ordre d'horaire sur le premier poste libre, sans chevauchement", () => {
    const result = suggestStations(
      [
        candidate("m3", "10:30", "11:00", 3),
        candidate("m1", "10:00", "10:30", 1),
        candidate("m2", "10:00", "10:30", 2),
      ],
      stations,
    );
    expect(result).toEqual({
      assignments: [
        { matchId: "m1", stationId: "poste-a" },
        { matchId: "m2", stationId: "poste-b" },
        { matchId: "m3", stationId: "poste-a" },
      ],
      unplaced: [],
    });
  });

  it("liste ce qu'elle ne peut pas placer (pas d'horaire, plus de poste libre)", () => {
    const result = suggestStations(
      [
        candidate("m1", "10:00", "10:30", 1),
        candidate("m2", "10:00", "10:30", 2),
        candidate("m3", "10:10", "10:40", 3),
        { matchId: "m4", round: 1, number: 4, startsAt: null, endsAt: null },
      ],
      stations,
    );
    expect(result.unplaced).toEqual([
      { matchId: "m3", reason: "NO_FREE_STATION" },
      { matchId: "m4", reason: "NO_SCHEDULE" },
    ]);
  });

  it("tient compte des créneaux déjà occupés", () => {
    const result = suggestStations([candidate("m1", "10:00", "10:30")], stations, [
      { stationId: "poste-a", startsAt: at("09:45"), endsAt: at("10:15") },
    ]);
    expect(result.assignments).toEqual([{ matchId: "m1", stationId: "poste-b" }]);
  });

  it("ne propose jamais deux matchs à la même heure sur un même poste", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      candidate(`m${i}`, i % 2 ? "10:00" : "10:15", "10:45", i),
    );
    const { assignments } = suggestStations(many, stations);
    const byStation = new Map<string, string[]>();
    for (const a of assignments)
      byStation.set(a.stationId, [...(byStation.get(a.stationId) ?? []), a.matchId]);
    for (const ids of byStation.values()) expect(ids).toHaveLength(1);
  });

  it("déterministe et pure", () => {
    const input = [candidate("m2", "10:00", "10:30", 2), candidate("m1", "10:00", "10:30", 1)];
    const copy = structuredClone(input);
    expect(suggestStations(input, stations)).toEqual(
      suggestStations([...input].reverse(), [...stations].reverse()),
    );
    expect(input).toEqual(copy);
  });
});

describe("shiftSchedule", () => {
  it("décale les horaires connus, ignore les matchs sans horaire", () => {
    expect(
      shiftSchedule(
        [
          { matchId: "a", startsAt: at("10:00") },
          { matchId: "b", startsAt: null },
        ],
        -15,
      ),
    ).toEqual([{ matchId: "a", before: at("10:00"), after: at("09:45") }]);
  });

  it("refuse un décalage non entier", () => {
    expect(() => shiftSchedule([], 1.5)).toThrow(ScheduleError);
  });
});

describe("differsByAMinute", () => {
  it("seuil d'une minute", () => {
    expect(differsByAMinute(at("10:00"), new Date(at("10:00").getTime() + 59_999))).toBe(false);
    expect(differsByAMinute(at("10:00"), at("10:01"))).toBe(true);
    expect(differsByAMinute(null, null)).toBe(false);
    expect(differsByAMinute(null, at("10:00"))).toBe(true);
  });
});
