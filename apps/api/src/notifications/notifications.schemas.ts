import { z } from "zod";
import { NOTIFICATION_LIMITS } from "./notifications.config";

const unknownField = { error: "Champ inconnu." };
const id = z.string().regex(/^[\w-]{1,64}$/, { error: "Identifiant invalide." });

export const inboxQuerySchema = z.strictObject(
  {
    unread: z
      .enum(["true", "false"], { error: "unread vaut true ou false." })
      .optional()
      .transform((v) => v === "true"),
    cursor: id.optional().transform((v) => v ?? null),
    limit: z.coerce
      .number({ error: "limit doit être un nombre." })
      .int({ error: "limit doit être un nombre entier." })
      .min(1, { error: "limit vaut au moins 1." })
      .max(NOTIFICATION_LIMITS.pageMax, {
        error: `limit vaut au plus ${NOTIFICATION_LIMITS.pageMax}.`,
      })
      .default(20),
  },
  unknownField,
);
export type InboxQueryInput = z.infer<typeof inboxQuerySchema>;

export const markReadSchema = z
  .strictObject(
    {
      ids: z
        .array(id, { error: "ids est une liste d'identifiants." })
        .min(1, { error: "ids contient au moins un identifiant." })
        .max(NOTIFICATION_LIMITS.readMaxIds, {
          error: `ids contient au plus ${NOTIFICATION_LIMITS.readMaxIds} identifiants.`,
        })
        .optional(),
      all: z.literal(true, { error: "all vaut true." }).optional(),
    },
    unknownField,
  )
  .refine((b) => (b.ids === undefined) !== (b.all === undefined), {
    error: "Indique soit ids (liste), soit all: true.",
  });
export type MarkReadInput = z.infer<typeof markReadSchema>;

export const registerDeviceSchema = z.strictObject(
  {
    token: z
      .string({ error: "Donne le jeton de l'appareil." })
      .trim()
      .min(16, { error: "Jeton d'appareil invalide." })
      .max(255, { error: "Jeton d'appareil invalide (255 caractères au plus)." })
      // Caractères imprimables seulement : jamais d'espace ni de retour à la ligne
      .regex(/^[\x21-\x7E]+$/, { error: "Jeton d'appareil invalide." }),
    platform: z.literal("android", { error: "Seule la plateforme android est prise en charge." }),
  },
  unknownField,
);
export type RegisterDeviceInput = z.infer<typeof registerDeviceSchema>;

export const deviceIdSchema = id;
