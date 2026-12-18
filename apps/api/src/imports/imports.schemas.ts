/** Paramètres et corps des routes d'import (#47), validés par zod (champ inconnu refusé). */
import { IMPORT_KINDS } from "@lislestart/shared";
import { z } from "zod";

const unknownField = { error: "Champ inconnu." };

const bool = (label: string) =>
  z
    .enum(["true", "false"], { error: `${label} vaut true ou false.` })
    .transform((v) => v === "true")
    .default(false);

export const importQuerySchema = z.strictObject(
  {
    kind: z.enum(IMPORT_KINDS, {
      error: `Type d'import : ${IMPORT_KINDS.join(", ")}.`,
    }),
    stageId: z
      .string({ error: "stageId : identifiant de phase attendu." })
      .trim()
      .min(1, { error: "stageId : identifiant de phase attendu." })
      .max(64, { error: "stageId : identifiant trop long." })
      .optional(),
    allowCorrections: bool("allowCorrections"),
  },
  unknownField,
);
export type ImportQuery = z.output<typeof importQuerySchema>;

export const importDecisionSchema = z
  .strictObject(
    {
      confirmInvalidation: z
        .boolean({ error: "confirmInvalidation est un booléen (true ou false)." })
        .default(false),
    },
    unknownField,
  )
  .prefault({});
export type ImportDecision = z.output<typeof importDecisionSchema>;
