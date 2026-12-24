import { describe, expect, it } from "vitest";
import {
  registrationAnswers,
  registrationCheckIn,
  registrationStatus,
  scoresOf,
  syncStatus,
} from "./admin.views";

describe("vues du back-office", () => {
  it("scores : score de la manche en BO1, manches gagnées au-delà", () => {
    expect(scoresOf([{ scores: [13, 9] }], 1)).toEqual([13, 9]);
    expect(scoresOf([{ scores: [1, 0] }, { scores: [0, 1] }, { scores: [0, 1] }], 3)).toEqual([
      1, 2,
    ]);
    expect(scoresOf([], 1)).toEqual([0, 0]);
  });

  it("inscriptions : statut affiché, annulées masquées, check-in", () => {
    expect(registrationStatus("REJECTED")).toBe("refused");
    expect(registrationStatus("CANCELLED")).toBeNull();
    const base = { status: "ACCEPTED" as const, checkedInAt: null, noShowAt: null };
    expect(registrationCheckIn(base)).toBe("pending");
    expect(registrationCheckIn({ ...base, checkedInAt: new Date() })).toBe("checked_in");
    expect(registrationCheckIn({ ...base, status: "NO_SHOW" })).toBe("absent");
  });

  it("réponses : ordre du formulaire, choix multiples joints, vides omis", () => {
    const fields = [
      { key: "pseudo", label: "Pseudo" },
      { key: "jeux", label: "Jeux" },
      { key: "note", label: "Note" },
    ];
    expect(registrationAnswers({ jeux: ["a", "b"], pseudo: "Nova", note: "" }, fields)).toEqual([
      { label: "Pseudo", value: "Nova" },
      { label: "Jeux", value: "a, b" },
    ]);
    expect(registrationAnswers(null, fields)).toEqual([]);
  });

  it("synchro start.gg : en cours, en erreur, à jour", () => {
    expect(syncStatus(null)).toBe("ok");
    expect(syncStatus({ status: "RUNNING", consecutiveFailures: 0 })).toBe("syncing");
    expect(syncStatus({ status: "WAITING_RETRY", consecutiveFailures: 2 })).toBe("error");
    expect(syncStatus({ status: "TOKEN_REJECTED", consecutiveFailures: 0 })).toBe("error");
    expect(syncStatus({ status: "INACTIVE", consecutiveFailures: 0 })).toBe("ok");
  });
});
