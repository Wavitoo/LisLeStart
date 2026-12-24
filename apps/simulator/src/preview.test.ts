import { afterEach, describe, expect, it, vi } from "vitest";
import { preview } from "./preview.js";

describe("aperçu du simulateur", () => {
  afterEach(() => vi.restoreAllMocks());

  it("8 équipes : 4 matchs au premier tour, aucun exempt", () => {
    const lines = preview(8, 42);
    expect(lines[0]).toBe("Arbre simulé : 8 places, 3 tours");
    expect(lines).toHaveLength(5);
    expect(lines.join("\n")).not.toContain("exempt");
  });

  it("6 équipes : les deux meilleures têtes de série sont exemptées", () => {
    const lines = preview(6, 42);
    expect(lines.filter((line) => line.endsWith("vs exempt"))).toHaveLength(2);
  });

  it("le point d'entrée affiche l'aperçu, graine par défaut 42", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await import("./index.js");
    expect(info.mock.calls.map(([line]) => line)).toEqual(preview(8, 42));
  });
});
