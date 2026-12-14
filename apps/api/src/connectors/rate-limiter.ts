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

export class SlidingWindowLimiter {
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
