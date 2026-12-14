import { describe, expect, it } from "vitest";
import { InvalidReferenceError } from "../../src/connectors/connector.errors";
import {
  parseStartggReference,
  parseStartggUrl,
  startggPublicUrl,
} from "../../src/connectors/startgg/startgg.url";
import { useNoNetwork } from "../startgg/no-network";

useNoNetwork();

const T = "tournament/tournoi-exemple";
const E = `${T}/event/simple-1c1`;

describe("analyse d'une URL start.gg (jamais appelée)", () => {
  it.each([
    ["https://www.start.gg/tournament/tournoi-exemple", T, null],
    ["https://start.gg/tournament/tournoi-exemple", T, null],
    ["http://www.start.gg/tournament/tournoi-exemple/", T, null],
    ["https://www.start.gg/tournament/tournoi-exemple/details", T, null],
    ["https://www.start.gg/tournament/tournoi-exemple/event/simple-1c1", T, E],
    ["https://www.start.gg/tournament/tournoi-exemple/event/simple-1c1/", T, E],
    ["https://start.gg/tournament/tournoi-exemple/event/simple-1c1?tab=overview#haut", T, E],
    ["https://www.start.gg/tournament/tournoi-exemple/event/simple-1c1/brackets/100/1000", T, E],
    ["  https://WWW.START.GG/tournament/Tournoi-Exemple/event/Simple-1c1  ", T, E],
  ])("valide : %s", (url, tournamentSlug, eventSlug) => {
    expect(parseStartggUrl(url)).toEqual({ tournamentSlug, eventSlug });
  });

  it.each([
    ["autre hôte", "https://www.example.test/tournament/tournoi-exemple"],
    ["hôte ressemblant (sous-domaine)", "https://start.gg.example.com/tournament/tournoi-exemple"],
    ["hôte ressemblant (préfixe)", "https://evilstart.gg/tournament/tournoi-exemple"],
    ["hôte ressemblant (sous-domaine de start.gg)", "https://api.start.gg/tournament/x"],
    ["hôte avec port", "https://start.gg:8443/tournament/tournoi-exemple"],
    ["identifiants dans l'URL", "https://user:motdepasse@start.gg/tournament/tournoi-exemple"],
    ["utilisateur seul dans l'URL", "https://user@www.start.gg/tournament/tournoi-exemple"],
    ["schéma javascript:", "javascript:alert(1)//start.gg/tournament/x"],
    ["schéma file:", "file:///start.gg/tournament/tournoi-exemple"],
    ["schéma ftp:", "ftp://start.gg/tournament/tournoi-exemple"],
    ["chaîne vide", ""],
    ["espaces seulement", "   "],
    ["pas une URL", "tournoi exemple"],
    ["événement manquant", "https://www.start.gg/tournament/tournoi-exemple/event/"],
    ["événement manquant sans barre", "https://www.start.gg/tournament/tournoi-exemple/event"],
    ["chemin hors tournoi", "https://www.start.gg/user/abc123"],
    ["racine", "https://www.start.gg/"],
    ["caractères encodés", "https://www.start.gg/tournament/tournoi%2Fexemple"],
    ["trop long", `https://www.start.gg/tournament/${"a".repeat(600)}`],
  ])("invalide (400) : %s", (_, url) => {
    let error: unknown;
    try {
      parseStartggUrl(url);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(InvalidReferenceError);
    expect((error as Error).message).toMatch(/[a-zàâçéèêëîïôûùüÿœ]/i);
    // Message en français, sans recopier l'entrée
    expect((error as Error).message).not.toContain("motdepasse");
  });

  it("refuse les entrées qui ne sont pas du texte", () => {
    for (const value of [undefined, null, 42, {}]) {
      expect(() => parseStartggUrl(value)).toThrow(InvalidReferenceError);
    }
  });
});

describe("référence start.gg", () => {
  it("accepte « tournament/x » et « tournament/x/event/y »", () => {
    expect(parseStartggReference(T)).toEqual({ tournamentSlug: T, eventSlug: null });
    expect(parseStartggReference(E)).toEqual({ tournamentSlug: T, eventSlug: E });
  });

  it.each(["", "tournoi-exemple", `${T}/details`, `${E}/brackets`, `https://www.start.gg/${E}`])(
    "refuse « %s »",
    (reference) => expect(() => parseStartggReference(reference)).toThrow(InvalidReferenceError),
  );

  it("calcule le lien public à partir du chemin stocké", () => {
    expect(startggPublicUrl(E)).toBe(`https://www.start.gg/${E}`);
    expect(startggPublicUrl(null)).toBeNull();
    expect(startggPublicUrl("javascript:alert(1)")).toBeNull();
  });
});
