import { describe, expect, it } from "vitest";
import { toZodFieldErrors } from "../common/zod-validation.pipe";
import {
  createTemplateSchema,
  createTournamentSchema,
  newEditionSchema,
  tournamentSettingsSchema,
} from "./tournaments.schemas";

/** Copie sans certaines clés (évite les variables inutilisées des déstructurations). */
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

const valid = {
  name: "  Coupe d'hiver  ",
  gameId: "game-1",
  startsAt: "2027-01-23T09:00:00+01:00",
  endsAt: "2027-01-23T19:00:00+01:00",
  location: "onsite",
  visibility: "public",
  participantMode: "team",
  teamSize: { min: 5, max: 6 },
  maxSubs: 1,
  capacity: 16,
  stages: [
    { format: "swiss", settings: { rounds: 4, qualifiers: 8 } },
    { format: "single_elimination", settings: { bestOf: 3, finalBestOf: 5 } },
  ],
};

/** Erreurs par champ, comme les renvoie l'API. */
function errorsOf(input: unknown, schema: typeof createTournamentSchema = createTournamentSchema) {
  const result = schema.safeParse(input);
  if (result.success) throw new Error("validation inattendue");
  return toZodFieldErrors(result.error);
}

const fields = (input: unknown) => errorsOf(input).map((error) => error.field);

describe("createTournamentSchema", () => {
  it("accepte un tournoi par équipe, normalise et applique les réglages par défaut", () => {
    const parsed = createTournamentSchema.parse(valid);
    expect(parsed.name).toBe("Coupe d'hiver");
    expect(parsed.startsAt).toEqual(new Date("2027-01-23T08:00:00Z"));
    expect(parsed.description).toBeNull();
    expect(parsed.stages[0]).toEqual({
      format: "swiss",
      settings: {
        rounds: 4,
        qualifiers: 8,
        bestOf: 1,
        seeding: "auto",
        stations: null,
        tiebreakers: ["buchholz", "head_to_head"],
      },
    });
    expect(parsed.stages[1]?.settings).toMatchObject({
      bestOf: 3,
      finalBestOf: 5,
      qualifiers: null,
    });
  });

  it("en solo, renseigne une taille d'équipe de 1 et aucun remplaçant", () => {
    const solo = omit(valid, "teamSize", "maxSubs");
    const parsed = createTournamentSchema.parse({ ...solo, participantMode: "solo" });
    expect(parsed.teamSize).toEqual({ min: 1, max: 1 });
    expect(parsed.maxSubs).toBe(0);
  });

  it("refuse une taille d'équipe ou des remplaçants en solo", () => {
    expect(fields({ ...valid, participantMode: "solo" })).toEqual(["teamSize", "maxSubs"]);
  });

  it("exige la taille d'équipe par équipe, avec min ≤ max et au moins 2 joueurs", () => {
    expect(fields(omit(valid, "teamSize"))).toEqual(["teamSize"]);
    expect(fields({ ...valid, teamSize: { min: 6, max: 5 } })).toEqual(["teamSize.min"]);
    expect(fields({ ...valid, teamSize: { min: 1, max: 1 } })).toEqual(["teamSize.max"]);
    expect(fields({ ...valid, teamSize: { min: 5, max: 21 } })).toEqual(["teamSize.max"]);
  });

  it("refuse une fin avant le début, avec un message lié au champ", () => {
    expect(errorsOf({ ...valid, endsAt: valid.startsAt })).toEqual([
      { field: "endsAt", message: "La fin doit être après le début." },
    ]);
  });

  it("refuse une date sans fuseau horaire en suggérant le bon format", () => {
    const [error] = errorsOf({ ...valid, startsAt: "2027-01-23 09:00" });
    expect(error?.field).toBe("startsAt");
    expect(error?.message).toContain("2027-01-23T09:00:00+01:00");
  });

  it("refuse les champs inconnus, y compris dans les réglages d'étape", () => {
    expect(
      fields({
        ...valid,
        prize: 100,
        stages: [{ format: "single_elimination", settings: { bestOf: 3, mise: 5 } }],
      }),
    ).toEqual(["stages.0.settings.mise", "prize"]);
  });

  it("exige au moins une étape et au plus cinq", () => {
    expect(fields({ ...valid, stages: [] })).toEqual(["stages"]);
    const many = Array.from({ length: 6 }, () => ({ format: "round_robin" }));
    expect(fields({ ...valid, stages: many })).toContain("stages");
  });

  it("refuse un format inconnu et un BO hors 1, 3, 5", () => {
    expect(fields({ ...valid, stages: [{ format: "ladder" }] })).toEqual(["stages.0.format"]);
    expect(
      fields({ ...valid, stages: [{ format: "single_elimination", settings: { bestOf: 2 } }] }),
    ).toEqual(["stages.0.settings.bestOf"]);
  });

  it("exige les réglages propres au format (rondes en suisse, points en FFA)", () => {
    expect(fields({ ...valid, stages: [{ format: "swiss", settings: {} }] })).toEqual([
      "stages.0.settings.rounds",
    ]);
    expect(fields({ ...valid, stages: [{ format: "free_for_all", settings: {} }] })).toEqual([
      "stages.0.settings.lobbySize",
      "stages.0.settings.placementPoints",
    ]);
  });

  it("vérifie les qualifiés : obligatoires entre étapes, décroissants, absents à la fin", () => {
    const stages = (q1: number | null, q2: number | null) => [
      { format: "round_robin", settings: { qualifiers: q1 } },
      { format: "swiss", settings: { rounds: 3, qualifiers: q2 } },
      { format: "single_elimination" },
    ];
    expect(fields({ ...valid, stages: stages(null, 4) })).toEqual(["stages.0.settings.qualifiers"]);
    expect(fields({ ...valid, stages: stages(16, 4) })).toEqual(["stages.0.settings.qualifiers"]);
    expect(fields({ ...valid, stages: stages(8, 8) })).toEqual(["stages.1.settings.qualifiers"]);
    expect(createTournamentSchema.safeParse({ ...valid, stages: stages(8, 4) }).success).toBe(true);
    expect(
      fields({ ...valid, stages: [{ format: "single_elimination", settings: { qualifiers: 4 } }] }),
    ).toEqual(["stages.0.settings.qualifiers"]);
  });

  it("transforme un texte vide en null et limite sa longueur", () => {
    expect(createTournamentSchema.parse({ ...valid, rules: "   " }).rules).toBeNull();
    expect(fields({ ...valid, description: "x".repeat(2001) })).toEqual(["description"]);
  });
});

describe("newEditionSchema", () => {
  it("n'accepte que le nom et les dates", () => {
    const edition = { name: "Édition 2", startsAt: valid.startsAt, endsAt: valid.endsAt };
    expect(newEditionSchema.parse(edition).name).toBe("Édition 2");
    expect(newEditionSchema.safeParse({ ...edition, capacity: 8 }).success).toBe(false);
  });
});

describe("createTemplateSchema et tournamentSettingsSchema", () => {
  it("un modèle n'a pas de dates", () => {
    const template = omit(valid, "startsAt", "endsAt");
    expect(createTemplateSchema.safeParse(template).success).toBe(true);
    expect(createTemplateSchema.safeParse(valid).success).toBe(false);
  });

  it("relit une configuration déjà normalisée sans la modifier", () => {
    const settings = omit(valid, "name", "gameId", "startsAt", "endsAt");
    const once = tournamentSettingsSchema.parse(settings);
    expect(tournamentSettingsSchema.parse(once)).toEqual(once);
    const solo = tournamentSettingsSchema.parse({
      ...settings,
      participantMode: "solo",
      teamSize: undefined,
      maxSubs: undefined,
    });
    expect(tournamentSettingsSchema.parse(solo)).toEqual(solo);
  });
});
