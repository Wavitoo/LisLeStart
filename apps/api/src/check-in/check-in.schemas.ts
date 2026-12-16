import { z } from "zod";
import { CHECK_IN_LIMITS as L } from "./check-in.limits";

const unknownField = { error: "Champ inconnu." };

const date = (label: string) =>
  z.iso
    .datetime({
      offset: true,
      error: `${label} : date ISO 8601 attendue, par exemple « 2027-01-23T08:30:00+01:00 ».`,
    })
    .transform((value) => new Date(value));

/**
 * PUT …/check-in-settings : la plage et le délai de grâce, ou null pour supprimer le check-in.
 * Les règles qui dépendent du tournoi (fermeture ≤ début, fermeture à venir) sont vérifiées par
 * le service, avec l'horloge du serveur.
 */
export const checkInSettingsSchema = z
  .strictObject(
    {
      opensAt: date("Ouverture du check-in"),
      closesAt: date("Fermeture du check-in"),
      graceMinutes: z
        .number({ error: "Le délai de grâce est un nombre de minutes." })
        .int({ error: "Le délai de grâce est un nombre entier de minutes." })
        .min(L.minGraceMinutes, {
          error: `Le délai de grâce est d'au moins ${L.minGraceMinutes} minute.`,
        })
        .max(L.maxGraceMinutes, {
          error: `Le délai de grâce est de ${L.maxGraceMinutes} minutes au plus.`,
        })
        .default(L.defaultGraceMinutes),
    },
    unknownField,
  )
  .nullable();
export type CheckInSettingsBody = z.infer<typeof checkInSettingsSchema>;

/** Option des routes de génération (#35, #43) pour un tournoi avec check-in. */
export const confirmExcludeUncheckedField = z
  .boolean({ error: "confirmExcludeUnchecked est un booléen (true ou false)." })
  .default(false);

/** Corps (facultatif) de `POST /stages/:stageId/matches/generate` (#35). */
export const generateMatchesInputSchema = z
  .strictObject({ confirmExcludeUnchecked: confirmExcludeUncheckedField }, unknownField)
  .prefault({});
export type GenerateMatchesInput = z.infer<typeof generateMatchesInputSchema>;
