/**
 * Corps des routes de forfait, disqualification et retard (#45). Validation de forme seulement :
 * les règles du tournoi (équipe du match, phase générée, politique applicable) sont vérifiées par
 * le service, côté serveur.
 */
import { z } from "zod";

const unknownField = { error: "Champ inconnu." };

const id = (label: string) =>
  z
    .string({ error: `${label} : identifiant attendu.` })
    .trim()
    .min(1, { error: `${label} : identifiant attendu.` })
    .max(64, { error: `${label} : identifiant trop long.` });

const reason = (required: boolean) => {
  const text = z
    .string({ error: "Le motif est un texte." })
    .trim()
    .min(1, { error: "Indique le motif." })
    .max(500, { error: "Le motif fait 500 caractères maximum." });
  return required ? text : text.optional();
};

const confirmInvalidation = z
  .boolean({ error: "confirmInvalidation est un booléen (true ou false)." })
  .default(false);

export const forfeitSchema = z
  .strictObject(
    {
      forfeitingTeamId: id("forfeitingTeamId").optional(),
      both: z.literal(true, { error: "both vaut true pour un double forfait." }).optional(),
      reason: reason(false),
      confirmInvalidation,
    },
    unknownField,
  )
  .superRefine((body, ctx) => {
    if ((body.forfeitingTeamId === undefined) === (body.both === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["forfeitingTeamId"],
        message:
          "Indique l'équipe forfait (forfeitingTeamId) ou un double forfait (both: true), pas les deux.",
      });
    }
  });

export const POLICIES = ["keep", "void"] as const;
export const SCOPES = ["stage", "tournament"] as const;

const scopeFields = {
  scope: z.enum(SCOPES, { error: "scope vaut « stage » (une phase) ou « tournament »." }),
  stageId: id("stageId").optional(),
};

const needsStage = (
  body: { scope: (typeof SCOPES)[number]; stageId?: string | undefined },
  ctx: z.RefinementCtx,
) => {
  if (body.scope === "stage" && body.stageId === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["stageId"],
      message: "Portée « stage » : indique la phase (stageId).",
    });
  }
  if (body.scope === "tournament" && body.stageId !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["stageId"],
      message: "Portée « tournament » : ne donne pas de stageId (toutes les phases).",
    });
  }
};

export const disqualifySchema = z
  .strictObject(
    {
      ...scopeFields,
      policy: z.enum(POLICIES, {
        error: "policy vaut « keep » (CONSERVER) ou « void » (ANNULER).",
      }),
      reason: reason(true),
      confirmInvalidation,
    },
    unknownField,
  )
  .superRefine(needsStage);

export const reinstateSchema = z
  .strictObject({ ...scopeFields, reason: reason(false), confirmInvalidation }, unknownField)
  .superRefine(needsStage);

/** Paramètres de l'aperçu (chaîne de requête). */
export const disqualificationPreviewSchema = z
  .strictObject(
    {
      ...scopeFields,
      policy: z
        .enum(POLICIES, { error: "policy vaut « keep » (CONSERVER) ou « void » (ANNULER)." })
        .default("keep"),
    },
    unknownField,
  )
  .superRefine(needsStage);

export const lateSchema = z.strictObject(
  {
    teamId: id("teamId"),
    note: z
      .string({ error: "La note est un texte." })
      .trim()
      .min(1, { error: "La note ne peut pas être vide." })
      .max(200, { error: "La note fait 200 caractères maximum." })
      .optional(),
    expectedDelayMinutes: z
      .number({ error: "expectedDelayMinutes est un nombre de minutes." })
      .int({ error: "expectedDelayMinutes est un nombre entier de minutes." })
      .min(1, { error: "expectedDelayMinutes vaut au moins 1." })
      .max(240, { error: "expectedDelayMinutes vaut au plus 240 (4 h)." })
      .optional(),
  },
  unknownField,
);

export type ForfeitInput = z.output<typeof forfeitSchema>;
export type DisqualifyInput = z.output<typeof disqualifySchema>;
export type ReinstateInput = z.output<typeof reinstateSchema>;
export type DisqualificationPreviewInput = z.output<typeof disqualificationPreviewSchema>;
export type LateInput = z.output<typeof lateSchema>;
