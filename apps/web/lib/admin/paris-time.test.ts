import { describe, expect, it } from "vitest";
import { fromParisInput, toParisInput } from "./paris-time";

describe("heure de Paris des champs datetime-local", () => {
  it("convertit l'heure d'hiver et l'heure d'été", () => {
    expect(fromParisInput("2026-12-13T18:00")).toBe("2026-12-13T17:00:00.000Z");
    expect(fromParisInput("2026-07-01T18:00")).toBe("2026-07-01T16:00:00.000Z");
  });

  it("fait l'aller-retour", () => {
    expect(toParisInput("2026-12-13T17:00:00.000Z")).toBe("2026-12-13T18:00");
  });

  it("refuse une valeur mal formée", () => {
    expect(fromParisInput("")).toBeNull();
    expect(fromParisInput("13/12/2026 18:00")).toBeNull();
  });
});
