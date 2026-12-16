import { describe, expect, it } from "vitest";
import { CHECK_IN_LIMITS } from "./check-in.limits";
import {
  assertCheckInFitsStart,
  checkInState,
  checkInWindow,
  deadlineOf,
  isAbsent,
  isPendingReplacement,
  promotionRule,
  replacementDeadline,
  validateCheckInSettings,
} from "./check-in.rules";

const OPENS = new Date("2027-01-23T07:00:00.000Z");
const CLOSES = new Date("2027-01-23T08:30:00.000Z");
const STARTS = new Date("2027-01-23T09:00:00.000Z");
const settings = { opensAt: OPENS, closesAt: CLOSES, graceMinutes: 10 };
const at = (iso: string) => new Date(`2027-01-23T${iso}Z`);
const ms = (date: Date, delta: number) => new Date(date.getTime() + delta);

describe("plage de check-in (début inclus, fin exclue)", () => {
  it("état public aux bornes exactes", () => {
    expect(checkInState(null, OPENS)).toBe("not_configured");
    expect(checkInState(settings, ms(OPENS, -1))).toBe("not_yet_open");
    expect(checkInState(settings, OPENS)).toBe("open");
    expect(checkInState(settings, ms(CLOSES, -1))).toBe("open");
    expect(checkInState(settings, CLOSES)).toBe("closed");
  });

  it("inscrit d'origine : refusé avant l'ouverture et à la fermeture exacte", () => {
    const original = { status: "accepted" as const };
    expect(checkInWindow(original, settings, ms(OPENS, -1))).toBe("not_yet_open");
    expect(checkInWindow(original, settings, OPENS)).toBe("ok");
    expect(checkInWindow(original, settings, ms(CLOSES, -1))).toBe("ok");
    expect(checkInWindow(original, settings, CLOSES)).toBe("deadline_passed");
    expect(deadlineOf(original, settings)).toEqual(CLOSES);
  });

  it("remplaçant promu : sa propre échéance, après la fermeture de la plage", () => {
    const replacement = { status: "accepted" as const, checkInDeadlineAt: at("08:40:00.000") };
    expect(checkInWindow(replacement, settings, at("08:35:00.000"))).toBe("ok");
    expect(checkInWindow(replacement, settings, at("08:39:59.999"))).toBe("ok");
    expect(checkInWindow(replacement, settings, at("08:40:00.000"))).toBe("deadline_passed");
    expect(isPendingReplacement(replacement, settings, at("08:35:00.000"))).toBe(true);
    expect(isPendingReplacement(replacement, settings, at("08:40:00.000"))).toBe(false);
  });

  it("absent : ACCEPTED, sans check-in, échéance atteinte (à l'instant exact compris)", () => {
    const accepted = { status: "accepted" as const };
    expect(isAbsent(accepted, settings, ms(CLOSES, -1))).toBe(false);
    expect(isAbsent(accepted, settings, CLOSES)).toBe(true);
    expect(isAbsent({ ...accepted, checkedInAt: OPENS }, settings, CLOSES)).toBe(false);
    expect(isAbsent({ status: "waitlisted" }, settings, CLOSES)).toBe(false);
  });
});

describe("échéance d'un remplaçant : min(promotion + délai de grâce, début)", () => {
  it("bornes exactes", () => {
    expect(replacementDeadline(at("08:30:00.000"), 10, STARTS)).toEqual(at("08:40:00.000"));
    expect(replacementDeadline(at("08:50:00.000"), 10, STARTS)).toEqual(STARTS);
    expect(replacementDeadline(at("08:55:00.000"), 10, STARTS)).toEqual(STARTS);
    expect(replacementDeadline(at("08:49:59.999"), 10, STARTS)).toEqual(at("08:59:59.999"));
  });

  it("règle de promotion : standard avant la fermeture, remplacement ensuite, rien dès le début", () => {
    expect(promotionRule(null, STARTS, CLOSES)).toEqual({ kind: "standard" });
    expect(promotionRule(settings, STARTS, ms(CLOSES, -1))).toEqual({ kind: "standard" });
    expect(promotionRule(settings, STARTS, CLOSES)).toEqual({
      kind: "replacement",
      deadline: at("08:40:00.000"),
    });
    expect(promotionRule(settings, STARTS, ms(STARTS, -1))).toEqual({
      kind: "replacement",
      deadline: STARTS,
    });
    expect(promotionRule(settings, STARTS, STARTS)).toEqual({ kind: "none" });
  });
});

describe("validation du réglage", () => {
  it("ouverture < fermeture ≤ début, délai de grâce dans les bornes", () => {
    expect(validateCheckInSettings(settings, STARTS)).toEqual([]);
    expect(validateCheckInSettings({ ...settings, closesAt: STARTS }, STARTS)).toEqual([]);
    expect(validateCheckInSettings({ ...settings, opensAt: CLOSES }, STARTS)).toEqual([
      expect.objectContaining({ field: "closesAt" }),
    ]);
    expect(validateCheckInSettings({ ...settings, closesAt: ms(STARTS, 1) }, STARTS)).toEqual([
      expect.objectContaining({ field: "closesAt" }),
    ]);
    for (const graceMinutes of [
      CHECK_IN_LIMITS.minGraceMinutes - 1,
      CHECK_IN_LIMITS.maxGraceMinutes + 1,
      2.5,
    ]) {
      expect(validateCheckInSettings({ ...settings, graceMinutes }, STARTS)).toEqual([
        expect.objectContaining({ field: "graceMinutes" }),
      ]);
    }
  });

  it("revalidation après un changement de début du tournoi", () => {
    expect(assertCheckInFitsStart(null, OPENS)).toEqual([]);
    expect(assertCheckInFitsStart(settings, STARTS)).toEqual([]);
    expect(assertCheckInFitsStart(settings, at("08:00:00.000"))).toEqual([
      expect.objectContaining({ field: "closesAt" }),
    ]);
  });
});
