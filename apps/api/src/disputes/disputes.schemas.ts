import { z } from "zod";
import { enterResultSchema } from "../matches/matches.schemas";
import { boundedText } from "./text";

const unknownField = { error: "Champ inconnu." };

/** Déclaration écrite d'un camp et note de l'administrateur : 2 000 caractères. */
export const MAX_STATEMENT_LENGTH = 2_000;
export const MAX_URL_LENGTH = 2_048;

const id = (field: string) =>
  z
    .string({ error: `${field} : identifiant attendu.` })
    .trim()
    .min(1, { error: `${field} : identifiant attendu.` })
    .max(64, { error: `${field} : identifiant trop long.` });

/** Même forme que la saisie de l'administrateur (#35) : manches dans l'ordre des emplacements. */
export const declareSchema = z.strictObject({ games: enterResultSchema.shape.games }, unknownField);

export const confirmSchema = z.strictObject({ declarationId: id("declarationId") }, unknownField);

export const contestSchema = z
  .strictObject(
    { statement: boundedText("La déclaration écrite", MAX_STATEMENT_LENGTH).optional() },
    unknownField,
  )
  .optional()
  .transform((body) => body ?? {});

export const statementSchema = z.strictObject(
  { text: boundedText("La déclaration écrite", MAX_STATEMENT_LENGTH) },
  unknownField,
);

/**
 * Lien de preuve : https seulement, sans identifiants dans l'adresse. Le serveur ne le suit
 * jamais et ne le récupère jamais (aucune requête réseau) : il est stocké et affiché comme texte.
 */
export const httpsUrl = z
  .string({ error: "Le lien est une adresse https://… ." })
  .trim()
  .min(1, { error: "Le lien est une adresse https://… ." })
  .max(MAX_URL_LENGTH, { error: `Le lien fait ${MAX_URL_LENGTH} caractères maximum.` })
  .transform((value, ctx) => {
    let url: URL;
    try {
      // eslint-disable-next-line no-control-regex
      if (/[\s\u0000-\u001F\u007F]/.test(value)) throw new Error("caractère interdit");
      url = new URL(value);
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "Adresse invalide : exemple https://exemple.test/clip.",
      });
      return z.NEVER;
    }
    if (url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "Seuls les liens https:// sont acceptés." });
      return z.NEVER;
    }
    if (url.username || url.password) {
      ctx.addIssue({
        code: "custom",
        message: "Retire l'identifiant et le mot de passe de l'adresse.",
      });
      return z.NEVER;
    }
    if (url.href.length > MAX_URL_LENGTH) {
      ctx.addIssue({
        code: "custom",
        message: `Le lien fait ${MAX_URL_LENGTH} caractères maximum.`,
      });
      return z.NEVER;
    }
    return url.href;
  });

export const linkSchema = z.strictObject({ url: httpsUrl }, unknownField);

const note = boundedText("La note", MAX_STATEMENT_LENGTH);

export const resolveSchema = z.discriminatedUnion(
  "decision",
  [
    z.strictObject(
      { decision: z.literal("ACCEPT_DECLARATION"), teamId: id("teamId"), note },
      unknownField,
    ),
    z.strictObject(
      { decision: z.literal("SET_RESULT"), games: enterResultSchema.shape.games, note },
      unknownField,
    ),
    z
      .strictObject(
        {
          decision: z.literal("FORFEIT"),
          forfeitingTeamId: id("forfeitingTeamId").optional(),
          both: z.literal(true, { error: "both vaut true pour un double forfait." }).optional(),
          note,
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
      }),
    z.strictObject({ decision: z.literal("REPLAY"), note }, unknownField),
  ],
  {
    error:
      "decision vaut ACCEPT_DECLARATION, SET_RESULT, FORFEIT ou REPLAY (avec une note obligatoire).",
  },
);

export const disputeListQuerySchema = z.strictObject(
  {
    status: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(
        z.enum(["open", "resolved", "superseded"], {
          error: "status vaut open, resolved ou superseded.",
        }),
      )
      .optional(),
  },
  unknownField,
);

export type DeclareInput = z.output<typeof declareSchema>;
export type ConfirmInput = z.output<typeof confirmSchema>;
export type ContestInput = z.output<typeof contestSchema>;
export type StatementInput = z.output<typeof statementSchema>;
export type LinkInput = z.output<typeof linkSchema>;
export type ResolveInput = z.output<typeof resolveSchema>;
export type DisputeListQuery = z.output<typeof disputeListQuerySchema>;
