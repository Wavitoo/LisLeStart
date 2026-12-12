import type { StatDefinition } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { pickemTemplates } from "./pickem-builder";

const stat = (key: string, label: string, kind: StatDefinition["kind"]): StatDefinition => ({
  id: key,
  key,
  label,
  kind,
  choices: kind === "CHOICE" ? ["A", "B"] : [],
});

const byTemplate = (stats: StatDefinition[]) =>
  Object.fromEntries(pickemTemplates(stats).map((info) => [info.template, info]));

describe("pickemTemplates", () => {
  it("ne propose que les statistiques relevées, selon leur type", () => {
    const templates = byTemplate([
      stat("carte", "Carte", "CHOICE"),
      stat("kills", "Kills", "NUMBER"),
    ]);
    expect(templates.most_picked?.subjects.map((s) => s.value)).toEqual(["carte"]);
    expect(templates.best_on_stat?.subjects.map((s) => s.value)).toEqual(["kills"]);
    expect(templates.best_on_stat?.subjects[0]?.title).toBe("Quel joueur aura le plus de kills ?");
    expect(templates.total?.subjects.map((s) => s.value)).toEqual(["decider_matches", "kills"]);
  });

  it("explique ce qui manque au lieu de le proposer", () => {
    const templates = byTemplate([stat("kills", "Kills", "NUMBER")]);
    expect(templates.most_picked?.subjects).toEqual([]);
    expect(templates.most_picked?.missing).toMatch(/non relevé pour ce tournoi/);
    expect(templates.best_on_stat?.missing).toMatch(/^joueur désigné/);
  });

  it("garde les questions sur les résultats pour un tournoi sans statistique", () => {
    const templates = byTemplate([]);
    expect(templates.ranking?.subjects.length).toBeGreaterThan(0);
    expect(templates.yes_no?.subjects.length).toBeGreaterThan(0);
    expect(templates.total?.subjects.map((s) => s.value)).toEqual(["decider_matches"]);
  });
});
