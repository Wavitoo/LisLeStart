import { describe, expect, it } from "vitest";
import {
  checkRosterSettingsChange,
  cleanTeamName,
  rosterSlots,
  teamNameKey,
  validateRoster,
  type RosterSettings,
} from "./roster.js";

const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const roster = (starters: number, substitutes: number) => ({
  starters: ids("t", starters),
  substitutes: ids("r", substitutes),
});

/** Équipes de 3 contre 3 avec un remplaçant, 2 titulaires minimum. */
const threeVsThree: RosterSettings = { teamSizeMin: 2, teamSize: 3, maxSubs: 1 };

describe("validateRoster", () => {
  it.each([
    // [cas, titulaires, remplaçants, réglages, valide, complète, codes]
    ["vide", 0, 0, threeVsThree, true, false, []],
    ["sous le minimum", 1, 0, threeVsThree, true, false, []],
    ["minimum exact", 2, 0, threeVsThree, true, true, []],
    ["intermédiaire avec remplaçant", 2, 1, threeVsThree, true, true, []],
    ["maximum exact", 3, 1, threeVsThree, true, true, []],
    ["titulaires au-delà", 4, 0, threeVsThree, false, false, ["too_many_starters"]],
    ["remplaçants au-delà", 3, 2, threeVsThree, false, false, ["too_many_substitutes"]],
    [
      "les deux au-delà",
      4,
      2,
      threeVsThree,
      false,
      false,
      ["too_many_starters", "too_many_substitutes"],
    ],
    ["maxSubs = 0, sans remplaçant", 2, 0, { ...threeVsThree, maxSubs: 0 }, true, true, []],
    [
      "maxSubs = 0, un remplaçant",
      2,
      1,
      { ...threeVsThree, maxSubs: 0 },
      false,
      false,
      ["too_many_substitutes"],
    ],
    [
      "teamSizeMin = teamSize, incomplète",
      2,
      0,
      { teamSizeMin: 3, teamSize: 3, maxSubs: 0 },
      true,
      false,
      [],
    ],
    [
      "teamSizeMin = teamSize, complète",
      3,
      0,
      { teamSizeMin: 3, teamSize: 3, maxSubs: 0 },
      true,
      true,
      [],
    ],
    ["équipe d'un joueur", 1, 0, { teamSizeMin: 1, teamSize: 1, maxSubs: 0 }, true, true, []],
    [
      "équipe d'un joueur, deux titulaires",
      2,
      0,
      { teamSizeMin: 1, teamSize: 1, maxSubs: 0 },
      false,
      false,
      ["too_many_starters"],
    ],
  ] as const)("%s", (_, starters, substitutes, settings, valid, complete, codes) => {
    const result = validateRoster(roster(starters, substitutes), settings);
    expect(result.valid).toBe(valid);
    expect(result.complete).toBe(complete);
    expect(result.issues.map((i) => i.code)).toEqual(codes);
    expect(result.starters).toBe(starters);
    expect(result.substitutes).toBe(substitutes);
  });

  it("compte les titulaires manquants", () => {
    expect(validateRoster(roster(0, 0), threeVsThree).missingStarters).toBe(2);
    expect(validateRoster(roster(3, 0), threeVsThree).missingStarters).toBe(0);
  });

  it("doublon dans une liste ou entre les deux : invalide", () => {
    const inList = validateRoster({ starters: ["a", "a"], substitutes: [] }, threeVsThree);
    expect(inList.issues.map((i) => i.code)).toEqual(["duplicate_member"]);
    const across = validateRoster({ starters: ["a", "b"], substitutes: ["a"] }, threeVsThree);
    expect(across).toMatchObject({ valid: false, complete: false });
    expect(across.issues.map((i) => i.code)).toEqual(["duplicate_member"]);
  });

  it("messages en français, précis", () => {
    const [starters, subs] = validateRoster(roster(4, 2), threeVsThree).issues;
    expect(starters?.message).toBe(
      "Titulaires au maximum : 3 titulaires autorisés, 4 dans l'équipe.",
    );
    expect(subs?.message).toBe("Remplaçants au maximum : 1 remplaçant autorisé, 2 dans l'équipe.");
    const none = validateRoster(roster(1, 1), { teamSizeMin: 1, teamSize: 2, maxSubs: 0 });
    expect(none.issues[0]?.message).toBe("Ce tournoi n'accepte aucun remplaçant.");
  });
});

describe("rosterSlots", () => {
  it("places libres par rôle, jamais négatives", () => {
    expect(rosterSlots(roster(1, 0), threeVsThree)).toEqual({ starter: 2, substitute: 1 });
    expect(rosterSlots(roster(3, 1), threeVsThree)).toEqual({ starter: 0, substitute: 0 });
    expect(rosterSlots(roster(5, 3), threeVsThree)).toEqual({ starter: 0, substitute: 0 });
  });
});

describe("checkRosterSettingsChange", () => {
  const teams = [
    { id: "a", name: "Équipe A", starters: 3, substitutes: 1 },
    { id: "b", name: "Équipe B", starters: 2, substitutes: 0 },
  ];

  it("réduire teamSize ou maxSubs sous une composition : bloquant", () => {
    expect(
      checkRosterSettingsChange(teams, threeVsThree, { ...threeVsThree, teamSize: 2 }).blocked,
    ).toEqual([teams[0]]);
    expect(
      checkRosterSettingsChange(teams, threeVsThree, { ...threeVsThree, maxSubs: 0 }).blocked,
    ).toEqual([teams[0]]);
  });

  it("relever teamSizeMin : permis, signale les équipes devenues incomplètes", () => {
    const change = checkRosterSettingsChange(teams, threeVsThree, {
      ...threeVsThree,
      teamSizeMin: 3,
    });
    expect(change).toEqual({ blocked: [], becameIncomplete: [teams[1]] });
  });

  it("aucun changement : rien à signaler", () => {
    expect(checkRosterSettingsChange(teams, threeVsThree, threeVsThree)).toEqual({
      blocked: [],
      becameIncomplete: [],
    });
  });
});

describe("noms d'équipe", () => {
  it("nettoie le texte brut", () => {
    expect(cleanTeamName("  Les ​  Écureuils\t\n")).toBe("Les Écureuils");
  });

  it("clé sans casse ni accents", () => {
    expect(teamNameKey("Les Écureuils")).toBe(teamNameKey("  les   ECUREUILS "));
    expect(teamNameKey("Les Écureuils")).toBe("les ecureuils");
    expect(teamNameKey("Équipe A")).not.toBe(teamNameKey("Équipe B"));
  });
});
