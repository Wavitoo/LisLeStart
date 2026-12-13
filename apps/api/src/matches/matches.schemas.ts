import { z } from "zod";

/** Plus long BO accepté (BO5 aujourd'hui ; marge pour un BO7 futur). */
export const MAX_GAMES = 7;

/** Les champs inconnus sont refusés, comme avec le ValidationPipe global. */
const unknownField = { error: "Champ inconnu." };

/** Les règles (entier, positif, égalité) sont vérifiées par le moteur : ici, seulement la forme. */
const score = z.number({ error: "Le score d'une manche est un nombre (ex. 13)." });

const statValue = z.union(
  [
    z.number(),
    z
      .string()
      .trim()
      .min(1, { error: "Une statistique ne peut pas être vide." })
      .max(120, { error: "Une statistique fait 120 caractères maximum." }),
  ],
  { error: "Une statistique est un nombre, un choix de la liste ou un identifiant de joueur." },
);

export const gameInputSchema = z.strictObject(
  {
    scores: z.tuple([score, score], {
      error: "Donne le score des deux emplacements, dans l'ordre du match (ex. [13, 9]).",
    }),
    stats: z
      .record(z.string().max(32, { error: "Clé de statistique trop longue." }), statValue, {
        error: 'Les statistiques sont un objet clé → valeur (ex. { "carte": "Mirage" }).',
      })
      .default({}),
  },
  unknownField,
);

export const enterResultSchema = z.strictObject(
  {
    games: z
      .array(gameInputSchema, { error: "Les manches doivent être une liste." })
      .min(1, { error: "Ajoute au moins une manche." })
      .max(MAX_GAMES, { error: `${MAX_GAMES} manches maximum.` }),
  },
  unknownField,
);

export type GameInput = z.output<typeof gameInputSchema>;
export type EnterResultInput = z.output<typeof enterResultSchema>;
