import { z } from "zod";
import { MAX_CAPACITY } from "../tournaments/tournaments.schemas";
import { cleanText } from "./registration-fields";
import { REGISTRATION_LIMITS as L } from "./registration.limits";

export const REGISTRATION_MODES = ["open", "validation", "closed"] as const;
export const REGISTRATION_STATUSES = [
  "pending",
  "accepted",
  "waitlisted",
  "rejected",
  "cancelled",
  /** Absent au check-in (#32) : place libérée, équipe et historique conservés. */
  "no_show",
] as const;

export type RegistrationModeName = (typeof REGISTRATION_MODES)[number];
export type RegistrationStatusName = (typeof REGISTRATION_STATUSES)[number];

const unknownField = { error: "Champ inconnu." };

const optionalDate = (label: string) =>
  z.iso
    .datetime({
      offset: true,
      error: `${label} : date ISO 8601 attendue, par exemple « 2027-01-10T18:00:00+01:00 ».`,
    })
    .transform((value) => new Date(value))
    .nullable()
    .default(null);

/** PUT …/registration-settings : remplace le mode et la fenêtre ; la capacité est facultative. */
export const registrationSettingsSchema = z
  .strictObject(
    {
      mode: z.enum(REGISTRATION_MODES, {
        error: "Mode : « open » (ouvertes), « validation » (sur validation) ou « closed ».",
      }),
      opensAt: optionalDate("Ouverture"),
      closesAt: optionalDate("Fermeture"),
      capacity: z
        .number({ error: "Le nombre de places doit être un nombre." })
        .int({ error: "Le nombre de places doit être un nombre entier." })
        .min(2, { error: "Le nombre de places vaut au moins 2." })
        .max(MAX_CAPACITY, { error: `Le nombre de places vaut au plus ${MAX_CAPACITY}.` })
        .optional(),
    },
    unknownField,
  )
  .superRefine((value, ctx) => {
    if (value.opensAt && value.closesAt && value.opensAt >= value.closesAt) {
      ctx.addIssue({
        code: "custom",
        path: ["closesAt"],
        message: "La fermeture doit être après l'ouverture.",
      });
    }
  });

export type RegistrationSettingsInput = z.output<typeof registrationSettingsSchema>;

/** POST …/registrations et PUT …/registrations/me : réponses validées ensuite selon les champs. */
export const answersBodySchema = z.strictObject({ answers: z.unknown().optional() }, unknownField);

export type AnswersBody = z.output<typeof answersBodySchema>;

/** POST …/registrations/:id/reject : motif facultatif, visible de l'administrateur et de l'auteur. */
export const rejectBodySchema = z
  .strictObject(
    {
      reason: z
        .string({ error: "Le motif doit être un texte." })
        .transform((value) => cleanText(value, true))
        .refine((value) => [...value].length <= L.maxReason, {
          error: `Le motif fait ${L.maxReason} caractères maximum.`,
        })
        .nullable()
        .default(null)
        .transform((value) => (value ? value : null)),
    },
    unknownField,
  )
  .prefault({});

export type RejectInput = z.output<typeof rejectBodySchema>;

/** GET …/registrations (administrateur) : filtre et pagination par curseur. */
export const listQuerySchema = z.strictObject(
  {
    status: z
      .enum(REGISTRATION_STATUSES, {
        error: `Statut possible : ${REGISTRATION_STATUSES.join(", ")}.`,
      })
      .optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce
      .number({ error: "« limit » doit être un nombre." })
      .int({ error: "« limit » doit être un nombre entier." })
      .min(1, { error: "« limit » vaut au moins 1." })
      .max(L.maxPageSize, { error: `« limit » vaut au plus ${L.maxPageSize}.` })
      .default(L.defaultPageSize),
  },
  unknownField,
);

export type ListQuery = z.output<typeof listQuerySchema>;
