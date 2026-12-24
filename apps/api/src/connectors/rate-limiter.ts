/**
 * Limiteur de requêtes à fenêtre glissante, partagé par tous les appels d'un connecteur (un seul
 * jeton par produit : on ne contourne jamais la limite en multipliant les jetons).
 *
 * start.gg documente « 80 requêtes par 60 secondes en moyenne ». Nous nous limitons à 60 par
 * 60 s (75 %) : la fenêtre de start.gg n'est pas alignée sur la nôtre, le même jeton servira à la
 * synchronisation (#57) et aux essais manuels, et une nouvelle tentative compte comme une requête.
 *
 * Horloge et attente sont injectées : en test, le temps est virtuel (aucune vraie attente).
 */

/** Temps en millisecondes depuis l'époque Unix. */
export interface MsClock {
  now(): number;
}

/** Attente ; en test, fait avancer une horloge simulée au lieu d'attendre. */
export interface Sleeper {
  sleep(ms: number): Promise<void>;
}

export const systemSleeper: Sleeper = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface RateLimit {
  limit: number;
  windowMs: number;
}

/** Limite documentée par start.gg. */
export const STARTGG_DOCUMENTED_LIMIT: Readonly<RateLimit> = { limit: 80, windowMs: 60_000 };
/** Limite appliquée : 75 % de la limite documentée (voir l'en-tête du fichier). */
export const STARTGG_RATE_LIMIT: Readonly<RateLimit> = { limit: 60, windowMs: 60_000 };

/** Origine d'une requête : action d'un administrateur ou synchronisation (#57). */
export type RequestKind = "admin" | "sync";

/** Ce que le client start.gg consomme : une permission par requête (nouvel essai compris). */
export interface RequestLimiter {
  acquire(kind?: RequestKind): Promise<void>;
  /** Requêtes encore permises dans la fenêtre courante (affiché dans le back-office). */
  usage?(): Promise<QuotaUsage>;
}

/** Quota restant : `resetsAt` = instant (ms) où la plus ancienne requête sort de la fenêtre. */
export interface QuotaUsage {
  remaining: number;
  limit: number;
  resetsAt: number;
}

export class SlidingWindowLimiter implements RequestLimiter {
  /** Instants des requêtes accordées dans la fenêtre courante, du plus ancien au plus récent. */
  private readonly granted: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly rate: RateLimit,
    private readonly clock: MsClock,
    private readonly sleeper: Sleeper,
  ) {
    if (!Number.isInteger(rate.limit) || rate.limit < 1 || rate.windowMs <= 0) {
      throw new Error("Limite de requêtes invalide.");
    }
  }

  /** Attend qu'une requête soit permise, puis la compte. Les appels sont servis dans l'ordre. */
  acquire(): Promise<void> {
    const next = this.queue.then(() => this.take());
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Requêtes comptées dans la fenêtre qui se termine maintenant. */
  inWindow(): number {
    this.prune(this.clock.now());
    return this.granted.length;
  }

  private async take(): Promise<void> {
    for (;;) {
      const now = this.clock.now();
      this.prune(now);
      if (this.granted.length < this.rate.limit) {
        this.granted.push(now);
        return;
      }
      // Attendre que la plus ancienne requête sorte de la fenêtre
      const oldest = this.granted[0]!;
      await this.sleeper.sleep(Math.max(1, oldest + this.rate.windowMs - now));
    }
  }

  private prune(now: number): void {
    while (this.granted.length > 0 && this.granted[0]! <= now - this.rate.windowMs) {
      this.granted.shift();
    }
  }
}

export interface BackoffPolicy {
  /** Nombre maximal d'essais (le premier compris). */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Plafond appliqué à un `retry-after` envoyé par la source. */
  maxRetryAfterMs: number;
}

export const DEFAULT_BACKOFF: Readonly<BackoffPolicy> = {
  maxAttempts: 4,
  baseDelayMs: 2_000,
  maxDelayMs: 30_000,
  maxRetryAfterMs: 60_000,
};

/**
 * Délai avant l'essai `attempt + 1` (attempt ≥ 1) : exponentiel et borné, ou le `retry-after`
 * de la source s'il est plus long (lui aussi borné).
 */
export function backoffDelay(
  attempt: number,
  policy: BackoffPolicy,
  retryAfterSeconds: number | null = null,
): number {
  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  if (retryAfterSeconds === null || !Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 0) {
    return exponential;
  }
  return Math.max(exponential, Math.min(policy.maxRetryAfterMs, retryAfterSeconds * 1000));
}

// ---------------------------------------------------------------------------------------------
// Synchronisation (#57) : limiteur à deux parts et attente exponentielle avec gigue
// ---------------------------------------------------------------------------------------------

/**
 * Parts de la fenêtre : `total` pour tout le produit (60 par 60 s, voir plus haut), dont au plus
 * `sync` pour la synchronisation. Le reste (`total - sync`) est toujours disponible pour les
 * actions d'un administrateur, même quand la synchronisation a épuisé sa part.
 */
export interface BudgetShares {
  total: number;
  sync: number;
  windowMs: number;
}

/**
 * Fenêtre glissante partagée par deux files : `admin` n'attend que si la fenêtre entière est
 * pleine ; `sync` attend aussi quand sa part est épuisée. Deux files séparées : une
 * synchronisation qui attend sa part ne bloque jamais une action de l'administrateur.
 * Version en mémoire, pour un processus ; la version Redis (`src/sync/redis-budget-limiter.ts`)
 * partage la même fenêtre entre instances.
 */
export class BudgetLimiter implements RequestLimiter {
  private readonly granted: { at: number; kind: RequestKind }[] = [];
  private readonly queues: Record<RequestKind, Promise<void>> = {
    admin: Promise.resolve(),
    sync: Promise.resolve(),
  };

  constructor(
    private readonly shares: BudgetShares,
    private readonly clock: MsClock,
    private readonly sleeper: Sleeper,
  ) {
    if (
      !Number.isInteger(shares.total) ||
      !Number.isInteger(shares.sync) ||
      shares.sync < 0 ||
      shares.sync >= shares.total ||
      shares.windowMs <= 0
    ) {
      throw new Error("Parts de la limite de requêtes invalides.");
    }
  }

  acquire(kind: RequestKind = "admin"): Promise<void> {
    const next = this.queues[kind].then(() => this.take(kind));
    this.queues[kind] = next.catch(() => undefined);
    return next;
  }

  /** Requêtes comptées dans la fenêtre courante (toutes, ou d'une seule origine). */
  inWindow(kind?: RequestKind): number {
    this.prune(this.clock.now());
    return kind ? this.granted.filter((g) => g.kind === kind).length : this.granted.length;
  }

  usage(): Promise<QuotaUsage> {
    const now = this.clock.now();
    this.prune(now);
    return Promise.resolve({
      remaining: this.shares.total - this.granted.length,
      limit: this.shares.total,
      resetsAt: (this.granted[0]?.at ?? now) + this.shares.windowMs,
    });
  }

  private async take(kind: RequestKind): Promise<void> {
    for (;;) {
      const now = this.clock.now();
      this.prune(now);
      const syncCount = this.granted.filter((g) => g.kind === "sync").length;
      const fullTotal = this.granted.length >= this.shares.total;
      const fullSync = kind === "sync" && syncCount >= this.shares.sync;
      if (!fullTotal && !fullSync) {
        this.granted.push({ at: now, kind });
        return;
      }
      // Attendre la sortie de la plus ancienne requête qui bloque
      const blocking =
        fullSync && !fullTotal ? this.granted.find((g) => g.kind === "sync")! : this.granted[0]!;
      await this.sleeper.sleep(Math.max(1, blocking.at + this.shares.windowMs - now));
    }
  }

  private prune(now: number): void {
    while (this.granted.length > 0 && this.granted[0]!.at <= now - this.shares.windowMs) {
      this.granted.shift();
    }
  }
}

/** Attente exponentielle avec gigue : base × facteur^(essai − 1), plafonnée, puis gigue. */
export interface JitteredBackoffPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  factor: number;
  maxDelayMs: number;
  /** Part du délai tirée au hasard, de 0 (aucune gigue) à 1 (gigue totale). */
  jitterRatio: number;
  maxRetryAfterMs: number;
}

/**
 * Délai avant l'essai `attempt + 1` : `d = min(plafond, base × facteur^(attempt − 1))`, puis
 * `d × (1 − gigue) + d × gigue × aléa` (aléa dans [0, 1[, injecté : séquence exacte en test).
 * Un `retry-after` de la source plus long l'emporte (borné par `maxRetryAfterMs`).
 */
export function jitteredBackoff(
  attempt: number,
  policy: JitteredBackoffPolicy,
  random: () => number,
  retryAfterSeconds: number | null = null,
): number {
  const raw = Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.factor ** (attempt - 1));
  const r = Math.min(Math.max(random(), 0), 1);
  const delay = Math.round(raw * (1 - policy.jitterRatio) + raw * policy.jitterRatio * r);
  if (retryAfterSeconds === null || !Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 0) {
    return delay;
  }
  return Math.max(delay, Math.min(policy.maxRetryAfterMs, retryAfterSeconds * 1000));
}
