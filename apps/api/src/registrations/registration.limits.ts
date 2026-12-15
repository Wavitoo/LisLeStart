/**
 * Limites des inscriptions (#30), validées par l'API. Modifiables ici ; documentées dans
 * docs/registrations.md (à mettre à jour avec toute modification).
 */
export const REGISTRATION_LIMITS = {
  /** Champs personnalisés par tournoi, archivés non compris. */
  maxFields: 20,
  /** Clé stable d'un champ : minuscules, chiffres et « _ », commence par une lettre. */
  keyPattern: /^[a-z][a-z0-9_]{0,39}$/,
  maxLabel: 120,
  maxHelpText: 500,
  /** Longueur maximale (et par défaut) d'une réponse en texte court. */
  maxShortText: 200,
  /** Longueur maximale (et par défaut) d'une réponse en texte long. */
  maxLongText: 2000,
  /** Longueur maximale (et par défaut) d'un lien. */
  maxUrl: 2048,
  /** Bornes d'une réponse numérique (entier). */
  minNumber: -1_000_000_000,
  maxNumber: 1_000_000_000,
  minChoices: 2,
  maxChoices: 30,
  maxChoiceLabel: 80,
  /** Motif d'un refus. */
  maxReason: 500,
  /** Pagination de la liste des inscriptions (administrateur). */
  defaultPageSize: 50,
  maxPageSize: 100,
} as const;

/** Limite de débit des routes d'écriture d'un utilisateur (inscription, réponses). */
export const REGISTRATION_THROTTLE = { default: { limit: 10, ttl: 60_000 } };
