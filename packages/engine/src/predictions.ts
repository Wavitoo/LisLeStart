import type { MatchStatus } from "@lislestart/shared";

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
