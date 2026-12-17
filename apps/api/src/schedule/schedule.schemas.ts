import { z } from "zod";
import { SCHEDULE_LIMITS } from "./schedule.limits";

const unknownField = { error: "Champ inconnu." };

export const idSchema = z.string().regex(/^[\w-]{1,64}$/, { error: "Identifiant invalide." });

const instant = (label: string) =>
  z.iso
    .datetime({
      offset: true,
      error: `${label} : date ISO 8601 attendue, par exemple « 2027-01-23T14:30:00+01:00 ».`,
    })
    .transform((value) => new Date(value));

const duration = z
  .number({ error: "La durée est un nombre de minutes." })
  .int({ error: "La durée est un nombre entier de minutes." })
  .min(SCHEDULE_LIMITS.minDurationMinutes, {
    error: `La durée vaut au moins ${SCHEDULE_LIMITS.minDurationMinutes} minutes.`,
  })
  .max(SCHEDULE_LIMITS.maxDurationMinutes, {
    error: `La durée vaut au plus ${SCHEDULE_LIMITS.maxDurationMinutes} minutes (12 h).`,
  });

const confirmConflicts = z
  .boolean({ error: "confirmConflicts vaut true ou false." })
  .optional()
  .default(false);

const round = z
  .number({ error: "Le tour est un nombre." })
  .int({ error: "Le tour est un nombre entier." })
  .min(1, { error: "Le tour vaut au moins 1." })
  .max(1_000, { error: "Tour invalide." });

const roundEntry = z.strictObject(
  {
    round,
    startsAt: instant("startsAt"),
    durationMinutes: duration.nullable().optional().default(null),
  },
  unknownField,
);

const uniqueRounds = (list: { round: number }[]) =>
  new Set(list.map((r) => r.round)).size === list.length;

const tours = z
  .array(roundEntry, { error: "tours est une liste de tours." })
  .min(1, { error: "Donne au moins un tour." })
  .max(SCHEDULE_LIMITS.maxBatch, { error: `Au plus ${SCHEDULE_LIMITS.maxBatch} tours.` })
  .refine(uniqueRounds, { error: "Chaque tour ne figure qu'une fois." });

export const putRoundsSchema = z.strictObject({ tours, confirmConflicts }, unknownField);
export type PutRoundsInput = z.infer<typeof putRoundsSchema>;

export const deleteRoundsQuerySchema = z.strictObject(
  {
    round: z.coerce
      .number({ error: "Le tour est un nombre." })
      .int({ error: "Le tour est un nombre entier." })
      .min(1, { error: "Le tour vaut au moins 1." })
      .optional(),
  },
  unknownField,
);
export type DeleteRoundsQuery = z.infer<typeof deleteRoundsQuerySchema>;

/** Champs modifiables d'un match ; absent : inchangé ; null : retiré. */
const matchFields = {
  scheduledAt: instant("scheduledAt").nullable().optional(),
  estimatedDurationMinutes: duration.nullable().optional(),
  stationId: idSchema.nullable().optional(),
};

const atLeastOne = (b: Record<string, unknown>) =>
  b.scheduledAt !== undefined ||
  b.estimatedDurationMinutes !== undefined ||
  b.stationId !== undefined;

const AT_LEAST_ONE = "Indique au moins scheduledAt, estimatedDurationMinutes ou stationId.";

export const patchMatchScheduleSchema = z
  .strictObject({ ...matchFields, confirmConflicts }, unknownField)
  .refine(atLeastOne, { error: AT_LEAST_ONE });
export type PatchMatchScheduleInput = z.infer<typeof patchMatchScheduleSchema>;

const matchChange = z
  .strictObject({ matchId: idSchema, ...matchFields }, unknownField)
  .refine(atLeastOne, { error: AT_LEAST_ONE });
export type MatchScheduleChange = z.infer<typeof matchChange>;

const matchChanges = z
  .array(matchChange, { error: "matches est une liste." })
  .min(1, { error: "Donne au moins un match." })
  .max(SCHEDULE_LIMITS.maxBatch, { error: `Au plus ${SCHEDULE_LIMITS.maxBatch} matchs.` })
  .refine((list) => new Set(list.map((m) => m.matchId)).size === list.length, {
    error: "Chaque match ne figure qu'une fois.",
  });

export const putMatchesSchema = z.strictObject(
  { matches: matchChanges, confirmConflicts },
  unknownField,
);
export type PutMatchesInput = z.infer<typeof putMatchesSchema>;

export const shiftSchema = z.strictObject(
  {
    fromRound: round.optional(),
    minutes: z
      .number({ error: "minutes est un nombre." })
      .int({ error: "minutes est un nombre entier." })
      .min(-SCHEDULE_LIMITS.maxShiftMinutes, {
        error: `Décalage de ${SCHEDULE_LIMITS.maxShiftMinutes} minutes au plus.`,
      })
      .max(SCHEDULE_LIMITS.maxShiftMinutes, {
        error: `Décalage de ${SCHEDULE_LIMITS.maxShiftMinutes} minutes au plus.`,
      })
      .refine((m) => m !== 0, { error: "Un décalage de 0 minute ne change rien." }),
    confirmConflicts,
  },
  unknownField,
);
export type ShiftInput = z.infer<typeof shiftSchema>;

export const previewSchema = z.strictObject(
  {
    tours: tours.optional(),
    matches: matchChanges.optional(),
  },
  unknownField,
);
export type PreviewInput = z.infer<typeof previewSchema>;

export const callSchema = z.strictObject(
  { stationId: idSchema.optional(), confirmConflicts },
  unknownField,
);
export type CallInput = z.infer<typeof callSchema>;

export const STATION_KINDS = ["POSTE", "TABLE", "TERRAIN", "AUTRE"] as const;

const stationName = z
  .string({ error: "Donne un nom au poste." })
  .trim()
  .min(1, { error: "Donne un nom au poste." })
  .max(60, { error: "Le nom du poste fait 60 caractères au plus." });

const stationNote = z
  .string({ error: "La note est un texte." })
  .trim()
  .max(200, { error: "La note fait 200 caractères au plus." })
  .nullable()
  .transform((v) => (v ? v : null));

const stationOrder = z
  .number({ error: "L'ordre est un nombre." })
  .int({ error: "L'ordre est un nombre entier." })
  .min(0, { error: "L'ordre vaut au moins 0." })
  .max(10_000, { error: "L'ordre vaut au plus 10 000." });

const kind = z.enum(STATION_KINDS, { error: "Type : POSTE, TABLE, TERRAIN ou AUTRE." });

export const createStationSchema = z.strictObject(
  {
    name: stationName,
    kind: kind.optional().default("POSTE"),
    note: stationNote.optional().default(null),
    active: z.boolean({ error: "active vaut true ou false." }).optional().default(true),
    order: stationOrder.optional(),
  },
  unknownField,
);
export type CreateStationInput = z.infer<typeof createStationSchema>;

export const updateStationSchema = z
  .strictObject(
    {
      name: stationName.optional(),
      kind: kind.optional(),
      note: stationNote.optional(),
      active: z.boolean({ error: "active vaut true ou false." }).optional(),
      order: stationOrder.optional(),
    },
    unknownField,
  )
  .refine((b) => Object.values(b).some((v) => v !== undefined), {
    error: "Indique au moins un champ à modifier.",
  });
export type UpdateStationInput = z.infer<typeof updateStationSchema>;

export const scheduleQuerySchema = z.strictObject(
  {
    teamId: idSchema.optional(),
    stationId: idSchema.optional(),
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "day : date AAAA-MM-JJ (fuseau du tournoi)." })
      .optional(),
  },
  unknownField,
);
export type ScheduleQuery = z.infer<typeof scheduleQuerySchema>;

/** Nom normalisé d'un poste : espaces réduits, minuscules, sans accents. */
export function stationNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
