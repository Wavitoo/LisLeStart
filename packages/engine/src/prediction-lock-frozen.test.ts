/**
 * Verrou figé (#46) : reprogrammer un match ne rouvre jamais un pronostic déjà verrouillé.
 * Les tests de #54 et #53 (prediction-lock.test.ts) restent inchangés.
 */
import { describe, expect, it } from "vitest";
import {
  freezePredictionLock,
  getPredictionLock,
  PredictionLockError,
  type PredictionLockMatch,
} from "./index.js";

const at = (hhmm: string) => new Date(`2026-12-20T${hhmm}:00.000Z`);
const ms = (date: Date, offset: number) => new Date(date.getTime() + offset);

const match = (over: Partial<PredictionLockMatch> = {}): PredictionLockMatch => ({
  status: "scheduled",
  startedAt: null,
  scheduledAt: null,
  slots: [
    { participantId: "equipe-a", isBye: false },
    { participantId: "equipe-b", isBye: false },
  ],
  ...over,
});

/** Reprogrammation telle que l'API la fait : figer d'abord, puis changer l'horaire. */
function reschedule(m: PredictionLockMatch, now: Date, next: Date | null): PredictionLockMatch {
  const lockedAt = freezePredictionLock({ now, match: m });
  return { ...m, scheduledAt: next, lockedAt };
}

const ofMatch = (m: PredictionLockMatch, now: Date) =>
  getPredictionLock({ scope: "match", now, match: m });

describe("getPredictionLock avec lockedAt", () => {
  it("lockedAt absent ou null : même résultat que sans le champ (#54)", () => {
    const base = match({ scheduledAt: at("14:00") });
    const without = ofMatch(base, at("13:00"));
    expect(ofMatch({ ...base, lockedAt: null }, at("13:00"))).toEqual(without);
    expect(ofMatch({ ...base, lockedAt: undefined }, at("13:00"))).toEqual(without);
  });

  it("verrouille au plus tôt des trois dates, raison HEURE_PREVUE_ATTEINTE", () => {
    const m = match({ scheduledAt: at("16:00"), lockedAt: at("14:00") });
    expect(ofMatch(m, ms(at("14:00"), -1))).toEqual({
      open: true,
      reason: "OUVERT",
      lockAt: at("14:00"),
    });
    expect(ofMatch(m, at("14:00"))).toEqual({
      open: false,
      reason: "HEURE_PREVUE_ATTEINTE",
      lockAt: at("14:00"),
    });
  });

  it("le début réel reste prioritaire à égalité", () => {
    const m = match({ startedAt: at("14:00"), lockedAt: at("14:00") });
    expect(ofMatch(m, at("14:00")).reason).toBe("DEBUT_REEL");
  });

  it("refuse un lockedAt invalide", () => {
    const m = match({ lockedAt: new Date("pas une date") });
    expect(() => ofMatch(m, at("12:00"))).toThrow(PredictionLockError);
  });

  it("phase : lockedAt d'un match compte dans le début de la phase", () => {
    const matches = [
      match({ scheduledAt: at("18:00"), lockedAt: at("14:00") }),
      match({ scheduledAt: at("15:00") }),
    ];
    expect(getPredictionLock({ scope: "stage", now: at("14:00"), matches })).toEqual({
      open: false,
      reason: "PHASE_COMMENCEE",
      lockAt: at("14:00"),
    });
  });
});

describe("freezePredictionLock : exemples chronologiques", () => {
  it("reculé AVANT le verrou : le verrou recule (les pronostiqueurs gagnent du temps)", () => {
    const m = reschedule(match({ scheduledAt: at("14:00") }), at("13:30"), at("15:00"));
    expect(m.lockedAt).toBeNull();
    expect(ofMatch(m, at("14:30"))).toMatchObject({ open: true, lockAt: at("15:00") });
  });

  it("avancé avant le verrou : le verrou avance", () => {
    const m = reschedule(match({ scheduledAt: at("14:00") }), at("13:30"), at("13:45"));
    expect(ofMatch(m, at("13:44"))).toMatchObject({ open: true, lockAt: at("13:45") });
    expect(ofMatch(m, at("13:45"))).toMatchObject({ open: false });
  });

  it("reculé APRÈS le verrou : le pronostic reste fermé", () => {
    const m = reschedule(match({ scheduledAt: at("14:00") }), at("14:10"), at("16:00"));
    expect(m.lockedAt).toEqual(at("14:00"));
    expect(ofMatch(m, at("14:10"))).toEqual({
      open: false,
      reason: "HEURE_PREVUE_ATTEINTE",
      lockAt: at("14:00"),
    });
  });

  it("bornes exactes : 1 ms avant le verrou rien n'est figé, à l'instant exact c'est figé", () => {
    const before = reschedule(
      match({ scheduledAt: at("14:00") }),
      ms(at("14:00"), -1),
      at("16:00"),
    );
    expect(before.lockedAt).toBeNull();
    const exact = reschedule(match({ scheduledAt: at("14:00") }), at("14:00"), at("16:00"));
    expect(exact.lockedAt).toEqual(at("14:00"));
  });

  it("horaire retiré après le verrou : reste fermé", () => {
    const m = reschedule(match({ scheduledAt: at("14:00") }), at("14:05"), null);
    expect(ofMatch(m, at("14:05")).open).toBe(false);
  });

  it("monotone : un verrou figé ne recule jamais et n'est jamais effacé", () => {
    let m = reschedule(match({ scheduledAt: at("14:00") }), at("14:10"), at("16:00"));
    m = reschedule(m, at("14:20"), at("18:00"));
    expect(m.lockedAt).toEqual(at("14:00"));
    // Avancé plus tôt que le verrou figé : le verrou figé reste, le verrou effectif est le plus tôt
    m = reschedule(m, at("14:30"), at("13:00"));
    expect(m.lockedAt).toEqual(at("14:00"));
    expect(ofMatch(m, at("14:30"))).toMatchObject({ open: false, lockAt: at("13:00") });
  });

  it("début réel : figé sur startedAt, qui n'est jamais modifié", () => {
    const started = match({ status: "live", startedAt: at("14:02"), scheduledAt: at("14:30") });
    const lockedAt = freezePredictionLock({ now: at("14:05"), match: started });
    expect(lockedAt).toEqual(at("14:02"));
    expect(started.startedAt).toEqual(at("14:02"));
  });

  it("aucune date : rien à figer", () => {
    expect(freezePredictionLock({ now: at("14:00"), match: match() })).toBeNull();
  });

  it("phase (#53) : reculer le plus ancien match après le verrou ne rouvre pas l'arbre", () => {
    const first = match({ scheduledAt: at("14:00") });
    const second = match({ scheduledAt: at("15:00") });
    const moved = reschedule(first, at("14:01"), at("17:00"));
    const lock = getPredictionLock({ scope: "stage", now: at("14:01"), matches: [moved, second] });
    expect(lock).toEqual({ open: false, reason: "PHASE_COMMENCEE", lockAt: at("14:00") });
  });

  it("pure : n'altère pas son entrée", () => {
    const m = match({ scheduledAt: at("14:00") });
    const copy = structuredClone(m);
    freezePredictionLock({ now: at("15:00"), match: m });
    expect(m).toEqual(copy);
  });

  it("refuse une heure du serveur invalide", () => {
    expect(() => freezePredictionLock({ now: new Date(Number.NaN), match: match() })).toThrow(
      PredictionLockError,
    );
  });
});
