import type { CreateTournamentInput, StageInput } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
// Conversion du formulaire de création du web, validée ici par les schémas de l'API eux-mêmes
import { toApiTournament } from "../../web/lib/api/tournament-payload";
import { checkInSettingsSchema } from "../src/check-in/check-in.schemas";
import { fieldsBodySchema } from "../src/registrations/registration-fields";
import { registrationSettingsSchema } from "../src/registrations/registrations.schemas";
import { createTournamentSchema } from "../src/tournaments/tournaments.schemas";

const STARTS = new Date(Date.now() + 3 * 864e5).toISOString();
const ENDS = new Date(Date.now() + 4 * 864e5).toISOString();

const elim = (format: "single_elimination" | "double_elimination"): StageInput => ({
  format,
  startsOn: null,
  settings: { bestOf: 3, finalBestOf: 5, seeding: "auto", stations: "Table 1, Table 2" },
});
const STAGES = {
  pools: {
    format: "round_robin",
    startsOn: "2027-01-02",
    settings: {
      groupCount: 4,
      groupSize: 4,
      bestOf: 1,
      points: { win: 3, draw: 1, loss: 0 },
      tiebreakers: ["head_to_head", "game_difference"],
      qualifiersPerGroup: 2,
    },
  },
  swiss: {
    format: "swiss",
    startsOn: null,
    settings: { rounds: 5, bestOf: 1, tiebreakers: ["buchholz", "head_to_head"], qualifiers: 8 },
  },
  ffa: {
    format: "free_for_all",
    startsOn: null,
    settings: {
      playersPerMatch: 8,
      matchCount: 3,
      placementPoints: [10, 6, 4, 2, 1],
      qualifiers: 8,
    },
  },
} satisfies Record<string, StageInput>;

function input(overrides: Partial<CreateTournamentInput>): CreateTournamentInput {
  return {
    name: "Coupe test",
    gameId: "jeu-1",
    startsAt: STARTS,
    endsAt: ENDS,
    location: "onsite",
    visibility: "public",
    description: null,
    rules: null,
    participantMode: "solo",
    teamSize: null,
    registrationMode: "approval",
    capacity: 16,
    waitlist: true,
    checkInMinutes: 30,
    customFields: [{ label: "Pseudo Discord", required: true }],
    stages: [STAGES.pools, elim("single_elimination")],
    ...overrides,
  };
}

const issues = (r: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) => (r.success ? [] : r.error!.issues.map((i) => `${i.path.join(".")} : ${i.message}`));

describe("contrat : formulaire de création du web → schémas de l'API", () => {
  it("chaque enchaînement de formats est accepté, en solo comme par équipe", () => {
    const cases: [string, Partial<CreateTournamentInput>][] = [
      ["poules → élimination simple (solo)", {}],
      [
        "suisse → double élimination (équipe)",
        {
          participantMode: "team",
          teamSize: { min: 5, max: 7 },
          stages: [STAGES.swiss, elim("double_elimination")],
        },
      ],
      ["FFA → élimination simple", { stages: [STAGES.ffa, elim("single_elimination")] }],
      [
        "poules → suisse",
        {
          stages: [
            STAGES.pools,
            { ...STAGES.swiss, settings: { ...STAGES.swiss.settings, qualifiers: null } },
          ],
        },
      ],
      ["élimination seule", { stages: [elim("single_elimination")] }],
    ];
    for (const [label, overrides] of cases) {
      expect(
        issues(createTournamentSchema.safeParse(toApiTournament(input(overrides)).body)),
        label,
      ).toEqual([]);
    }
  });

  it("réglages posés après la création : inscription, check-in, champs personnalisés", () => {
    const api = toApiTournament(input({}));
    expect(issues(registrationSettingsSchema.safeParse(api.registration))).toEqual([]);
    expect(issues(checkInSettingsSchema.safeParse(api.checkIn))).toEqual([]);
    expect(issues(fieldsBodySchema.safeParse(api.fields))).toEqual([]);
    expect(
      issues(
        registrationSettingsSchema.safeParse(
          toApiTournament(input({ registrationMode: "open" })).registration,
        ),
      ),
    ).toEqual([]);
  });
});
