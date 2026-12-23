import type { CheckInStatus, RegistrationStatus, SyncStatus } from "@lislestart/shared";
import type {
  RegistrationStatus as DbRegistrationStatus,
  SyncStatus as DbSyncStatus,
} from "@prisma/client";

/**
 * Score d'un camp tel que l'affiche le back-office, depuis les manches : en BO1 le score de
 * l'unique manche, sinon le nombre de manches gagnées. Inverse de `toGames` côté web.
 */
export function scoresOf(
  games: readonly { scores: readonly number[] }[],
  bestOf: number,
): number[] {
  if (bestOf === 1) return [...(games[0]?.scores ?? [0, 0])];
  const won = [0, 0];
  for (const { scores } of games) {
    const [a = 0, b = 0] = scores;
    if (a !== b) won[a > b ? 0 : 1]! += 1;
  }
  return won;
}

const REGISTRATION: Partial<Record<DbRegistrationStatus, RegistrationStatus>> = {
  PENDING: "pending",
  ACCEPTED: "approved",
  NO_SHOW: "approved",
  WAITLISTED: "waitlisted",
  REJECTED: "refused",
};

/** Statut affiché ; null pour une inscription annulée par la personne (non listée). */
export const registrationStatus = (status: DbRegistrationStatus): RegistrationStatus | null =>
  REGISTRATION[status] ?? null;

export function registrationCheckIn(r: {
  status: DbRegistrationStatus;
  checkedInAt: Date | null;
  noShowAt: Date | null;
}): CheckInStatus {
  if (r.checkedInAt) return "checked_in";
  return r.noShowAt || r.status === "NO_SHOW" ? "absent" : "pending";
}

/** Réponses aux champs personnalisés (stockées par clé), dans l'ordre du formulaire. */
export function registrationAnswers(
  answers: unknown,
  fields: readonly { key: string; label: string }[],
): { label: string; value: string }[] {
  const byKey = (answers ?? {}) as Record<string, unknown>;
  return fields.flatMap(({ key, label }) => {
    const value = byKey[key];
    if (value === undefined || value === null || value === "") return [];
    return [{ label, value: Array.isArray(value) ? value.join(", ") : String(value) }];
  });
}

export function syncStatus(
  sync: {
    status: DbSyncStatus;
    consecutiveFailures: number;
  } | null,
): SyncStatus {
  if (!sync) return "ok";
  if (sync.status === "RUNNING") return "syncing";
  return sync.status === "TOKEN_REJECTED" || sync.consecutiveFailures > 0 ? "error" : "ok";
}
