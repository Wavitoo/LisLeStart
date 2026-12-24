import type { CreateTournamentInput } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  defaultStage,
  defaultTournamentValues,
  toCreateTournamentInput,
} from "../tournament-form/values";
import { toApiTournament } from "./tournament-payload";

const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 16);

function formInput(
  overrides: Partial<ReturnType<typeof defaultTournamentValues>>,
): CreateTournamentInput {
  return toCreateTournamentInput({
    ...defaultTournamentValues(),
    name: "Coupe test",
    gameId: "jeu-1",
    startsAt: day(3),
    endsAt: day(4),
    capacity: 16,
    ...overrides,
  });
}

// Validation par les schémas de l'API : apps/api/test/tournament-form.contract.test.ts
describe("formulaire de création → API", () => {
  it("poules puis élimination, sur validation, check-in et champ perso : tout est accepté", () => {
    const api = toApiTournament(
      formInput({
        registrationMode: "approval",
        checkIn: true,
        customFields: [
          { label: "Pseudo Discord", required: true },
          { label: "Pseudo Discord", required: false },
        ],
        stages: [
          { ...defaultStage("round_robin"), groupCount: 4, groupSize: 4, qualifiers: 2 },
          { ...defaultStage("single_elimination"), stations: "Table 1, Table 2" },
        ],
      }),
    );
    expect(api.body.stages[0]!.settings).toMatchObject({ groups: 4, qualifiers: 8 });
    expect(api.body.stages[1]!.settings).toMatchObject({ stations: ["Table 1", "Table 2"] });
    expect(api.registration).toEqual({ mode: "validation" });
    expect(api.checkIn).toMatchObject({ closesAt: new Date(day(3)).toISOString() });
    expect(api.fields?.fields.map((f) => f.key)).toEqual(["pseudo_discord", "pseudo_discord_2"]);
  });

  it("chaque format, en solo comme par équipe", () => {
    for (const [first, last] of [
      ["swiss", "double_elimination"],
      ["free_for_all", "single_elimination"],
      ["round_robin", "swiss"],
    ] as const) {
      const api = toApiTournament(
        formInput({
          participantMode: "team",
          checkIn: false,
          // 2 par poule × 4 poules, ou 4 au total : toujours moins que les 16 places
          stages: [
            { ...defaultStage(first), qualifiers: first === "round_robin" ? 2 : 4 },
            defaultStage(last),
          ],
        }),
      );
      expect(api.body.stages[1]!.settings, `${first} → ${last}`).not.toHaveProperty(
        "qualifiers",
        4,
      );
      expect(api.checkIn).toBeNull();
      expect(api.fields).toBeNull();
    }
    const solo = toApiTournament(formInput({ stages: [defaultStage("single_elimination")] }));
    expect("teamSize" in solo.body).toBe(false);
    expect(solo.registration).toEqual({ mode: "open" });
  });
});
