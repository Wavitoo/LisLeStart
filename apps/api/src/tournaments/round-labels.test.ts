import { describe, expect, it } from "vitest";
import { roundLabel } from "./round-labels";

describe("libellés de tours", () => {
  it("élimination simple : finale, demi-finales, quarts, puis numéro", () => {
    expect(roundLabel("single_elimination", 4, 4)).toBe("Finale");
    expect(roundLabel("single_elimination", 3, 4)).toBe("Demi-finales");
    expect(roundLabel("single_elimination", 2, 4)).toBe("Quarts de finale");
    expect(roundLabel("single_elimination", 1, 4)).toBe("Tour 1");
  });

  it("autres formats : numéro de tour, double élimination avec côté", () => {
    expect(roundLabel("round_robin", 2, 3)).toBe("Tour 2");
    expect(roundLabel("double_elimination", 2, 5, "winners")).toContain("Tour 2");
    expect(roundLabel("double_elimination", 1, 5, "grand_final")).not.toContain("Tour");
  });
});
