/**
 * Contexte d'une requête vers une source, indépendant de la source. Sans contexte (actions d'un
 * administrateur, #56), le client garde son comportement d'origine : aucune mise en cache, aucune
 * gigue. La synchronisation (#57) en passe un : part « sync » du limiteur, cache, compteurs.
 */
import type { JitteredBackoffPolicy, RequestKind } from "./rate-limiter";

/** Type de réponse, qui décide de sa durée de vie dans le cache. */
export type CacheClass = "structure" | "settled" | "live" | "preview" | "not_found";

/** Une réponse en cache : les données seules (jamais d'en-tête ni de jeton). */
export interface CachedResponse {
  /** Instant d'enregistrement (horloge du serveur, ms). */
  storedAt: number;
  cacheClass: CacheClass;
  data: Record<string, unknown>;
}

/** Ce que le client attend d'un cache (implémentations : `src/sync/cache`). */
export interface QueryCache {
  get(key: string): Promise<CachedResponse | null>;
  /** `ttlMs` : durée de vie totale (fraîche + périmée), toujours bornée. */
  set(key: string, value: CachedResponse, ttlMs: number, tags: readonly string[]): Promise<void>;
}

export interface CachePolicy {
  /** Durée pendant laquelle une réponse est servie sans requête. */
  freshMs: Record<CacheClass, number>;
  /** Âge maximal d'une copie périmée servie en cas d'erreur (stale-if-error). */
  staleMaxMs: number;
}

/** Compteurs d'une passe, exposés dans le statut de synchronisation. */
export interface RequestStats {
  /** Requêtes réellement envoyées (nouvelles tentatives comprises). */
  requests: number;
  cacheHits: number;
  /** Âge (ms) de la plus vieille copie périmée servie, null si aucune. */
  staleAgeMs: number | null;
}

export const emptyStats = (): RequestStats => ({ requests: 0, cacheHits: 0, staleAgeMs: null });

export interface RequestContext {
  kind: RequestKind;
  stats?: RequestStats;
  cache?: { store: QueryCache; policy: CachePolicy; tags: readonly string[] };
  /** Opérations à toujours redemander (lecture du cache seulement en cas d'erreur). */
  alwaysFresh?: ReadonlySet<string>;
  /** Attente exponentielle avec gigue ; l'aléa est injecté. */
  backoff?: { policy: JitteredBackoffPolicy; random: () => number };
  /** Délai dépassé et erreur réseau : nouvel essai avec attente (sinon erreur immédiate). */
  retryNetwork?: boolean;
}
