import { z } from "zod";
import type { SyncConfig } from "./sync.config";

const unknownField = { error: "Champ inconnu." };

/** Corps de `PUT /tournaments/:id/sync` ; l'intervalle reste dans les bornes de la configuration. */
export function syncSettingsSchema(config: SyncConfig) {
  const min = config.interval.minMs / 1000;
  const max = config.interval.maxMs / 1000;
  return z.strictObject(
    {
      enabled: z.boolean({ error: "Indique enabled : true pour activer, false pour arrêter." }),
      forceWindow: z.boolean({ error: "forceWindow est un booléen." }).optional(),
      intervalSeconds: z
        .number({ error: `L'intervalle est un nombre de secondes, de ${min} à ${max}.` })
        .int({ error: `L'intervalle est un nombre entier de secondes, de ${min} à ${max}.` })
        .min(min, { error: `L'intervalle fait au moins ${min} s.` })
        .max(max, { error: `L'intervalle fait au plus ${max} s.` })
        .optional(),
    },
    unknownField,
  );
}

export type SyncSettingsBody = z.infer<ReturnType<typeof syncSettingsSchema>>;
