import type { MatchStatus, PredictionLockReason } from "@lislestart/shared";

export type { PredictionLockReason };

/** Un emplacement de match vu par le verrouillage des pronostics. */
export interface PredictionLockSlot {
  participantId: string | null;
  isBye: boolean;
}

/** Ce que le verrouillage lit d'un match : statut, dates et emplacements. */
export interface PredictionLockMatch {
  status: MatchStatus;
  /** Début réel (horloge du serveur) ; null tant que le match n'est pas lancé. */
  startedAt: Date | null;
  /** Début prévu ; null si le match n'est pas planifié. */
  scheduledAt: Date | null;
  /**
   * Verrou figé (#46) : posé quand un match est reprogrammé alors que son verrou est déjà
   * passé, pour qu'un horaire reculé ne rouvre jamais les pronostics. Facultatif : absent ou
   * null, la règle est celle de #54 (le plus tôt de `startedAt` et `scheduledAt`).
   */
  lockedAt?: Date | null;
  slots: readonly PredictionLockSlot[];
}

/**
 * Entrée de `getPredictionLock`. `now` est TOUJOURS l'heure du serveur : la fonction ne lit
 * aucune horloge elle-même et ne connaît aucun fuseau horaire (uniquement des instants).
 */
export type PredictionLockInput =
  | { scope: "match"; now: Date; match: PredictionLockMatch }
  | { scope: "stage"; now: Date; matches: readonly PredictionLockMatch[] };

export interface PredictionLockState {
  open: boolean;
  reason: PredictionLockReason;
  /** Instant du verrouillage (le plus tôt des dates connues) ; null si aucune date. */
  lockAt: Date | null;
}

export type PredictionLockErrorCode =
  "invalid_scope" | "invalid_now" | "invalid_date" | "invalid_status" | "invalid_slots";

/** Entrée invalide : un bogue de l'appelant, jamais une décision « fermé ». */
export class PredictionLockError extends Error {
  constructor(
    readonly code: PredictionLockErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PredictionLockError";
  }
}

const STATUS_REASON: Record<MatchStatus, PredictionLockReason | null> = {
  scheduled: null,
  called: null,
  live: "MATCH_EN_DIRECT",
  disputed: "MATCH_EN_LITIGE",
  done: "MATCH_TERMINE",
  forfeit: "MATCH_ANNULE_OU_FORFAIT",
};

const isValidDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

function checkDate(value: unknown, field: string): number | null {
  if (value === null) return null;
  if (!isValidDate(value)) {
    throw new PredictionLockError("invalid_date", `Date invalide pour ${field}.`);
  }
  return value.getTime();
}

function checkMatch(match: PredictionLockMatch, index: number | null): void {
  const where = index === null ? "du match" : `du match n° ${index}`;
  if (match === null || typeof match !== "object") {
    throw new PredictionLockError("invalid_slots", `Match manquant (${where}).`);
  }
  if (!Object.hasOwn(STATUS_REASON, match.status)) {
    throw new PredictionLockError(
      "invalid_status",
      `Statut inconnu ${where} : ${String(match.status)}.`,
    );
  }
  if (!Array.isArray(match.slots)) {
    throw new PredictionLockError("invalid_slots", `Emplacements manquants ${where}.`);
  }
}

/**
 * Le plus tôt de `startedAt`, `scheduledAt` et `lockedAt` (en millisecondes) ; null si aucun.
 * `lockedAt` absent compte comme null.
 */
function earliest(match: PredictionLockMatch, label: string): number | null {
  const started = checkDate(match.startedAt, `startedAt ${label}`);
  const scheduled = checkDate(match.scheduledAt, `scheduledAt ${label}`);
  const frozen = checkDate(match.lockedAt ?? null, `lockedAt ${label}`);
  const known = [started, scheduled, frozen].filter((ms): ms is number => ms !== null);
  return known.length === 0 ? null : Math.min(...known);
}

const isBye = (match: PredictionLockMatch) => match.slots.some((slot) => slot?.isBye === true);

function matchLock(match: PredictionLockMatch, now: number): PredictionLockState {
  checkMatch(match, null);
  const lockMs = earliest(match, "du match");
  const lockAt = lockMs === null ? null : new Date(lockMs);
  const closed = (reason: PredictionLockReason): PredictionLockState => ({
    open: false,
    reason,
    lockAt,
  });

  if (isBye(match)) return closed("EXEMPT");
  if (match.slots.length !== 2 || match.slots.some((slot) => slot?.participantId == null)) {
    return closed("PARTICIPANTS_INCONNUS");
  }
  const byStatus = STATUS_REASON[match.status];
  if (byStatus !== null) return closed(byStatus);
  if (lockMs !== null && now >= lockMs) {
    // À égalité, le début réel l'emporte : c'est le fait le plus fort
    return closed(match.startedAt?.getTime() === lockMs ? "DEBUT_REEL" : "HEURE_PREVUE_ATTEINTE");
  }
  return { open: true, reason: "OUVERT", lockAt };
}

function stageLock(matches: readonly PredictionLockMatch[], now: number): PredictionLockState {
  if (!Array.isArray(matches)) {
    throw new PredictionLockError("invalid_slots", "Liste des matchs de la phase manquante.");
  }
  const list: readonly PredictionLockMatch[] = matches;
  let lockMs: number | null = null;
  let started = false;
  for (const [index, match] of list.entries()) {
    checkMatch(match, index);
    const at = earliest(match, `du match n° ${index}`);
    // Un exempt ne se joue pas : ni sa date ni son statut (« terminé » d'office) ne comptent
    if (isBye(match)) continue;
    if (STATUS_REASON[match.status] !== null) started = true;
    if (at !== null && (lockMs === null || at < lockMs)) lockMs = at;
  }
  const lockAt = lockMs === null ? null : new Date(lockMs);
  if (started || (lockMs !== null && now >= lockMs)) {
    return { open: false, reason: "PHASE_COMMENCEE", lockAt };
  }
  return { open: true, reason: "OUVERT", lockAt };
}

/**
 * Règle UNIQUE de verrouillage des pronostics, sur l'heure du serveur `now`.
 *
 * Match : verrouillé au plus tôt de `startedAt`, `scheduledAt` et du verrou figé `lockedAt` (#46,
 * facultatif) (à l'instant exact, c'est
 * verrouillé : `now >= lockAt`). Raisons testées dans cet ordre : exempt, participant inconnu,
 * statut (en direct, en litige, terminé, forfait : verrouillé même sans date), date atteinte.
 *
 * Phase : commence au plus tôt de toutes les dates de ses matchs (exempts exclus) ; verrouillée
 * à cet instant, ou dès qu'un de ses matchs n'est plus planifié. Aucune date ni match commencé :
 * ouverte.
 *
 * Fonction pure : ne lit aucune horloge, ne modifie pas son entrée, renvoie une nouvelle `Date`.
 */
export function getPredictionLock(input: PredictionLockInput): PredictionLockState {
  if (input === null || typeof input !== "object") {
    throw new PredictionLockError("invalid_scope", "Entrée de verrouillage manquante.");
  }
  if (!isValidDate(input.now)) {
    throw new PredictionLockError("invalid_now", "Heure du serveur invalide (now).");
  }
  const now = input.now.getTime();
  switch (input.scope) {
    case "match":
      return matchLock(input.match, now);
    case "stage":
      return stageLock(input.matches, now);
    default:
      throw new PredictionLockError(
        "invalid_scope",
        `Portée inconnue : ${String((input as { scope: unknown }).scope)} (attendu : match ou stage).`,
      );
  }
}

/**
 * Verrou figé à enregistrer AVANT de changer l'horaire d'un match (#46). Si le verrou actuel
 * est déjà atteint à `now` (heure du serveur), il est figé : un horaire reculé ou retiré ne
 * rouvre jamais les pronostics du match, ni ceux de l'arbre de sa phase. Sinon, le verrou figé
 * existant est gardé tel quel (null s'il n'y en a pas) : l'horaire peut encore bouger dans les
 * deux sens.
 *
 * Monotone : la valeur renvoyée n'est jamais plus tardive que le verrou figé existant, et n'est
 * jamais effacée. Pure : ne lit aucune horloge.
 */
export function freezePredictionLock(input: {
  now: Date;
  match: Pick<PredictionLockMatch, "startedAt" | "scheduledAt" | "lockedAt">;
}): Date | null {
  if (input === null || typeof input !== "object" || !isValidDate(input.now)) {
    throw new PredictionLockError("invalid_now", "Heure du serveur invalide (now).");
  }
  const { match } = input;
  if (match === null || typeof match !== "object") {
    throw new PredictionLockError("invalid_slots", "Match manquant.");
  }
  const current = checkDate(match.lockedAt ?? null, "lockedAt du match");
  const started = checkDate(match.startedAt, "startedAt du match");
  const scheduled = checkDate(match.scheduledAt, "scheduledAt du match");
  const known = [started, scheduled, current].filter((ms): ms is number => ms !== null);
  const lockMs = known.length === 0 ? null : Math.min(...known);
  if (lockMs !== null && input.now.getTime() >= lockMs) return new Date(lockMs);
  return current === null ? null : new Date(current);
}
