import { describe, expect, it } from "vitest";
import { cleanText } from "../../src/connectors/text";

describe("nettoyage des textes reçus", () => {
  it.each([
    ["contrôles C0 et C1", "Joueur\u0000\u0007 1\u0085", "Joueur 1"],
    ["espaces invisibles et BOM", "﻿Joueur​ 2", "Joueur 2"],
    ["contrôles de direction", "‮Joueur 3⁦⁩", "Joueur 3"],
    ["espaces superflus et retours à la ligne", "  Tournoi \n\t Exemple  ", "Tournoi Exemple"],
  ])("%s", (_, input, expected) => {
    expect(cleanText(input)).toBe(expected);
  });

  it("ne modifie rien d'autre : casse, accents, emoji, ponctuation", () => {
    const name = "Équipe Été | Ça_va 🎮 [ÉTÉ]";
    expect(cleanText(name)).toBe(name);
  });
});
