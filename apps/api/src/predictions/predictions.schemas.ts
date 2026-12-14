import { z } from "zod";

/** Les champs inconnus sont refusés : une heure envoyée par le client n'est jamais lue. */
const unknownField = { error: "Champ inconnu." };

const games = z
  .number({ error: "Le score donne des nombres de manches (ex. [2, 1])." })
  .int({ error: "Un nombre de manches est un entier." })
  .min(0, { error: "Un nombre de manches est positif ou nul." })
  .max(99, { error: "Nombre de manches trop grand." });

/**
 * Corps de `PUT /matches/:id/prediction` (contrat du mobile, `PredictionInput`). Seule la forme
 * est vérifiée ici : l'appartenance du vainqueur au match et la cohérence du score avec le BO
 * dépendent du match et sont vérifiées par le service.
 */
export const predictionInputSchema = z.strictObject(
  {
    winnerId: z
      .string({ error: "Choisis le vainqueur (identifiant d'un des deux participants)." })
      .trim()
      .min(1, { error: "Choisis le vainqueur (identifiant d'un des deux participants)." })
      .max(64, { error: "Identifiant de participant trop long." }),
    score: z
      .tuple([games, games], {
        error: "Le score est une paire de manches dans l'ordre des emplacements (ex. [2, 1]).",
      })
      .nullable()
      .default(null),
  },
  unknownField,
);

export type PredictionInputBody = z.output<typeof predictionInputSchema>;

/** Filtre de `GET /predictions/me`. */
export const myPredictionsQuerySchema = z.strictObject(
  {
    tournamentId: z
      .string({ error: "tournamentId est un identifiant de tournoi." })
      .trim()
      .min(1, { error: "tournamentId est un identifiant de tournoi." })
      .max(64, { error: "tournamentId trop long." })
      .optional(),
  },
  unknownField,
);

export type MyPredictionsQuery = z.output<typeof myPredictionsQuerySchema>;
