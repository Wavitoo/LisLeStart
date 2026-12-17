/** Réglages de planification (#46) : fuseau du tournoi, durées par étape et par jeu. */
import { describe, expect, it } from "vitest";
import { toZodFieldErrors } from "../common/zod-validation.pipe";
import { createGameSchema } from "../games/games.schemas";
import { createTournamentSchema, tournamentSettingsSchema } from "./tournaments.schemas";

const valid = {
  name: "Coupe fictive",
  gameId: "game-1",
  startsAt: "2027-01-23T09:00:00+01:00",
  endsAt: "2027-01-23T19:00:00+01:00",
  location: "onsite",
  visibility: "public",
  participantMode: "solo",
  capacity: 8,
  stages: [{ format: "single_elimination", settings: { bestOf: 3 } }],
};

const errorsOf = (input: unknown) => {
  const result = createTournamentSchema.safeParse(input);
  if (result.success) throw new Error("validation inattendue");
  return toZodFieldErrors(result.error);
};

describe("fuseau horaire du tournoi", () => {
  it("facultatif : absent de la sortie s'il n'est pas fourni (Europe/Paris en base)", () => {
    expect(createTournamentSchema.parse(valid)).not.toHaveProperty("timezone");
  });

  it("nom IANA accepté, recopié par les réglages (modèles, duplication)", () => {
    expect(createTournamentSchema.parse({ ...valid, timezone: "America/Montreal" }).timezone).toBe(
      "America/Montreal",
    );
    const settings: Record<string, unknown> = { ...valid };
    for (const key of ["name", "gameId", "startsAt", "endsAt"]) delete settings[key];
    expect(tournamentSettingsSchema.parse({ ...settings, timezone: "Asia/Tokyo" }).timezone).toBe(
      "Asia/Tokyo",
    );
  });

  it.each(["Paris", "UTC+2", "Europe/Atlantide", ""])(
    "« %s » refusé, message sur le champ",
    (tz) => {
      expect(errorsOf({ ...valid, timezone: tz })).toEqual([
        {
          field: "timezone",
          message: "Fuseau horaire inconnu : utilise un nom IANA, par exemple « Europe/Paris ».",
        },
      ]);
    },
  );
});

describe("durées estimées", () => {
  it("par étape : 5 à 720 minutes, entier, facultative", () => {
    const withDuration = (value: unknown) => ({
      ...valid,
      stages: [{ format: "single_elimination", settings: { matchDurationMinutes: value } }],
    });
    expect(createTournamentSchema.parse(withDuration(45)).stages[0]!.settings).toMatchObject({
      matchDurationMinutes: 45,
    });
    expect(createTournamentSchema.parse(valid).stages[0]!.settings).not.toHaveProperty(
      "matchDurationMinutes",
    );
    for (const bad of [4, 721, 12.5, "30"]) {
      expect(errorsOf(withDuration(bad))[0]!.field).toBe("stages.0.settings.matchDurationMinutes");
    }
  });

  it("par jeu : 5 à 720 minutes, facultative", () => {
    expect(createGameSchema.parse({ name: "Baby-foot", defaultMatchDurationMinutes: 20 })).toEqual({
      name: "Baby-foot",
      defaultMatchDurationMinutes: 20,
    });
    expect(createGameSchema.parse({ name: "Échecs" })).toEqual({ name: "Échecs" });
    expect(
      createGameSchema.safeParse({ name: "X", defaultMatchDurationMinutes: 721 }).success,
    ).toBe(false);
  });
});
