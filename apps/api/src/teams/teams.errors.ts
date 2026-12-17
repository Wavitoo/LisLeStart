import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from "@nestjs/common";
import type { RosterIssue } from "@lislestart/shared";

/**
 * Erreurs des équipes (#31), en français. Aucune ne reprend un jeton d'invitation, son hachage,
 * un pseudo ni une réponse à un champ personnalisé.
 */

export type TeamConflictCode =
  | "imported"
  | "solo_tournament"
  | "frozen"
  | "closed"
  | "not_yet_open"
  | "ended"
  | "rejected"
  | "not_active"
  | "roster_locked"
  | "team_name_taken"
  | "already_in_team"
  | "already_registered"
  | "roster_full"
  | "captain_must_transfer"
  | "already_captain"
  | "new_captain_rejected"
  | "no_free_slot"
  | "uses_above_free_slots"
  | "invitation_limit"
  | "match_in_progress"
  | "tournament_finished";

export type InvitationGoneCode =
  | "invitation_expired"
  | "invitation_revoked"
  | "invitation_exhausted"
  | "team_disbanded"
  | "roster_locked"
  | "registration_inactive";

export const teamConflict = (
  code: TeamConflictCode,
  message: string,
  extra: Record<string, unknown> = {},
) => new ConflictException({ statusCode: 409, code, message, ...extra });

export const invitationGone = (code: InvitationGoneCode, message: string) =>
  new GoneException({ statusCode: 410, code, message });

export const teamNotFound = () => new NotFoundException("Équipe introuvable.");
export const memberNotFound = () =>
  new NotFoundException("Ce joueur n'est pas membre de l'équipe.");
export const noTeam = () => new NotFoundException("Tu n'es membre d'aucune équipe de ce tournoi.");
export const invitationNotFound = () => new NotFoundException("Invitation introuvable.");

/** 404 uniforme : jeton inconnu ou mal formé, sans jamais le reprendre. */
export const unknownToken = () => new NotFoundException("Lien d'invitation inconnu.");

export const captainOnly = () => new ForbiddenException("Réservé au capitaine de l'équipe.");
export const captainOrAdminOnly = () =>
  new ForbiddenException("Réservé au capitaine de l'équipe et aux administrateurs.");
export const membersOnly = () =>
  new ForbiddenException("Réservé aux membres de l'équipe et aux administrateurs.");

export const ROSTER_LOCKED_MESSAGE =
  "La composition de l'équipe est verrouillée : la première phase est générée ou le tournoi a " +
  "commencé. Pour un remplacement en cours de tournoi, adresse-toi à l'organisation (issue #45).";

/**
 * Composition verrouillée. `hint` (#45) indique la seule voie ouverte : l'échange titulaire /
 * remplaçant. Le message, lui, ne change pas.
 */
export const rosterLocked = () =>
  teamConflict("roster_locked", ROSTER_LOCKED_MESSAGE, {
    hint: {
      action: "swap",
      method: "POST",
      path: "/teams/{id}/members/swap",
      message:
        "Un titulaire peut encore être échangé avec un remplaçant de l'équipe (capitaine ou " +
        "administrateur), hors match en cours.",
    },
  });

export const matchInProgress = () =>
  teamConflict(
    "match_in_progress",
    "L'équipe joue un match en cours ou en litige : fais l'échange après ce match.",
  );

export const tournamentFinished = () =>
  teamConflict(
    "tournament_finished",
    "Toutes les phases du tournoi sont terminées : plus aucun échange n'est possible.",
  );

export const soloTournament = (tournamentId: string) =>
  teamConflict(
    "solo_tournament",
    "Ce tournoi se joue en solo : inscris-toi individuellement, sans équipe.",
    {
      alternative: {
        action: "register",
        method: "POST",
        path: `/tournaments/${tournamentId}/registrations`,
      },
    },
  );

export const rosterFull = (issues: RosterIssue[]) =>
  teamConflict(
    "roster_full",
    issues.map((issue) => issue.message).join(" ") || "Plus de place dans l'équipe pour ce rôle.",
    { issues },
  );

export const captainMustTransfer = () =>
  teamConflict(
    "captain_must_transfer",
    "Le capitaine ne peut pas quitter l'équipe ni en être retiré : transfère d'abord le " +
      "capitanat à un membre (POST /teams/{id}/captain) ou dissous l'équipe.",
  );
