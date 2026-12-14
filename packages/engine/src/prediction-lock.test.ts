import { afterEach, describe, expect, it } from "vitest";
import {
  getPredictionLock,
  PredictionLockError,
  type PredictionLockInput,
  type PredictionLockMatch,
} from "./index.js";

const T = new Date("2026-12-14T18:00:00.000Z");
const ms = (offset: number, base = T) => new Date(base.getTime() + offset);

const known = [
  { participantId: "a", isBye: false },
  { participantId: "b", isBye: false },
];

const match = (over: Partial<PredictionLockMatch> = {}): PredictionLockMatch => ({
  status: "scheduled",
  startedAt: null,
  scheduledAt: null,
  slots: known,
  ...over,
});

const ofMatch = (m: PredictionLockMatch, now: Date) =>
  getPredictionLock({ scope: "match", now, match: m });
const ofStage = (matches: PredictionLockMatch[], now: Date) =>
  getPredictionLock({ scope: "stage", now, matches });

describe("getPredictionLock : match, bornes à la milliseconde", () => {
  it.each([
    ["startedAt", { startedAt: T }, "DEBUT_REEL"],
    ["scheduledAt", { scheduledAt: T }, "HEURE_PREVUE_ATTEINTE"],
  ] as const)(
    "%s seul : ouvert à -1 ms, verrouillé à l'instant exact et à +1 ms",
    (_, dates, reason) => {
      const m = match(dates);
      expect(ofMatch(m, ms(-1))).toEqual({ open: true, reason: "OUVERT", lockAt: T });
      expect(ofMatch(m, T)).toEqual({ open: false, reason, lockAt: T });
      expect(ofMatch(m, ms(1))).toEqual({ open: false, reason, lockAt: T });
    },
  );

  it("les deux dates : le plus tôt gagne, dans les deux ordres", () => {
    const early = match({ startedAt: T, scheduledAt: ms(60_000) });
    expect(ofMatch(early, ms(-1))).toMatchObject({ open: true, lockAt: T });
    expect(ofMatch(early, T)).toEqual({ open: false, reason: "DEBUT_REEL", lockAt: T });

    const late = match({ startedAt: ms(60_000), scheduledAt: T });
    expect(ofMatch(late, ms(-1))).toMatchObject({ open: true, lockAt: T });
    expect(ofMatch(late, T)).toEqual({ open: false, reason: "HEURE_PREVUE_ATTEINTE", lockAt: T });
  });

  it("à égalité, le début réel l'emporte", () => {
    expect(ofMatch(match({ startedAt: T, scheduledAt: T }), T).reason).toBe("DEBUT_REEL");
  });

  it("match retardé (heure prévue passée, pas de début réel) : verrouillé", () => {
    const m = match({ scheduledAt: ms(-3_600_000) });
    expect(ofMatch(m, T)).toEqual({
      open: false,
      reason: "HEURE_PREVUE_ATTEINTE",
      lockAt: ms(-3_600_000),
    });
  });

  it("aucune date, statut planifié ou appelé : ouvert, lockAt null", () => {
    expect(ofMatch(match(), T)).toEqual({ open: true, reason: "OUVERT", lockAt: null });
    expect(ofMatch(match({ status: "called" }), T)).toEqual({
      open: true,
      reason: "OUVERT",
      lockAt: null,
    });
  });
});

describe("getPredictionLock : statuts et emplacements", () => {
  it.each([
    ["live", "MATCH_EN_DIRECT"],
    ["disputed", "MATCH_EN_LITIGE"],
    ["done", "MATCH_TERMINE"],
    ["forfeit", "MATCH_ANNULE_OU_FORFAIT"],
  ] as const)("statut %s : verrouillé même sans date (%s)", (status, reason) => {
    expect(ofMatch(match({ status }), T)).toEqual({ open: false, reason, lockAt: null });
    // Et même si la date prévue est dans le futur
    expect(ofMatch(match({ status, scheduledAt: ms(3_600_000) }), T)).toEqual({
      open: false,
      reason,
      lockAt: ms(3_600_000),
    });
  });

  it("participant inconnu : jamais ouvert", () => {
    const m = match({ slots: [known[0]!, { participantId: null, isBye: false }] });
    expect(ofMatch(m, T)).toMatchObject({ open: false, reason: "PARTICIPANTS_INCONNUS" });
    expect(ofMatch(match({ slots: [known[0]!] }), T).reason).toBe("PARTICIPANTS_INCONNUS");
  });

  it("exempt : jamais ouvert, avant toute autre raison", () => {
    const m = match({
      status: "done",
      slots: [known[0]!, { participantId: null, isBye: true }],
    });
    expect(ofMatch(m, T)).toEqual({ open: false, reason: "EXEMPT", lockAt: null });
  });

  it("le statut passe avant la date (même ordre que #52)", () => {
    expect(ofMatch(match({ status: "done", startedAt: ms(-1) }), T).reason).toBe("MATCH_TERMINE");
  });
});

describe("getPredictionLock : phase", () => {
  const bye = match({ status: "done", slots: [known[0]!, { participantId: null, isBye: true }] });

  it("commence au plus tôt de tous les débuts réels et prévus : bornes à la milliseconde", () => {
    const matches = [
      match({ scheduledAt: ms(3_600_000) }),
      match({ scheduledAt: T, startedAt: null }),
      match({ startedAt: ms(60_000), status: "called" }),
      match({ slots: [known[0]!, { participantId: null, isBye: false }] }),
    ];
    expect(ofStage(matches, ms(-1))).toEqual({ open: true, reason: "OUVERT", lockAt: T });
    expect(ofStage(matches, T)).toEqual({ open: false, reason: "PHASE_COMMENCEE", lockAt: T });
    expect(ofStage(matches, ms(1))).toEqual({ open: false, reason: "PHASE_COMMENCEE", lockAt: T });
  });

  it("un match en direct sans date verrouille la phase", () => {
    const matches = [match({ scheduledAt: ms(3_600_000) }), match({ status: "live" })];
    expect(ofStage(matches, T)).toEqual({
      open: false,
      reason: "PHASE_COMMENCEE",
      lockAt: ms(3_600_000),
    });
  });

  it("aucune date ni match commencé : ouverte ; phase vide : ouverte", () => {
    expect(ofStage([match(), match({ status: "called" })], T)).toEqual({
      open: true,
      reason: "OUVERT",
      lockAt: null,
    });
    expect(ofStage([], T)).toEqual({ open: true, reason: "OUVERT", lockAt: null });
  });

  it("les exempts (terminés d'office) ne verrouillent pas la phase, leur date ne compte pas", () => {
    const datedBye = { ...bye, scheduledAt: ms(-60_000) };
    expect(ofStage([datedBye, match({ scheduledAt: ms(60_000) })], T)).toEqual({
      open: true,
      reason: "OUVERT",
      lockAt: ms(60_000),
    });
  });
});

describe("getPredictionLock : entrées invalides (erreur en français)", () => {
  const expectError = (input: unknown, code: string) => {
    let error: unknown;
    try {
      getPredictionLock(input as PredictionLockInput);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(PredictionLockError);
    expect((error as PredictionLockError).code).toBe(code);
    expect((error as Error).message).toMatch(/invalide|inconnu|manquant/i);
  };

  it.each([
    [
      "now invalide",
      { scope: "match", now: new Date("pas une date"), match: match() },
      "invalid_now",
    ],
    ["now absent", { scope: "match", match: match() }, "invalid_now"],
    ["now en chaîne", { scope: "match", now: T.toISOString(), match: match() }, "invalid_now"],
    ["scope inconnu", { scope: "tournament", now: T, match: match() }, "invalid_scope"],
    ["entrée nulle", null, "invalid_scope"],
    [
      "startedAt invalide",
      { scope: "match", now: T, match: match({ startedAt: new Date(Number.NaN) }) },
      "invalid_date",
    ],
    [
      "scheduledAt en chaîne",
      { scope: "match", now: T, match: { ...match(), scheduledAt: "2026-12-14" } },
      "invalid_date",
    ],
    [
      "statut inconnu",
      { scope: "match", now: T, match: { ...match(), status: "cancelled" } },
      "invalid_status",
    ],
    [
      "emplacements absents",
      { scope: "match", now: T, match: { ...match(), slots: undefined } },
      "invalid_slots",
    ],
    ["phase sans liste", { scope: "stage", now: T }, "invalid_slots"],
    [
      "date invalide dans une phase",
      { scope: "stage", now: T, matches: [match({ scheduledAt: new Date("x") })] },
      "invalid_date",
    ],
  ])("%s", (_, input, code) => expectError(input, code));
});

describe("getPredictionLock : pureté", () => {
  it("déterministe et sans modification de l'entrée ; lockAt est une nouvelle Date", () => {
    const input: PredictionLockInput = {
      scope: "match",
      now: T,
      match: match({ startedAt: ms(5), scheduledAt: ms(10) }),
    };
    const snapshot = structuredClone(input);
    const first = getPredictionLock(input);
    const second = getPredictionLock(input);
    expect(second).toEqual(first);
    expect(input).toEqual(snapshot);
    expect(first.lockAt).not.toBe(input.match.startedAt);
    first.lockAt!.setTime(0); // modifier la sortie ne touche pas l'entrée
    expect(input.match.startedAt).toEqual(ms(5));

    const stage: PredictionLockInput = {
      scope: "stage",
      now: T,
      matches: [match({ scheduledAt: ms(1) })],
    };
    const stageSnapshot = structuredClone(stage);
    getPredictionLock(stage);
    expect(stage).toEqual(stageSnapshot);
  });
});

describe("getPredictionLock : indépendant du fuseau horaire et de l'heure d'été", () => {
  const original = process.env.TZ;
  afterEach(() => {
    process.env.TZ = original;
  });

  // Nuits de changement d'heure à Paris : 28/03/2027 (01:00 UTC) et 31/10/2027 (01:00 UTC)
  const springForward = new Date("2027-03-28T01:00:00.000Z");
  const fallBack = new Date("2027-10-31T01:00:00.000Z");

  /** Mêmes cas, résultat sérialisé pour comparer d'un fuseau à l'autre. */
  const run = () =>
    [T, springForward, fallBack].flatMap((lock) =>
      [-3_600_001, -1, 0, 1, 3_600_000].flatMap((offset) => {
        const now = ms(offset, lock);
        return [
          ofMatch(match({ startedAt: lock }), now),
          ofMatch(match({ scheduledAt: lock }), now),
          ofMatch(match({ startedAt: ms(3_600_000, lock), scheduledAt: lock }), now),
          ofStage([match({ scheduledAt: ms(1_800_000, lock) }), match({ scheduledAt: lock })], now),
        ].map((s) => ({ open: s.open, reason: s.reason, lockAt: s.lockAt?.toISOString() ?? null }));
      }),
    );

  it.each(["UTC", "Europe/Paris", "Pacific/Auckland"])("même résultat avec TZ=%s", (tz) => {
    process.env.TZ = "UTC";
    const reference = run();
    process.env.TZ = tz;
    // Le fuseau est bien actif (sauf UTC) : sinon le test ne prouverait rien
    if (tz !== "UTC") expect(new Date("2027-01-15T12:00:00Z").getTimezoneOffset()).not.toBe(0);
    expect(run()).toEqual(reference);
  });

  it.each([
    ["passage à l'heure d'été (28/03/2027)", springForward],
    ["retour à l'heure d'hiver (31/10/2027)", fallBack],
  ])("Europe/Paris, %s : bornes exactes à la milliseconde", (_, lock) => {
    process.env.TZ = "Europe/Paris";
    const m = match({ scheduledAt: lock });
    expect(ofMatch(m, ms(-1, lock)).open).toBe(true);
    expect(ofMatch(m, lock).open).toBe(false);
    expect(ofMatch(m, ms(1, lock)).open).toBe(false);
    // Une heure « murale » répétée ou sautée ne change rien : seule l'instant compte
    expect(ofMatch(m, ms(-3_600_000, lock)).open).toBe(true);
    expect(ofMatch(m, ms(3_600_000, lock)).open).toBe(false);
  });
});
