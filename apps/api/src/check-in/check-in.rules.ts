import type { CheckInSettings } from "../registrations/registrations.repository";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";
import { CHECK_IN_LIMITS } from "./check-in.limits";

/**
 * Règles pures du check-in (#32). L'heure vient toujours de l'horloge du serveur (Clock), jamais
 * du client. Toutes les bornes suivent la convention de #30 et du verrou de #54 : début inclus,
 * fin exclue. À l'instant exact d'une échéance, le check-in est donc refusé et l'inscription est
 * absente : la règle ne dépend pas de l'ordre d'arrivée de deux requêtes.
 */

export const CHECK_IN_STATES = ["not_configured", "not_yet_open", "open", "closed"] as const;
export type CheckInState = (typeof CHECK_IN_STATES)[number];

const MINUTE = 60_000;
const before = (a: Date, b: Date) => a.getTime() < b.getTime();

/** État public de la plage : not_configured, not_yet_open (now < opensAt), open, closed. */
export function checkInState(checkIn: CheckInSettings | null | undefined, now: Date): CheckInState {
  if (!checkIn) return "not_configured";
  if (before(now, checkIn.opensAt)) return "not_yet_open";
  if (before(now, checkIn.closesAt)) return "open";
  return "closed";
}

/** Ce qu'il faut savoir d'une inscription pour décider de son check-in. */
export interface CheckInSubject {
  status: RegistrationStatusName;
  checkedInAt?: Date | null;
  checkInDeadlineAt?: Date | null;
}

/** Échéance d'une inscription : la sienne (remplaçant promu), sinon la fermeture de la plage. */
export function deadlineOf(subject: CheckInSubject, checkIn: CheckInSettings): Date {
  return subject.checkInDeadlineAt ?? checkIn.closesAt;
}

/** Remplaçant promu après la fermeture : il a une échéance personnelle. */
export const isReplacement = (subject: CheckInSubject) => Boolean(subject.checkInDeadlineAt);

export type WindowCheck = "ok" | "not_yet_open" | "deadline_passed";

/**
 * Fenêtre de check-in d'une inscription acceptée : inscrit d'origine, opensAt ≤ now < closesAt ;
 * remplaçant promu, now < son échéance personnelle (il est promu après l'ouverture).
 */
export function checkInWindow(
  subject: CheckInSubject,
  checkIn: CheckInSettings,
  now: Date,
): WindowCheck {
  if (!isReplacement(subject) && before(now, checkIn.opensAt)) return "not_yet_open";
  return before(now, deadlineOf(subject, checkIn)) ? "ok" : "deadline_passed";
}

/** Absent : ACCEPTED, sans check-in, échéance atteinte (now ≥ échéance). */
export function isAbsent(subject: CheckInSubject, checkIn: CheckInSettings, now: Date): boolean {
  return (
    subject.status === "accepted" &&
    !subject.checkedInAt &&
    !before(now, deadlineOf(subject, checkIn))
  );
}

/** Remplaçant dont l'échéance personnelle court encore : il bloque la génération. */
export function isPendingReplacement(
  subject: CheckInSubject,
  checkIn: CheckInSettings,
  now: Date,
): boolean {
  return (
    subject.status === "accepted" &&
    !subject.checkedInAt &&
    isReplacement(subject) &&
    before(now, deadlineOf(subject, checkIn))
  );
}

/**
 * Règle de promotion de la liste d'attente à l'instant `now` :
 * - standard : sans check-in, ou avant la fermeture de la plage (promotion de #30 inchangée) ;
 * - replacement : entre la fermeture et le début ; seules les équipes complètes sont promues,
 *   avec l'échéance personnelle min(now + délai de grâce, startsAt) ;
 * - none : à partir du début du tournoi, plus aucune promotion.
 */
export type PromotionRule =
  { kind: "standard" } | { kind: "replacement"; deadline: Date } | { kind: "none" };

export function promotionRule(
  checkIn: CheckInSettings | null | undefined,
  startsAt: Date,
  now: Date,
): PromotionRule {
  if (!checkIn || before(now, checkIn.closesAt)) return { kind: "standard" };
  if (!before(now, startsAt)) return { kind: "none" };
  return {
    kind: "replacement",
    deadline: replacementDeadline(now, checkIn.graceMinutes, startsAt),
  };
}

/** Échéance d'un remplaçant promu à `now` : min(now + délai de grâce, startsAt). */
export function replacementDeadline(now: Date, graceMinutes: number, startsAt: Date): Date {
  return new Date(Math.min(now.getTime() + graceMinutes * MINUTE, startsAt.getTime()));
}

export interface SettingsIssue {
  field: "opensAt" | "closesAt" | "graceMinutes";
  message: string;
}

/**
 * Réglage valide : opensAt < closesAt ≤ startsAt, délai de grâce dans les bornes. Sert aussi à
 * revalider la plage si le début du tournoi change (pas de route de mise à jour aujourd'hui).
 */
export function validateCheckInSettings(
  settings: { opensAt: Date; closesAt: Date; graceMinutes: number },
  startsAt: Date,
): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  if (!before(settings.opensAt, settings.closesAt)) {
    issues.push({
      field: "closesAt",
      message: "La fermeture du check-in doit venir après son ouverture.",
    });
  }
  if (before(startsAt, settings.closesAt)) {
    issues.push({
      field: "closesAt",
      message: `Le check-in ferme au plus tard au début du tournoi (${startsAt.toISOString()}).`,
    });
  }
  const { minGraceMinutes: min, maxGraceMinutes: max } = CHECK_IN_LIMITS;
  if (
    !Number.isInteger(settings.graceMinutes) ||
    settings.graceMinutes < min ||
    settings.graceMinutes > max
  ) {
    issues.push({
      field: "graceMinutes",
      message: `Le délai de grâce est un nombre entier de minutes, de ${min} à ${max}.`,
    });
  }
  return issues;
}

/** Revalidation d'une plage existante après un changement de début (à brancher sur #29). */
export function assertCheckInFitsStart(
  checkIn: CheckInSettings | null | undefined,
  startsAt: Date,
): SettingsIssue[] {
  return checkIn ? validateCheckInSettings(checkIn, startsAt) : [];
}
