import { describe, expect, it } from "vitest";
import { isPredictionLocked, predictionAvailability, sharePercents } from "./index.js";

const now = new Date("2026-12-12T18:00:00Z");
const at = (iso: string) => new Date(iso);

describe("isPredictionLocked", () => {
  it("reste ouvert avant l'heure de début", () => {
    expect(
      isPredictionLocked({ status: "scheduled", locksAt: at("2026-12-12T18:00:01Z") }, now),
    ).toBe(false);
  });

  it("se verrouille à l'heure pile, sur l'horloge du serveur", () => {
    expect(isPredictionLocked({ status: "called", locksAt: now }, now)).toBe(true);
  });

  it("reste ouvert sans heure planifiée", () => {
    expect(isPredictionLocked({ status: "scheduled", locksAt: null }, now)).toBe(false);
  });

  it.each(["live", "disputed", "done", "forfeit"] as const)(
    "se verrouille dès que le match est %s, même avant l'heure prévue",
    (status) => {
      expect(isPredictionLocked({ status, locksAt: at("2026-12-13T00:00:00Z") }, now)).toBe(true);
    },
  );
});

describe("predictionAvailability", () => {
  const duel = [
    { participantId: "hiboux", isBye: false },
    { participantId: "brise", isBye: false },
  ];
  const open = (overrides: Partial<Parameters<typeof predictionAvailability>[0]> = {}) =>
    predictionAvailability({ status: "scheduled", locksAt: null, slots: duel, ...overrides }, now);

  it("est ouvert sans heure de début, et pour un match appelé", () => {
    expect(open()).toEqual({ open: true });
    expect(open({ status: "called" })).toEqual({ open: true });
  });

  it("est ouvert une milliseconde avant le début, verrouillé à l'instant exact et après", () => {
    expect(open({ locksAt: new Date(now.getTime() + 1) })).toEqual({ open: true });
    expect(open({ locksAt: now })).toEqual({ open: false, reason: "started" });
    expect(open({ locksAt: new Date(now.getTime() - 1) })).toEqual({
      open: false,
      reason: "started",
    });
  });

  it.each(["live", "disputed", "done", "forfeit"] as const)(
    "refuse un match %s, même sans heure de début",
    (status) => {
      expect(open({ status })).toEqual({ open: false, reason: "status" });
    },
  );

  it("refuse un match dont un adversaire est inconnu", () => {
    const slots = [duel[0]!, { participantId: null, isBye: false }];
    expect(open({ slots })).toEqual({ open: false, reason: "participants_unknown" });
    expect(open({ slots: [duel[0]!] })).toEqual({ open: false, reason: "participants_unknown" });
  });

  it("refuse un exempt", () => {
    const slots = [duel[0]!, { participantId: null, isBye: true }];
    expect(open({ slots, status: "done" })).toEqual({ open: false, reason: "bye" });
  });

  it("suit isPredictionLocked pour l'heure et le statut", () => {
    for (const status of ["scheduled", "called", "live", "done"] as const) {
      for (const locksAt of [null, now, at("2026-12-12T18:00:01Z")]) {
        const locked = isPredictionLocked({ status, locksAt }, now);
        expect(open({ status, locksAt }).open).toBe(!locked);
      }
    }
  });
});

describe("sharePercents", () => {
  it("arrondit en gardant une somme de 100", () => {
    expect(sharePercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(sharePercents([996, 388])).toEqual([72, 28]);
  });

  it("donne 0 % à une issue que personne n'a choisie", () => {
    expect(sharePercents([5, 0])).toEqual([100, 0]);
  });

  it("renvoie des zéros sans aucun pronostic", () => {
    expect(sharePercents([0, 0])).toEqual([0, 0]);
    expect(sharePercents([])).toEqual([]);
  });
});
