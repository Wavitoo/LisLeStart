import { z } from "zod";

const unknownField = { error: "Champ inconnu." };

export const createPickemSchema = z.strictObject(
  {
    template: z.enum(["most_picked", "best_on_stat", "total", "ranking", "yes_no"], {
      error: "Choisis l'un des 5 modèles de question.",
    }),
    title: z
      .string({ error: "Écris la question." })
      .trim()
      .min(1, { error: "Écris la question." })
      .max(140, { error: "La question fait 140 caractères maximum." }),
    stageId: z.string().min(1).nullable(),
    subject: z.string({ error: "Choisis le sujet de la question." }).min(1).max(64),
    points: z
      .number({ error: "Indique les points de la question." })
      .int({ error: "Les points sont un nombre entier." })
      .min(1, { error: "Au moins 1 point." })
      .max(1000, { error: "1000 points maximum." }),
    closesAt: z.iso
      .datetime({
        offset: true,
        error: "La clôture est une date ISO 8601 (ex. 2027-01-10T18:00:00Z).",
      })
      .nullable(),
    publish: z.boolean({ error: "publish est un booléen (true ou false)." }),
  },
  unknownField,
);
export type CreatePickemInput = z.infer<typeof createPickemSchema>;

export const cancelPickemSchema = z.strictObject(
  {
    reason: z
      .string({ error: "Indique le motif de l'annulation." })
      .trim()
      .min(1, { error: "Indique le motif de l'annulation." })
      .max(300, { error: "Le motif fait 300 caractères maximum." }),
  },
  unknownField,
);
export type CancelPickemInput = z.infer<typeof cancelPickemSchema>;

export const answerPickemSchema = z.strictObject(
  { optionId: z.string({ error: "Choisis une réponse." }).min(1).max(120) },
  unknownField,
);
export type AnswerPickemInput = z.infer<typeof answerPickemSchema>;
