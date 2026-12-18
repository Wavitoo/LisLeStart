import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { RosterIssue } from "@lislestart/shared";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";
import type { SettingsIssue } from "./check-in.rules";

/** Codes des refus du check-in (#32), en plus de ceux de #30 (imported, frozen, no_show). */
export type CheckInConflictCode =
  | "check_in_not_configured"
  | "check_in_not_open"
  | "check_in_closed"
  | "check_in_settings_locked"
  | "check_in_closes_in_past"
  | "check_in_pending"
  | "not_accepted"
  | "roster_incomplete"
  | "no_free_place"
  | "not_imported_team";

const conflict = (code: CheckInConflictCode, message: string, extra: object = {}) =>
  new ConflictException({ statusCode: 409, code, message, ...extra });

export const notConfigured = () =>
  conflict("check_in_not_configured", "Ce tournoi n'a pas de check-in.");

export const notOpenYet = (opensAt: Date) =>
  conflict(
    "check_in_not_open",
    `Le check-in n'est pas encore ouvert : il ouvre le ${opensAt.toISOString()}.`,
    { opensAt },
  );

export const deadlinePassed = (deadline: Date) =>
  conflict(
    "check_in_closed",
    `Le check-in est fermé pour toi depuis le ${deadline.toISOString()} (échéance atteinte).`,
    { deadline },
  );

export const settingsLocked = () =>
  conflict(
    "check_in_settings_locked",
    "Le check-in est clos (et a pu être traité) : sa plage ne peut plus changer.",
  );

export const closesInPast = () =>
  conflict(
    "check_in_closes_in_past",
    "La fermeture du check-in est déjà passée : choisis une date à venir.",
  );

const STATUS_MESSAGES: Record<Exclude<RegistrationStatusName, "accepted">, string> = {
  pending:
    "L'inscription attend encore la décision d'un administrateur : le check-in est réservé aux " +
    "inscriptions acceptées.",
  waitlisted:
    "L'inscription est en liste d'attente : le check-in sera possible si une place se libère " +
    "(une échéance personnelle sera alors affichée).",
  rejected: "L'inscription a été refusée : pas de check-in.",
  cancelled: "L'inscription est annulée : pas de check-in.",
  no_show:
    "Absent au check-in : la place est passée à la liste d'attente. Seul un administrateur peut " +
    "remettre l'inscription, s'il reste une place.",
};

export const statusMessage = (status: Exclude<RegistrationStatusName, "accepted">) =>
  STATUS_MESSAGES[status];

export const notAccepted = (status: Exclude<RegistrationStatusName, "accepted">) =>
  status === "no_show"
    ? new ConflictException({ statusCode: 409, code: "no_show", message: STATUS_MESSAGES.no_show })
    : conflict("not_accepted", STATUS_MESSAGES[status], { status });

export const rosterIncomplete = (missingStarters: number, issues: RosterIssue[]) =>
  conflict(
    "roster_incomplete",
    missingStarters > 0
      ? `L'équipe est incomplète : il manque ${missingStarters} titulaire${missingStarters > 1 ? "s" : ""} ` +
          "pour faire le check-in."
      : "La composition de l'équipe n'est pas valide : corrige-la avant le check-in.",
    { missingStarters, issues },
  );

export const noFreePlace = () =>
  conflict(
    "no_free_place",
    "Toutes les places sont prises : cette équipe absente ne peut pas être remise.",
  );

export interface PendingCheckIn {
  /** null : équipe importée par fichier (#47), sans inscription ni échéance. */
  registrationId: string | null;
  teamId: string | null;
  deadline: Date | null;
  isReplacement: boolean;
}

export const pendingCheckIns = (pending: PendingCheckIn[]) =>
  conflict(
    "check_in_pending",
    (pending.length === 1
      ? "Une inscription acceptée n'a pas encore fait son check-in et son échéance court encore"
      : `${pending.length} inscriptions acceptées n'ont pas encore fait leur check-in et leur ` +
        "échéance court encore") +
      " : attends l'échéance, ou " +
      "relance avec confirmExcludeUnchecked: true pour les déclarer absentes (sans nouvelle promotion).",
    { pending },
  );

/** Annulation de check-in par l'administrateur : réservée aux équipes importées (#47). */
export const notImportedTeam = () =>
  conflict(
    "not_imported_team",
    "Seul le check-in d'une équipe importée par fichier s'annule ici ; une inscription annule le " +
      "sien elle-même (DELETE /tournaments/{id}/check-in).",
  );

export const notCaptain = () =>
  new ForbiddenException({
    statusCode: 403,
    message: "Seul le capitaine fait (ou annule) le check-in de l'équipe.",
  });

export const notRegistered = () => new NotFoundException("Tu n'es pas inscrit à ce tournoi.");
export const teamNotFound = () => new NotFoundException("Équipe introuvable dans ce tournoi.");

export const invalidSettings = (issues: SettingsIssue[]) =>
  new BadRequestException({
    statusCode: 400,
    message: "Certains champs sont invalides.",
    errors: issues,
  });
