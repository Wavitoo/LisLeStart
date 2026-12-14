/**
 * Configuration de la synchronisation start.gg (#57), lue une fois au démarrage et validée par
 * zod. Aucune valeur secrète : le jeton reste lu par `loadStartggConfig` (#56). Valeurs par
 * défaut et calculs : docs/connectors/sync.md (« Configuration »).
 */
import { z } from "zod";
import { STARTGG_RATE_LIMIT } from "../connectors/rate-limiter";

const int = (def: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(def);
const ratio = (def: number) => z.coerce.number().min(0).max(1).default(def);

const fields = z.object({
  SYNC_WINDOW_BEFORE_MINUTES: int(30, 0, 24 * 60),
  SYNC_WINDOW_AFTER_MINUTES: int(120, 0, 24 * 60),
  SYNC_MAX_OVERRUN_HOURS: int(24, 1, 72),
  SYNC_INTERVAL_LIVE_SECONDS: int(60, 10, 3600),
  SYNC_INTERVAL_IDLE_SECONDS: int(300, 10, 3600),
  SYNC_INTERVAL_MIN_SECONDS: int(30, 10, 3600),
  SYNC_INTERVAL_MAX_SECONDS: int(900, 10, 3600),
  SYNC_FULL_PASS_MINUTES: int(15, 1, 24 * 60),
  SYNC_INCREMENTAL: z.enum(["true", "false"]).default("true"),
  SYNC_CURSOR_OVERLAP_SECONDS: int(120, 0, 3600),
  SYNC_BUDGET_PER_MINUTE: int(40, 1, STARTGG_RATE_LIMIT.limit - 1),
  SYNC_CAPACITY_RATIO: ratio(0.66),
  SYNC_MAX_TOURNAMENTS: int(5, 1, 50),
  SYNC_MANUAL_RUN_MIN_SECONDS: int(60, 1, 3600),
  SYNC_STARTUP_STAGGER_SECONDS: int(10, 0, 600),
  SYNC_LOCK_TTL_SECONDS: int(300, 10, 3600),
  SYNC_BACKOFF_BASE_MS: int(2_000, 1, 60_000),
  SYNC_BACKOFF_FACTOR: z.coerce.number().min(1).max(10).default(2),
  SYNC_BACKOFF_MAX_MS: int(30_000, 1, 600_000),
  SYNC_BACKOFF_JITTER: ratio(0.5),
  SYNC_BACKOFF_MAX_ATTEMPTS: int(4, 1, 10),
  SYNC_RETRY_AFTER_MAX_MS: int(60_000, 1_000, 600_000),
  SYNC_CIRCUIT_FAILURES: int(5, 1, 100),
  SYNC_CIRCUIT_COOLDOWN_MINUTES: int(15, 1, 24 * 60),
  SYNC_CACHE_STRUCTURE_SECONDS: int(600, 1, 3600),
  SYNC_CACHE_SETTLED_SECONDS: int(1_800, 1, 3600),
  SYNC_CACHE_LIVE_SECONDS: int(20, 1, 3600),
  SYNC_CACHE_PREVIEW_SECONDS: int(60, 1, 3600),
  SYNC_CACHE_NOT_FOUND_SECONDS: int(15, 1, 3600),
  SYNC_CACHE_STALE_MAX_SECONDS: int(600, 0, 3600),
  SYNC_CACHE_MAX_ENTRIES: int(2_000, 1, 100_000),
  SYNC_CACHE_MAX_ENTRY_BYTES: int(1_048_576, 1_024, 16_777_216),
});

const schema = fields
  .refine(
    (c) =>
      c.SYNC_INTERVAL_MIN_SECONDS <= c.SYNC_INTERVAL_LIVE_SECONDS &&
      c.SYNC_INTERVAL_LIVE_SECONDS <= c.SYNC_INTERVAL_IDLE_SECONDS &&
      c.SYNC_INTERVAL_IDLE_SECONDS <= c.SYNC_INTERVAL_MAX_SECONDS,
    {
      message:
        "Intervalles incohérents : il faut MIN ≤ LIVE ≤ IDLE ≤ MAX (SYNC_INTERVAL_*_SECONDS).",
    },
  )
  .refine((c) => c.SYNC_BACKOFF_BASE_MS <= c.SYNC_BACKOFF_MAX_MS, {
    message: "SYNC_BACKOFF_BASE_MS doit être inférieur ou égal à SYNC_BACKOFF_MAX_MS.",
  });

export interface SyncConfig {
  window: { beforeMs: number; afterMs: number; maxOverrunMs: number };
  interval: { liveMs: number; idleMs: number; minMs: number; maxMs: number };
  fullPassEveryMs: number;
  incremental: boolean;
  cursorOverlapMs: number;
  budget: {
    /** Fenêtre de tout le produit (limiteur de #56) : 60 requêtes par 60 s. */
    totalPerMinute: number;
    /** Part de la synchronisation ; le reste est réservé à l'administrateur. */
    syncPerMinute: number;
    adminReservedPerMinute: number;
    /** Part de `syncPerMinute` planifiable (marge pour les nouvelles tentatives). */
    capacityRatio: number;
    maxTournaments: number;
  };
  manualRunMinMs: number;
  startupStaggerMs: number;
  lockTtlMs: number;
  backoff: {
    maxAttempts: number;
    baseDelayMs: number;
    factor: number;
    maxDelayMs: number;
    jitterRatio: number;
    maxRetryAfterMs: number;
  };
  circuit: { failures: number; cooldownMs: number };
  cache: {
    freshMs: {
      structure: number;
      settled: number;
      live: number;
      preview: number;
      not_found: number;
    };
    staleMaxMs: number;
    maxEntries: number;
    maxEntryBytes: number;
  };
}

/** @throws Error (message en français, nom de la variable) si une valeur est invalide. */
export function loadSyncConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const picked = Object.fromEntries(
    Object.keys(fields.shape).flatMap((k) =>
      env[k] !== undefined && env[k] !== "" ? [[k, env[k]]] : [],
    ),
  );
  const parsed = schema.safeParse(picked);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const name = issue.path.join(".");
    throw new Error(
      `Configuration de la synchronisation invalide${name ? ` (${name})` : ""} : ${issue.message}`,
    );
  }
  const c = parsed.data;
  const s = (seconds: number) => seconds * 1000;
  return {
    window: {
      beforeMs: s(c.SYNC_WINDOW_BEFORE_MINUTES * 60),
      afterMs: s(c.SYNC_WINDOW_AFTER_MINUTES * 60),
      maxOverrunMs: s(c.SYNC_MAX_OVERRUN_HOURS * 3600),
    },
    interval: {
      liveMs: s(c.SYNC_INTERVAL_LIVE_SECONDS),
      idleMs: s(c.SYNC_INTERVAL_IDLE_SECONDS),
      minMs: s(c.SYNC_INTERVAL_MIN_SECONDS),
      maxMs: s(c.SYNC_INTERVAL_MAX_SECONDS),
    },
    fullPassEveryMs: s(c.SYNC_FULL_PASS_MINUTES * 60),
    incremental: c.SYNC_INCREMENTAL === "true",
    cursorOverlapMs: s(c.SYNC_CURSOR_OVERLAP_SECONDS),
    budget: {
      totalPerMinute: STARTGG_RATE_LIMIT.limit,
      syncPerMinute: c.SYNC_BUDGET_PER_MINUTE,
      adminReservedPerMinute: STARTGG_RATE_LIMIT.limit - c.SYNC_BUDGET_PER_MINUTE,
      capacityRatio: c.SYNC_CAPACITY_RATIO,
      maxTournaments: c.SYNC_MAX_TOURNAMENTS,
    },
    manualRunMinMs: s(c.SYNC_MANUAL_RUN_MIN_SECONDS),
    startupStaggerMs: s(c.SYNC_STARTUP_STAGGER_SECONDS),
    lockTtlMs: s(c.SYNC_LOCK_TTL_SECONDS),
    backoff: {
      maxAttempts: c.SYNC_BACKOFF_MAX_ATTEMPTS,
      baseDelayMs: c.SYNC_BACKOFF_BASE_MS,
      factor: c.SYNC_BACKOFF_FACTOR,
      maxDelayMs: c.SYNC_BACKOFF_MAX_MS,
      jitterRatio: c.SYNC_BACKOFF_JITTER,
      maxRetryAfterMs: c.SYNC_RETRY_AFTER_MAX_MS,
    },
    circuit: {
      failures: c.SYNC_CIRCUIT_FAILURES,
      cooldownMs: s(c.SYNC_CIRCUIT_COOLDOWN_MINUTES * 60),
    },
    cache: {
      freshMs: {
        structure: s(c.SYNC_CACHE_STRUCTURE_SECONDS),
        settled: s(c.SYNC_CACHE_SETTLED_SECONDS),
        live: s(c.SYNC_CACHE_LIVE_SECONDS),
        preview: s(c.SYNC_CACHE_PREVIEW_SECONDS),
        not_found: s(c.SYNC_CACHE_NOT_FOUND_SECONDS),
      },
      staleMaxMs: s(c.SYNC_CACHE_STALE_MAX_SECONDS),
      maxEntries: c.SYNC_CACHE_MAX_ENTRIES,
      maxEntryBytes: c.SYNC_CACHE_MAX_ENTRY_BYTES,
    },
  };
}

export const SYNC_CONFIG = Symbol("SYNC_CONFIG");
