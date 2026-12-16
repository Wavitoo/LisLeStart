/**
 * Limites des équipes et des invitations (#31), validées par l'API. Modifiables ici ; documentées
 * dans docs/teams.md (à mettre à jour avec toute modification).
 */
export const TEAM_LIMITS = {
  /** Utilisations d'un lien : au plus ce nombre, et au plus les places libres du rôle. */
  maxInviteUses: 10,
  /** Durée de validité d'un lien, en heures : par défaut et au maximum. */
  defaultInviteHours: 72,
  maxInviteHours: 168,
  /** Liens actifs (ni révoqués, ni expirés, ni épuisés) par équipe. */
  maxActiveInvites: 5,
} as const;

/** Écritures d'un utilisateur sur son équipe (création, nom, membres, liens). */
export const TEAM_THROTTLE = { default: { limit: 20, ttl: 60_000 } };

/** Routes qui reçoivent un jeton (aperçu, acceptation) : limite stricte par client. */
export const INVITATION_THROTTLE = { default: { limit: 10, ttl: 60_000 } };
