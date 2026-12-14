/**
 * Décisions de la synchronisation (#57), sans I/O ni horloge : fenêtre, intervalle adaptatif,
 * coût d'une passe et capacité, disjoncteur, classement des erreurs. Testées une par une
 * (test/sync/sync.planner.test.ts) ; le service ne fait qu'appliquer ces décisions.
 */
import type { UpstreamCode } from "../connectors/connector.errors";
import { pageSizeFor } from "../connectors/startgg/startgg.client";
import type { SyncConfig } from "./sync.config";

// ---------------------------------------------------------------------------------------------
// Fenêtre de synchronisation
// ---------------------------------------------------------------------------------------------

export interface SyncWindow {
  /** Début prévu − marge. */
  opensAt: Date;
  /** Fin prévue + marge : au-delà, on continue seulement si des matchs ne sont pas finis. */
  closesAt: Date;
  /** Arrêt dans tous les cas (fin prévue + dépassement maximal). */
  hardStopAt: Date;
}

export function syncWindow(t: { startsAt: Date; endsAt: Date }, config: SyncConfig): SyncWindow {
  const end = Math.max(t.endsAt.getTime(), t.startsAt.getTime());
  return {
    opensAt: new Date(t.startsAt.getTime() - config.window.beforeMs),
    closesAt: new Date(end + config.window.afterMs),
    hardStopAt: new Date(end + config.window.maxOverrunMs),
  };
}

export type WindowPosition = "before" | "open" | "overrun" | "closed";

/**
 * Position dans la fenêtre. `overrun` : après la fermeture, mais des matchs ne sont pas finis
 * (on continue jusqu'à la fin de la finale, au plus jusqu'à l'arrêt). `forceWindow` (choix de
 * l'administrateur, dates de la source fausses) : ouverte jusqu'à l'arrêt automatique.
 */
export function windowPosition(
  now: Date,
  window: SyncWindow,
  unfinished: boolean,
  forceWindow: boolean,
): WindowPosition {
  const t = now.getTime();
  if (forceWindow) return t >= window.hardStopAt.getTime() && !unfinished ? "closed" : "open";
  if (t < window.opensAt.getTime()) return "before";
  if (t <= window.closesAt.getTime()) return "open";
  if (unfinished && t < window.hardStopAt.getTime()) return "overrun";
  return "closed";
}

// ---------------------------------------------------------------------------------------------
// Intervalle adaptatif
// ---------------------------------------------------------------------------------------------

/**
 * Intervalle avant la prochaine passe : court si des matchs sont en cours, sinon l'intervalle de
 * base (choisi par l'administrateur) ; doublé à chaque échec consécutif ; toujours dans
 * [min, max]. La gigue (±10 % au plus, aléa injecté) évite que plusieurs tournois repartent
 * ensemble.
 */
export function nextIntervalMs(
  input: { hasLive: boolean; baseIntervalMs: number; consecutiveFailures: number },
  config: SyncConfig,
  random: () => number = () => 0.5,
): number {
  const { minMs, maxMs, liveMs } = config.interval;
  const base = input.hasLive ? Math.min(liveMs, input.baseIntervalMs) : input.baseIntervalMs;
  const failures = Math.min(input.consecutiveFailures, 16);
  const raw = Math.min(maxMs, base * 2 ** failures);
  const jitter = failures > 0 ? raw * 0.1 * (2 * random() - 1) : 0;
  return Math.round(Math.min(maxMs, Math.max(minMs, raw + jitter)));
}

// ---------------------------------------------------------------------------------------------
// Budget de requêtes
// ---------------------------------------------------------------------------------------------

export interface TournamentSize {
  participants: number;
  matches: number;
  phases: number;
}

export interface PassCost {
  /** Passe légère : sets modifiés depuis la dernière passe (une page, souvent). */
  light: number;
  /** Passe complète : tournoi, phases, groupes, inscrits, sets, classement. */
  full: number;
  /** Moyenne par minute en direct : une passe légère par intervalle « en direct » et une complète par période. */
  perMinute: number;
}

/**
 * Requêtes d'une passe, d'après les tailles de page de #56 (sets 9, inscrits 88, classement
 * 400, groupes 800 par page) :
 * - légère = 1 page de sets modifiés (au moins), estimée à 2 avec une page de plus en direct ;
 * - complète = 1 (tournoi) + 1 (phases) + 1 par phase (groupes) + ⌈inscrits / 88⌉
 *   + ⌈sets / 9⌉ + ⌈inscrits / 400⌉ (classement).
 */
export function passCost(size: TournamentSize, config: SyncConfig): PassCost {
  const pages = (n: number, list: Parameters<typeof pageSizeFor>[0]) =>
    Math.max(1, Math.ceil(n / pageSizeFor(list)));
  const full =
    2 +
    Math.max(1, size.phases) +
    pages(size.participants, "entrants") +
    pages(size.matches, "sets") +
    pages(size.participants, "standings");
  const light = config.incremental ? 2 : full;
  const perMinute =
    (light * 60_000) / config.interval.liveMs + (full * 60_000) / config.fullPassEveryMs;
  return { light, full, perMinute: Math.round(perMinute * 10) / 10 };
}

export type CapacityRefusal = "too_many_tournaments" | "budget_exceeded" | "tournament_too_large";

/**
 * Capacité : au plus `maxTournaments` tournois, et la somme des coûts par minute sous
 * `capacityRatio × syncPerMinute` (marge pour les nouvelles tentatives). Un tournoi dont une
 * seule passe complète dépasse la part de la synchronisation est refusé seul.
 */
export function capacityCheck(
  candidate: PassCost,
  others: readonly PassCost[],
  config: SyncConfig,
): CapacityRefusal | null {
  const { syncPerMinute, capacityRatio, maxTournaments } = config.budget;
  const plannable = syncPerMinute * capacityRatio;
  if (candidate.full > syncPerMinute || candidate.perMinute > plannable) {
    return "tournament_too_large";
  }
  if (others.length + 1 > maxTournaments) return "too_many_tournaments";
  const total = others.reduce((sum, c) => sum + c.perMinute, candidate.perMinute);
  return total > plannable ? "budget_exceeded" : null;
}

// ---------------------------------------------------------------------------------------------
// Erreurs et disjoncteur
// ---------------------------------------------------------------------------------------------

/** Codes d'erreur de la synchronisation : liste fermée, enregistrée et renvoyée telle quelle. */
export const SYNC_ERROR_MESSAGES = {
  rate_limited: "start.gg limite le nombre de requêtes : nouvel essai plus tard.",
  server: "start.gg rencontre une erreur : nouvel essai plus tard.",
  timeout: "start.gg ne répond pas (délai dépassé) : nouvel essai plus tard.",
  network: "Connexion à start.gg impossible : nouvel essai plus tard.",
  token_rejected:
    "start.gg a refusé le jeton du serveur : synchronisation arrêtée. Vérifie STARTGG_API_TOKEN, puis réactive-la.",
  schema_changed:
    "Réponse de start.gg inattendue (le format de la source a peut-être changé) : synchronisation en pause.",
  source_not_found:
    "Événement introuvable sur start.gg (supprimé ou devenu privé) : synchronisation en pause.",
  too_large: "Événement devenu trop grand pour être synchronisé : synchronisation en pause.",
  not_configured: "Connecteur start.gg non configuré sur ce serveur (jeton absent).",
  scheduler_unavailable:
    "Planificateur indisponible (Redis injoignable) : synchronisation suspendue.",
  internal: "Erreur interne pendant la synchronisation : nouvel essai plus tard.",
} as const;

export type SyncErrorCode = keyof typeof SYNC_ERROR_MESSAGES;

export type ErrorReaction =
  /** Nouvel essai plus tard : intervalle allongé, disjoncteur au bout de N échecs. */
  | "retry"
  /** Arrêt immédiat, statut « jeton refusé », audit, aucune nouvelle tentative. */
  | "stop_token"
  /** Pause sans sonde automatique (format de la source changé) : alerte, reprise manuelle. */
  | "pause_alert"
  /** Pause avec sonde après le délai du disjoncteur (source introuvable). */
  | "pause_probe";

/** Code de la source → code de la synchronisation et réaction. */
export function classifyError(code: UpstreamCode | "not_found" | "internal"): {
  code: SyncErrorCode;
  reaction: ErrorReaction;
} {
  switch (code) {
    case "rate_limited":
    case "server":
    case "timeout":
    case "network":
      return { code, reaction: "retry" };
    case "unauthorized":
      return { code: "token_rejected", reaction: "stop_token" };
    case "graphql":
    case "malformed":
    case "complexity":
      // Complexité : déjà gérée par le client (page divisée par deux) ; si elle remonte, la
      // requête ne passe même pas en petites pages : la source a changé
      return { code: "schema_changed", reaction: "pause_alert" };
    case "not_found":
      return { code: "source_not_found", reaction: "pause_probe" };
    case "too_large":
      return { code: "too_large", reaction: "pause_alert" };
    case "upstream":
    case "internal":
      return { code: "internal", reaction: "retry" };
  }
}

export type CircuitState = "closed" | "open" | "half_open";

/** État du disjoncteur : ouvert pendant le délai, puis semi-ouvert (une sonde autorisée). */
export function circuitState(
  circuitOpenedAt: Date | null,
  now: Date,
  config: SyncConfig,
): CircuitState {
  if (circuitOpenedAt === null) return "closed";
  return now.getTime() - circuitOpenedAt.getTime() >= config.circuit.cooldownMs
    ? "half_open"
    : "open";
}

/** Le disjoncteur s'ouvre au N-ième échec consécutif. */
export const shouldOpenCircuit = (consecutiveFailures: number, config: SyncConfig): boolean =>
  consecutiveFailures >= config.circuit.failures;
