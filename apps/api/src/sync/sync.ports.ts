/**
 * Interfaces (ports) de l'infrastructure de la synchronisation (#57) et leurs versions en
 * mémoire. En production : BullMQ et Redis (`bullmq.scheduler.ts`, `redis.adapters.ts`). En
 * mémoire : un seul processus, temps virtuel en test, aucun minuteur (`tick` fait avancer).
 */
import type { MsClock } from "../connectors/rate-limiter";
import type { CachedResponse, QueryCache } from "../connectors/request-context";

// ---------------------------------------------------------------------------------------------
// Planificateur
// ---------------------------------------------------------------------------------------------

/** Traitement d'une passe ; les données de tâche ne contiennent QUE l'identifiant du tournoi. */
export type SyncHandler = (tournamentId: string) => Promise<unknown>;

export abstract class SyncScheduler {
  /** false : planificateur injoignable (Redis), la synchronisation est suspendue. */
  abstract available(): boolean;
  /** Démarre le traitement des tâches (une seule passe à la fois). */
  abstract start(handler: SyncHandler): Promise<void>;
  /** Tâche répétable, idempotente par tournoi : rappeler `schedule` change l'intervalle. */
  abstract schedule(tournamentId: string, everyMs: number, firstRunAt: Date): Promise<void>;
  abstract unschedule(tournamentId: string): Promise<void>;
  /** Passe immédiate (déclenchement manuel), en plus de la tâche répétable. */
  abstract trigger(tournamentId: string): Promise<void>;
  abstract stop(): Promise<void>;
  /**
   * Appelle `listener` dès que le planificateur est joignable, puis à chaque reconnexion : la
   * connexion Redis est asynchrone, un `available()` lu au démarrage peut encore valoir false.
   */
  whenAvailable(listener: () => void): void {
    listener();
  }
}

interface MemoryJob {
  everyMs: number;
  nextAt: number;
}

/**
 * Planificateur en mémoire : aucune minuterie ; `tick()` exécute les tâches dues à l'heure de
 * l'horloge injectée, une par une (concurrence 1, comme le worker BullMQ).
 */
export class MemorySyncScheduler extends SyncScheduler {
  readonly jobs = new Map<string, MemoryJob>();
  readonly triggered: string[] = [];
  /** Exécutions dans l'ordre (tests : démarrage étalé, absence de doublon). */
  readonly runs: { tournamentId: string; at: number }[] = [];
  up = true;
  private handler: SyncHandler | null = null;

  constructor(private readonly clock: MsClock) {
    super();
  }

  available(): boolean {
    return this.up;
  }

  async start(handler: SyncHandler): Promise<void> {
    this.handler = handler;
  }

  async schedule(tournamentId: string, everyMs: number, firstRunAt: Date): Promise<void> {
    this.assertUp();
    this.jobs.set(tournamentId, { everyMs, nextAt: firstRunAt.getTime() });
  }

  async unschedule(tournamentId: string): Promise<void> {
    this.jobs.delete(tournamentId);
  }

  async trigger(tournamentId: string): Promise<void> {
    this.assertUp();
    if (!this.triggered.includes(tournamentId)) this.triggered.push(tournamentId);
  }

  async stop(): Promise<void> {
    this.handler = null;
  }

  /** Exécute les déclenchements manuels puis les tâches dues, dans l'ordre de leur échéance. */
  async tick(): Promise<number> {
    if (!this.handler || !this.up) return 0;
    let count = 0;
    for (const id of this.triggered.splice(0)) {
      this.runs.push({ tournamentId: id, at: this.clock.now() });
      await this.handler(id);
      count += 1;
    }
    const due = [...this.jobs.entries()]
      .filter(([, job]) => job.nextAt <= this.clock.now())
      .sort((a, b) => a[1].nextAt - b[1].nextAt);
    for (const [id, job] of due) {
      job.nextAt = this.clock.now() + job.everyMs;
      this.runs.push({ tournamentId: id, at: this.clock.now() });
      await this.handler(id);
      count += 1;
    }
    return count;
  }

  private assertUp(): void {
    if (!this.up) throw new SchedulerUnavailableError();
  }
}

/** Planificateur (Redis) injoignable : la synchronisation est suspendue, l'API fonctionne. */
export class SchedulerUnavailableError extends Error {
  constructor() {
    super("Planificateur indisponible (Redis injoignable).");
  }
}

// ---------------------------------------------------------------------------------------------
// Verrou par tournoi
// ---------------------------------------------------------------------------------------------

export abstract class SyncLock {
  /** Jeton du verrou si obtenu, null si une passe est déjà en cours. Bail borné (`ttlMs`). */
  abstract acquire(key: string, ttlMs: number): Promise<string | null>;
  /** Libère le verrou s'il appartient encore à ce jeton. */
  abstract release(key: string, token: string): Promise<void>;
}

export class MemorySyncLock extends SyncLock {
  private readonly held = new Map<string, { token: string; until: number }>();
  private next = 0;

  constructor(private readonly clock: MsClock) {
    super();
  }

  async acquire(key: string, ttlMs: number): Promise<string | null> {
    const current = this.held.get(key);
    if (current && current.until > this.clock.now()) return null;
    const token = `verrou-${++this.next}`;
    this.held.set(key, { token, until: this.clock.now() + ttlMs });
    return token;
  }

  async release(key: string, token: string): Promise<void> {
    if (this.held.get(key)?.token === token) this.held.delete(key);
  }
}

// ---------------------------------------------------------------------------------------------
// Cache des réponses de la source
// ---------------------------------------------------------------------------------------------

/** Cache de la source : celui du client (`QueryCache`), plus l'invalidation par étiquette. */
export abstract class SourceCache implements QueryCache {
  abstract get(key: string): Promise<CachedResponse | null>;
  abstract set(
    key: string,
    value: CachedResponse,
    ttlMs: number,
    tags: readonly string[],
  ): Promise<void>;
  /** Supprime toutes les entrées portant cette étiquette (fin de synchro, purge, anonymisation). */
  abstract invalidate(tag: string): Promise<number>;
}

/** Étiquettes d'un événement importé : son identifiant et son tournoi à la source. */
export function cacheTags(externalId: string | null, sourceSlug: string | null): string[] {
  const tags: string[] = [];
  if (externalId) tags.push(`event:${externalId}`);
  const tournament = sourceSlug?.match(/^tournament\/[^/]+/)?.[0];
  if (tournament) tags.push(tournament);
  return tags;
}

interface MemoryEntry {
  value: string;
  expiresAt: number;
  tags: readonly string[];
}

/**
 * Cache en mémoire, borné en nombre d'entrées (le plus ancien sort d'abord) et en taille par
 * entrée ; chaque entrée a une date d'expiration, vérifiée à chaque lecture.
 */
export class MemorySourceCache extends SourceCache {
  readonly entries = new Map<string, MemoryEntry>();

  constructor(
    private readonly clock: MsClock,
    private readonly limits: { maxEntries: number; maxEntryBytes: number },
  ) {
    super();
  }

  async get(key: string): Promise<CachedResponse | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.clock.now()) {
      this.entries.delete(key);
      return null;
    }
    // LRU : l'entrée lue devient la plus récente
    this.entries.delete(key);
    this.entries.set(key, entry);
    return JSON.parse(entry.value) as CachedResponse;
  }

  async set(
    key: string,
    value: CachedResponse,
    ttlMs: number,
    tags: readonly string[],
  ): Promise<void> {
    if (!(ttlMs > 0) || !Number.isFinite(ttlMs)) return; // jamais d'entrée sans expiration
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized) > this.limits.maxEntryBytes) return;
    this.entries.delete(key);
    this.entries.set(key, { value: serialized, expiresAt: this.clock.now() + ttlMs, tags });
    while (this.entries.size > this.limits.maxEntries) {
      this.entries.delete(this.entries.keys().next().value!);
    }
  }

  async invalidate(tag: string): Promise<number> {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.tags.includes(tag)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
