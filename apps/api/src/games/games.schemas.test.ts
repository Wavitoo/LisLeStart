import { describe, expect, it } from "vitest";
import { createStatSchema } from "./games.schemas";

const issues = (input: unknown) => {
  const result = createStatSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.message);
};

describe("statistiques d'un jeu", () => {
  it("CHOICE : au moins deux choix, tous différents", () => {
    expect(issues({ key: "carte", label: "Carte", kind: "CHOICE", choices: ["A", "B"] })).toEqual(
      [],
    );
    expect(
      issues({ key: "carte", label: "Carte", kind: "CHOICE", choices: ["A", "A"] })[0],
    ).toMatch(/différent/);
    expect(issues({ key: "carte", label: "Carte", kind: "CHOICE", choices: ["A"] })[0]).toMatch(
      /au moins 2 choix/,
    );
  });

  it("NUMBER et PLAYER : pas de liste de choix", () => {
    expect(issues({ key: "buts", label: "Buts", kind: "NUMBER", choices: ["A"] })[0]).toMatch(
      /n'a pas de liste de choix/,
    );
    expect(issues({ key: "mvp", label: "MVP", kind: "PLAYER" })).toEqual([]);
  });
});
