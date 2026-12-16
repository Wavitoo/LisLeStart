import { z } from "zod";

/** Les champs inconnus sont refusés, comme avec le ValidationPipe global. */
const unknownField = { error: "Champ inconnu." };

/** Au plus 64 poules et 256 places (MAX_CAPACITY des tournois). */
const MAX_RANK = 256;

const int = (label: string, min: number, max: number) =>
  z
    .number({ error: `${label} doit être un nombre.` })
    .int({ error: `${label} doit être un nombre entier.` })
    .min(min, { error: `${label} vaut au moins ${min}.` })
    .max(max, { error: `${label} vaut au plus ${max}.` });

const groupId = z
  .string({ error: "La poule est une lettre (ex. « A »)." })
  .trim()
  .regex(/^[A-Z]{1,2}$/, { error: "La poule est une lettre majuscule (ex. « A », « B »)." });

const groupRankRef = z.strictObject(
  { group: groupId, rank: int("La place dans la poule", 1, MAX_RANK) },
  unknownField,
);

const bestOfRank = z.strictObject(
  {
    rank: int("Le rang des meilleurs (ex. 3 pour les meilleurs 3es)", 2, MAX_RANK),
    count: int("Le nombre de meilleurs", 1, 64),
  },
  unknownField,
);

export const qualificationRuleSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject(
      {
        kind: z.literal("top_per_group"),
        perGroup: int("Le nombre de qualifiés par poule", 1, MAX_RANK),
        bestOfRank: bestOfRank.optional(),
      },
      unknownField,
    ),
    z.strictObject(
      { kind: z.literal("top_overall"), count: int("Le nombre de qualifiés", 2, MAX_RANK) },
      unknownField,
    ),
    z.strictObject(
      {
        kind: z.literal("explicit"),
        refs: z
          .array(groupRankRef, {
            error: "refs est une liste de places (ex. { group: « A », rank: 1 }).",
          })
          .min(1, { error: "Donne au moins une place qualifiée." })
          .max(MAX_RANK),
        bestOfRank: bestOfRank.optional(),
      },
      unknownField,
    ),
  ],
  { error: "Règle de qualification : top_per_group, top_overall ou explicit." },
);

const placementRef = z.union(
  [
    z.literal("bye"),
    groupRankRef,
    z.strictObject(
      {
        bestOfRank: int("Le rang des meilleurs", 2, MAX_RANK),
        index: int("Le numéro parmi les meilleurs", 1, 64),
      },
      unknownField,
    ),
  ],
  {
    error:
      "Une place est « bye », { group, rank } (ex. 1er de A) ou { bestOfRank, index } (ex. meilleur 3e n° 1).",
  },
);

export const placementRuleSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("seeded") }, unknownField),
    z.strictObject({ kind: z.literal("cross_groups") }, unknownField),
    z.strictObject(
      {
        kind: z.literal("explicit_pairs"),
        pairs: z
          .array(z.tuple([placementRef, placementRef]), {
            error: "pairs est une liste de matchs du premier tour, chacun une paire de places.",
          })
          .min(1, { error: "Donne au moins un match." })
          .max(MAX_RANK / 2),
      },
      unknownField,
    ),
  ],
  { error: "Placement : seeded, cross_groups ou explicit_pairs." },
);

const teamId = z
  .string({ error: "Un identifiant d'équipe est un texte." })
  .trim()
  .min(1, { error: "Un identifiant d'équipe ne peut pas être vide." })
  .max(64);

/** Corps de `PUT /stages/:stageId/qualification`. */
export const qualificationInputSchema = z.strictObject(
  {
    sourceStageId: z
      .string({ error: "Indique la phase source (sourceStageId)." })
      .trim()
      .min(1, { error: "Indique la phase source (sourceStageId)." }),
    rule: qualificationRuleSchema,
    placement: placementRuleSchema.default({ kind: "cross_groups" }),
    tiebreaks: z
      .array(
        z.strictObject(
          {
            teams: z
              .array(teamId)
              .min(2, { error: "Une égalité concerne au moins 2 équipes." })
              .max(MAX_RANK)
              .refine((ids) => new Set(ids).size === ids.length, {
                error: "Chaque équipe ne figure qu'une fois dans une décision.",
              }),
          },
          unknownField,
        ),
      )
      .max(64)
      .default([]),
  },
  unknownField,
);
export type QualificationInputBody = z.infer<typeof qualificationInputSchema>;

/** Corps de `PUT /stages/:stageId/seeding`. */
export const seedingInputSchema = z
  .strictObject(
    {
      mode: z.enum(["AUTO", "MANUAL"], {
        error: "mode vaut AUTO (déduit des règles) ou MANUAL (ordre fourni).",
      }),
      order: z.array(teamId).max(MAX_RANK).optional(),
      confirmInvalidation: z
        .boolean({ error: "confirmInvalidation est un booléen (true ou false)." })
        .default(false),
    },
    unknownField,
  )
  .superRefine((value, ctx) => {
    if (value.mode === "MANUAL" && !value.order) {
      ctx.addIssue({
        code: "custom",
        path: ["order"],
        message:
          "Seeding manuel : donne l'ordre des équipes (order), de la tête de série 1 à la dernière.",
      });
    }
    if (value.mode === "AUTO" && value.order) {
      ctx.addIssue({
        code: "custom",
        path: ["order"],
        message: "Seeding automatique : retire « order » (ou passe en MANUAL).",
      });
    }
  });
export type SeedingInputBody = z.infer<typeof seedingInputSchema>;

/** Corps (facultatif) de `POST /stages/:stageId/generate`. */
export const generateInputSchema = z
  .strictObject(
    {
      confirmInvalidation: z
        .boolean({ error: "confirmInvalidation est un booléen (true ou false)." })
        .default(false),
      /** Check-in (#32) : déclarer absentes les inscriptions dont l'échéance court encore. */
      confirmExcludeUnchecked: z
        .boolean({ error: "confirmExcludeUnchecked est un booléen (true ou false)." })
        .default(false),
    },
    unknownField,
  )
  .prefault({});
export type GenerateInputBody = z.infer<typeof generateInputSchema>;
