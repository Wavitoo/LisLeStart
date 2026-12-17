/**
 * Bornes de la planification (#46), documentées dans docs/schedule.md. Modifiables ici, en un
 * seul endroit ; les schémas de validation et les messages d'erreur les lisent.
 */
export const SCHEDULE_LIMITS = {
  /** Durée estimée d'un match, en minutes. */
  minDurationMinutes: 5,
  maxDurationMinutes: 720,
  /** Durée de dernier recours (ni match, ni tour, ni phase, ni jeu). */
  defaultDurationMinutes: 30,
  /** Décalage groupé, en minutes, dans un sens ou dans l'autre. */
  maxShiftMinutes: 1_440,
  /** Matchs ou tours dans une même requête. */
  maxBatch: 256,
  /** Postes par tournoi. */
  maxStations: 100,
  /** Délai minimal entre deux appels d'un même match (rappel). */
  recallDelayMs: 5 * 60_000,
} as const;
