/**
 * Limites du check-in (#32), validées par l'API. Modifiables ici ; documentées dans
 * docs/registrations.md (à mettre à jour avec toute modification).
 */
export const CHECK_IN_LIMITS = {
  /** Délai laissé à un remplaçant promu pour faire son check-in, en minutes. */
  defaultGraceMinutes: 10,
  minGraceMinutes: 1,
  maxGraceMinutes: 120,
  /** Tâche périodique de secours tant qu'une échéance court (le job vise l'échéance suivante). */
  fallbackIntervalMs: 60_000,
  /** Inscriptions en attente parcourues au plus par promotion (les incomplètes sont sautées). */
  waitlistScanLimit: 10_000,
} as const;

/** Limite de débit du check-in d'un utilisateur (confirmer, annuler). */
export const CHECK_IN_THROTTLE = { default: { limit: 10, ttl: 60_000 } };
