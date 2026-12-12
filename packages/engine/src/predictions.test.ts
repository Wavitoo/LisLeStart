import { describe, expect, it } from "vitest";
import { isPredictionLocked, sharePercents } from "./index.js";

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
