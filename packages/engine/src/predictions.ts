import type { MatchStatus, PredictionClosedReason } from "@lislestart/shared";

export type { PredictionClosedReason };

/** État d'un match utile au verrouillage des pronostics. */
export interface LockableMatch {
  status: MatchStatus;
  /** Début prévu du match (horloge du serveur) ; null si pas encore planifié. */
  locksAt: Date | null;
}

/**
 * Un pronostic se verrouille au début du match : dès que le match est lancé, ou dès que l'heure
 * de verrouillage est passée. Même règle que l'application mobile.
 */
export function isPredictionLocked(match: LockableMatch, now: Date): boolean {
  if (match.status !== "scheduled" && match.status !== "called") return true;
  return match.locksAt !== null && match.locksAt.getTime() <= now.getTime();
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

/**
 * Règle unique d'ouverture d'un pronostic match par match : deux participants connus, pas
 * d'exempt, statut `scheduled` ou `called`, et `locksAt` vide ou strictement après `now`. À
 * l'instant exact de `locksAt`, c'est verrouillé. `now` est TOUJOURS l'heure du serveur.
 * Les raisons sont testées dans cet ordre : la première qui s'applique est renvoyée.
 */
export function predictionAvailability(match: PredictableMatch, now: Date): PredictionAvailability {
  if (match.slots.some((slot) => slot.isBye)) return { open: false, reason: "bye" };
  if (match.slots.length !== 2 || match.slots.some((slot) => slot.participantId === null)) {
    return { open: false, reason: "participants_unknown" };
  }
  if (match.status !== "scheduled" && match.status !== "called") {
    return { open: false, reason: "status" };
  }
  if (isPredictionLocked(match, now)) return { open: false, reason: "started" };
  return { open: true };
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
