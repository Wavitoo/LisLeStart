import type { MatchStatus, PredictionClosedReason } from "@lislestart/shared";
import { getPredictionLock, type PredictionLockReason } from "./prediction-lock.js";

export type { PredictionClosedReason };

/** État d'un match utile au verrouillage des pronostics (contrat historique de #52). */
export interface LockableMatch {
  status: MatchStatus;
  /** Début du match (horloge du serveur) ; null s'il n'est pas encore connu. */
  locksAt: Date | null;
}

/** Deux participants connus : `isPredictionLocked` ne juge que le statut et l'heure. */
const KNOWN_SLOTS = [
  { participantId: "a", isBye: false },
  { participantId: "b", isBye: false },
] as const;

/**
 * Verrouillé par le statut ou par l'heure (`locksAt <= now`). Adaptateur de `getPredictionLock`,
 * la règle unique : conservé pour la répartition du public et les pronostics des amis.
 */
export function isPredictionLocked(match: LockableMatch, now: Date): boolean {
  return !getPredictionLock({
    scope: "match",
    now,
    match: {
      status: match.status,
      startedAt: match.locksAt,
      scheduledAt: null,
      slots: KNOWN_SLOTS,
    },
  }).open;
}

/** Un emplacement de match vu par la règle d'ouverture des pronostics. */
export interface AvailabilitySlot {
  participantId: string | null;
  isBye: boolean;
}

/** Match à pronostiquer : son état, sa date de verrouillage et ses deux emplacements. */
export interface PredictableMatch extends LockableMatch {
  slots: readonly AvailabilitySlot[];
}

/**
 * Raisons de fermeture (type de `@lislestart/shared`) :
 * - `participants_unknown` : un emplacement est encore vide (adversaire à déterminer) ;
 * - `bye` : exempt, il n'y a pas de match à jouer ;
 * - `status` : le match est lancé, en litige, terminé ou forfait ;
 * - `started` : l'heure de verrouillage est atteinte (horloge du serveur).
 */
export type PredictionAvailability =
  { open: true } | { open: false; reason: PredictionClosedReason };

/** Raison résumée (contrat de #52) d'une raison détaillée ; null si ouvert. */
export function toClosedReason(reason: PredictionLockReason): PredictionClosedReason | null {
  switch (reason) {
    case "OUVERT":
      return null;
    case "EXEMPT":
      return "bye";
    case "PARTICIPANTS_INCONNUS":
      return "participants_unknown";
    case "DEBUT_REEL":
    case "HEURE_PREVUE_ATTEINTE":
    case "PHASE_COMMENCEE":
      return "started";
    case "MATCH_EN_DIRECT":
    case "MATCH_EN_LITIGE":
    case "MATCH_TERMINE":
    case "MATCH_ANNULE_OU_FORFAIT":
      return "status";
  }
}

/**
 * Ouverture d'un match d'après `locksAt` seul : adaptateur de `getPredictionLock` (même ordre des
 * raisons). L'API appelle directement `getPredictionLock`, qui tient aussi compte de l'heure prévue.
 */
export function predictionAvailability(match: PredictableMatch, now: Date): PredictionAvailability {
  const lock = getPredictionLock({
    scope: "match",
    now,
    match: {
      status: match.status,
      startedAt: match.locksAt,
      scheduledAt: null,
      slots: match.slots,
    },
  });
  const reason = toClosedReason(lock.reason);
  return reason === null ? { open: true } : { open: false, reason };
}

/**
 * Pourcentages entiers dont la somme fait exactement 100 (méthode du plus fort reste) ;
 * que des zéros quand personne n'a pronostiqué. À égalité de reste, le premier l'emporte.
 */
export function sharePercents(counts: readonly number[]): number[] {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => 0);
  const exact = counts.map((n) => (n * 100) / total);
  const percents = exact.map(Math.floor);
  let missing = 100 - percents.reduce((sum, n) => sum + n, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (missing === 0) break;
    percents[index]! += 1;
    missing -= 1;
  }
  return percents;
}
