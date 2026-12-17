import { z } from "zod";
import { isValidTimeZone } from "../notifications/notifications.text";

/** Plafonds validés par l'API (la base ne vérifie que la cohérence des tailles d'équipe). */
export const MAX_TEAM_SIZE = 20;
export const MAX_SUBS = 10;
export const MAX_CAPACITY = 1024;
export const MAX_STAGES = 5;

export const LOCATIONS = ["online", "onsite", "mixed"] as const;
export const VISIBILITIES = ["public", "invite"] as const;
export const PARTICIPANT_MODES = ["solo", "team"] as const;
export const STAGE_FORMATS = [
  "single_elimination",
  "double_elimination",
  "round_robin",
  "swiss",
  "free_for_all",
] as const;
export const TIEBREAKERS = ["head_to_head", "game_difference", "buchholz"] as const;

export type Location = (typeof LOCATIONS)[number];
export type Visibility = (typeof VISIBILITIES)[number];
export type ParticipantMode = (typeof PARTICIPANT_MODES)[number];
export type StageFormatName = (typeof STAGE_FORMATS)[number];

/** Les champs inconnus sont refusés, comme avec le ValidationPipe global. */
const unknownField = { error: "Champ inconnu." };

const text = (label: string, max: number) =>
  z
    .string({ error: `${label} doit être un texte.` })
    .trim()
    .max(max, { error: `${label} fait ${max} caractères maximum.` })
    .nullable()
    .default(null)
    // Un texte vide équivaut à pas de texte
    .transform((value) => (value ? value : null));

const name = (what: string) =>
  z
    .string({ error: `Donne un nom ${what}.` })
    .trim()
    .min(1, { error: `Donne un nom ${what}.` })
    .max(120, { error: "Le nom fait 120 caractères maximum." });

const id = (message: string) => z.string({ error: message }).min(1, { error: message });

const date = (label: string) =>
  z.iso
    .datetime({
      offset: true,
      error: `${label} : date ISO 8601 attendue, par exemple « 2027-01-23T09:00:00+01:00 ».`,
    })
    .transform((value) => new Date(value));

const bestOf = (label: string) =>
  z.union([z.literal(1), z.literal(3), z.literal(5)], {
    error: `${label} : choisis 1, 3 ou 5 manches gagnantes au plus (BO1, BO3, BO5).`,
  });

const count = (label: string, min: number, max: number) =>
  z
    .number({ error: `${label} doit être un nombre.` })
    .int({ error: `${label} doit être un nombre entier.` })
    .min(min, { error: `${label} vaut au moins ${min}.` })
    .max(max, { error: `${label} vaut au plus ${max}.` });

const tiebreakers = z
  .array(
    z.enum(TIEBREAKERS, {
      error: "Départage possible : head_to_head, game_difference ou buchholz.",
    }),
  )
  .max(TIEBREAKERS.length)
  .refine((list) => new Set(list).size === list.length, {
    error: "Chaque règle de départage ne figure qu'une fois.",
  });

/** Réglages communs à toutes les étapes. */
const commonSettings = {
  bestOf: bestOf("BO de l'étape").default(1),
  seeding: z
    .enum(["auto", "manual"], { error: "Seeding : « auto » ou « manual »." })
    .default("auto"),
  /** Postes, tables ou terrains disponibles ; null = non planifié. */
  stations: z
    .array(z.string().trim().min(1, { error: "Un poste ne peut pas être vide." }).max(40))
    .max(64, { error: "64 postes maximum." })
    .nullable()
    .default(null),
  /** Nombre de qualifiés pour l'étape suivante ; null sur la dernière étape. */
  qualifiers: count("Le nombre de qualifiés", 2, MAX_CAPACITY).nullable().default(null),
  /** Durée estimée d'un match de l'étape (#46) ; absente : celle du jeu, sinon 30 minutes. */
  matchDurationMinutes: z
    .number({ error: "La durée estimée d'un match est un nombre de minutes." })
    .int({ error: "La durée estimée d'un match est un nombre entier de minutes." })
    .min(5, { error: "La durée estimée d'un match est d'au moins 5 minutes." })
    .max(720, { error: "La durée estimée d'un match est de 720 minutes (12 h) au plus." })
    .optional(),
};

const stageSettings = <S extends z.ZodRawShape>(shape: S) =>
  z.strictObject({ ...commonSettings, ...shape }, unknownField);

const eliminationSettings = stageSettings({
  finalBestOf: bestOf("BO de la finale").nullable().default(null),
});

export const stageSchema = z.discriminatedUnion(
  "format",
  [
    z.strictObject(
      { format: z.literal("single_elimination"), settings: eliminationSettings.prefault({}) },
      unknownField,
    ),
    z.strictObject(
      { format: z.literal("double_elimination"), settings: eliminationSettings.prefault({}) },
      unknownField,
    ),
    z.strictObject(
      {
        format: z.literal("round_robin"),
        settings: stageSettings({
          groups: count("Le nombre de poules", 1, 64).default(1),
          tiebreakers: tiebreakers.default(["head_to_head", "game_difference"]),
        }).prefault({}),
      },
      unknownField,
    ),
    z.strictObject(
      {
        format: z.literal("swiss"),
        settings: stageSettings({
          rounds: count("Le nombre de rondes", 1, 20),
          tiebreakers: tiebreakers.default(["buchholz", "head_to_head"]),
        }),
      },
      unknownField,
    ),
    z.strictObject(
      {
        format: z.literal("free_for_all"),
        settings: stageSettings({
          lobbySize: count("La taille d'un salon", 2, 100),
          rounds: count("Le nombre de manches", 1, 50).default(1),
          /** Points par place : placementPoints[0] pour le 1er, etc. */
          placementPoints: z
            .array(count("Les points de placement", 0, 1000))
            .min(1, { error: "Donne au moins les points du 1er (ex. [10, 6, 4, 2])." })
            .max(100),
        }),
      },
      unknownField,
    ),
  ],
  { error: `Format d'étape inconnu : ${STAGE_FORMATS.join(", ")}.` },
);

export type StageInput = z.infer<typeof stageSchema>;

/**
 * Réglages d'un tournoi interne sans nom, jeu ni dates : ce qu'un modèle enregistre
 * (colonne `TournamentTemplate.config`) et ce qu'une duplication recopie.
 */
const settingsShape = {
  location: z.enum(LOCATIONS, { error: "Lieu : « online », « onsite » ou « mixed »." }),
  /**
   * Fuseau horaire IANA du tournoi (#46), pour l'affichage des horaires seulement (les verrous
   * restent en UTC). Absent : Europe/Paris. Le front peut proposer celui du navigateur.
   */
  timezone: z
    .string({ error: "Le fuseau horaire est un nom IANA, par exemple « Europe/Paris »." })
    .trim()
    .max(64, { error: "Le fuseau horaire est un nom IANA, par exemple « Europe/Paris »." })
    .refine(isValidTimeZone, {
      error: "Fuseau horaire inconnu : utilise un nom IANA, par exemple « Europe/Paris ».",
    })
    .optional(),
  visibility: z.enum(VISIBILITIES, {
    error: "Visibilité : « public » ou « invite » (sur invitation).",
  }),
  participantMode: z.enum(PARTICIPANT_MODES, {
    error: "Participation : « solo » ou « team » (par équipe).",
  }),
  teamSize: z
    .strictObject(
      {
        min: count("Le nombre minimum de titulaires", 1, MAX_TEAM_SIZE),
        max: count("La taille maximale d'équipe", 1, MAX_TEAM_SIZE),
      },
      unknownField,
    )
    .optional(),
  maxSubs: count("Le nombre de remplaçants", 0, MAX_SUBS).optional(),
  capacity: count("Le nombre de places", 2, MAX_CAPACITY),
  description: text("La description", 2000),
  rules: text("Le règlement", 10000),
  stages: z
    .array(stageSchema, { error: "Les étapes doivent être une liste." })
    .min(1, { error: "Ajoute au moins une étape (ex. élimination simple)." })
    .max(MAX_STAGES, { error: `${MAX_STAGES} étapes maximum.` }),
};

interface RawSettings {
  participantMode: ParticipantMode;
  teamSize?: { min: number; max: number } | undefined;
  maxSubs?: number | undefined;
  capacity: number;
  stages: StageInput[];
}

/** Vérifications entre champs, communes à la création, aux modèles et à la lecture d'un modèle. */
function checkSettings(settings: RawSettings, ctx: z.RefinementCtx): void {
  const { participantMode, teamSize, maxSubs, capacity, stages } = settings;

  if (participantMode === "solo") {
    if (teamSize && (teamSize.min !== 1 || teamSize.max !== 1)) {
      ctx.addIssue({
        code: "custom",
        path: ["teamSize"],
        message: "En solo, pas de taille d'équipe : retire « teamSize » ou passe en « team ».",
      });
    }
    if (maxSubs) {
      ctx.addIssue({
        code: "custom",
        path: ["maxSubs"],
        message: "En solo, pas de remplaçant : retire « maxSubs » ou passe en « team ».",
      });
    }
  } else if (!teamSize) {
    ctx.addIssue({
      code: "custom",
      path: ["teamSize"],
      message: "Indique la taille des équipes, par exemple { min: 5, max: 5 }.",
    });
  } else if (teamSize.min > teamSize.max) {
    ctx.addIssue({
      code: "custom",
      path: ["teamSize", "min"],
      message: `Le minimum de titulaires (${teamSize.min}) dépasse la taille maximale (${teamSize.max}).`,
    });
  } else if (teamSize.max < 2) {
    ctx.addIssue({
      code: "custom",
      path: ["teamSize", "max"],
      message: "Une équipe compte au moins 2 joueurs ; pour 1 joueur, choisis « solo ».",
    });
  }

  // Qualifiés : sur chaque étape sauf la dernière, en nombre décroissant et inférieur aux places
  let entrants = capacity;
  stages.forEach((stage, index) => {
    const { qualifiers } = stage.settings;
    const path = ["stages", index, "settings", "qualifiers"];
    const isLast = index === stages.length - 1;
    if (isLast) {
      if (qualifiers !== null) {
        ctx.addIssue({
          code: "custom",
          path,
          message: "La dernière étape n'a pas de qualifiés : retire « qualifiers ».",
        });
      }
    } else if (qualifiers === null) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `Indique combien de participants passent à l'étape ${index + 2}.`,
      });
    } else if (qualifiers >= entrants) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `L'étape ${index + 1} reçoit au plus ${entrants} participants : qualifie-en moins (ex. ${Math.max(2, Math.floor(entrants / 2))}).`,
      });
    } else {
      entrants = qualifiers;
    }
  });
}

/** Forme stockée et renvoyée : tailles d'équipe toujours renseignées (1 et 0 en solo). */
function normalize<T extends RawSettings>(settings: T) {
  const solo = settings.participantMode === "solo";
  return {
    ...settings,
    teamSize: solo || !settings.teamSize ? { min: 1, max: 1 } : settings.teamSize,
    maxSubs: solo ? 0 : (settings.maxSubs ?? 0),
  };
}

export const tournamentSettingsSchema = z
  .strictObject(settingsShape, unknownField)
  .superRefine(checkSettings)
  .transform(normalize);

export type TournamentSettings = z.output<typeof tournamentSettingsSchema>;

const schedule = {
  startsAt: date("Début"),
  endsAt: date("Fin"),
};

function checkSchedule(value: { startsAt: Date; endsAt: Date }, ctx: z.RefinementCtx): void {
  if (value.endsAt <= value.startsAt) {
    ctx.addIssue({
      code: "custom",
      path: ["endsAt"],
      message: "La fin doit être après le début.",
    });
  }
}

export const createTournamentSchema = z
  .strictObject(
    {
      name: name("au tournoi"),
      gameId: id("Choisis le jeu du tournoi."),
      ...schedule,
      ...settingsShape,
    },
    unknownField,
  )
  .superRefine(checkSchedule)
  .superRefine(checkSettings)
  .transform(normalize);

export type CreateTournamentInput = z.output<typeof createTournamentSchema>;

/** Duplication ou création depuis un modèle : seul ce qui change d'une édition à l'autre. */
export const newEditionSchema = z
  .strictObject({ name: name("au tournoi"), ...schedule }, unknownField)
  .superRefine(checkSchedule);

export type NewEditionInput = z.output<typeof newEditionSchema>;

export const createTemplateSchema = z
  .strictObject(
    { name: name("au modèle"), gameId: id("Choisis le jeu du modèle."), ...settingsShape },
    unknownField,
  )
  .superRefine(checkSettings)
  .transform(normalize);

export type CreateTemplateInput = z.output<typeof createTemplateSchema>;

/** Enregistrer un tournoi existant comme modèle. */
export const saveAsTemplateSchema = z.strictObject({ name: name("au modèle") }, unknownField);

export type SaveAsTemplateInput = z.output<typeof saveAsTemplateSchema>;
