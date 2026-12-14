import { describe, expect, it } from "vitest";
import { parseImport } from "./import-rows";

describe("parseImport", () => {
  it("lit un CSV de participants, guillemets et point-virgule compris", () => {
    const csv = 'nom;tete_de_serie;joueurs\n"Les ""Hiboux""";1;Ana|Bo\nBrise-Glace;;\n';
    const result = parseImport(csv, "csv", "participants");
    expect(result.fatal).toBeNull();
    expect(result.lines).toEqual([
      {
        line: 2,
        row: { kind: "participants", name: 'Les "Hiboux"', seed: 1, players: ["Ana", "Bo"] },
        errors: [],
      },
      {
        line: 3,
        row: { kind: "participants", name: "Brise-Glace", seed: null, players: [] },
        errors: [],
      },
    ]);
  });

  it("signale chaque ligne fautive avec son numéro", () => {
    const csv = "nom,tete_de_serie\nA,1\n,2\nA,1\nB,zéro";
    const { lines } = parseImport(csv, "csv", "participants");
    expect(lines.map((line) => [line.line, line.errors.length > 0])).toEqual([
      [2, false],
      [3, true],
      [4, true],
      [5, true],
    ]);
    expect(lines[2]?.errors).toEqual([
      "« A » apparaît déjà plus haut.",
      "Tête de série 1 déjà attribuée plus haut.",
    ]);
  });

  it("refuse un CSV sans la colonne obligatoire", () => {
    expect(parseImport("equipe\nA", "csv", "participants").fatal).toBe(
      "Colonne manquante dans l'en-tête : nom.",
    );
  });

  it("lit un JSON de résultats et vérifie les matchs du tournoi", () => {
    const json = JSON.stringify([
      { match: "m1", score: "2-1" },
      { match: "m9", score: "2-1" },
      { match: "m1", score: "deux" },
    ]);
    const { lines } = parseImport(json, "json", "results", new Set(["m1"]));
    expect(lines[0]).toEqual({
      line: 1,
      row: { kind: "results", matchId: "m1", scores: [2, 1] },
      errors: [],
    });
    expect(lines[1]?.errors).toEqual(["Match « m9 » inconnu dans ce tournoi."]);
    expect(lines[2]?.errors).toEqual(["Score « deux » invalide : écris-le « 2-1 »."]);
  });

  it("refuse un fichier vide ou un JSON illisible", () => {
    expect(parseImport("  ", "csv", "results").fatal).toBe("Le fichier est vide.");
    expect(parseImport("{", "json", "results").fatal).toMatch(/illisible/);
    expect(parseImport("{}", "json", "results").fatal).toMatch(/tableau/);
  });
});
