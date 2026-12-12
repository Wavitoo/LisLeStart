import { z } from "zod";

export const setTitleSchema = z.strictObject(
  {
    badgeId: z
      .string({ error: "Choisis un badge obtenu, ou null pour ne plus afficher de titre." })
      .max(100, { error: "Identifiant de badge inconnu." })
      .nullable(),
  },
  { error: "Champ inconnu." },
);

export type SetTitleInput = z.infer<typeof setTitleSchema>;
