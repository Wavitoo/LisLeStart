/**
 * Redis pour la synchronisation (#57) : connexion paresseuse (aucune connexion tant qu'on n'en a
 * pas besoin), verrou par tournoi et cache des réponses de la source. L'URL de Redis peut
 * contenir un mot de passe : elle n'est JAMAIS journalisée.
 */
import { Logger } from "@nestjs/common";
import { Redis, type RedisOptions } from "ioredis";
import type { CachedResponse } from "../connectors/request-context";
import { SourceCache, SyncLock } from "./sync.ports";

const PREFIX = "seedline:startgg:";

/**
 * Redis désactivé : URL vide, ou domaine réservé `.invalid` (RFC 2606, jamais résolu ; c'est
 * l'URL des tests). La synchronisation utilise alors ses versions en mémoire (un seul processus).
 */
export function redisDisabled(url: string): boolean {
  if (url.trim() === "") return true;
  try {
    return new URL(url).hostname.endsWith(".invalid");
  } catch {
    return true;
  }
}

export class RedisConnections {
  private readonly logger = new Logger("Redis");
  private client: Redis | null = null;
  private ready = false;
  private warned = false;
  readonly enabled: boolean;
  /** Appelé à chaque (re)connexion : reprise des synchronisations. */
  onReady: (() => void) | null = null;
  /** Autres abonnés à la (re)connexion (check-in, #32) ; `onReady` reste celui de la synchro. */
  readonly readyListeners: Array<() => void> = [];

  constructor(private readonly url: string) {
    this.enabled = !redisDisabled(url);
  }

  /** Client des commandes (échec immédiat si Redis est injoignable). */
  get(): Redis | null {
    if (!this.enabled) return null;
    if (!this.client) {
      this.client = new Redis(this.url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        retryStrategy: (times) => Math.min(times * 1_000, 30_000),
      });
      this.client.on("ready", () => {
        this.ready = true;
        this.warned = false;
        this.onReady?.();
        for (const listener of this.readyListeners) listener();
      });
      this.client.on("end", () => (this.ready = false));
      this.client.on("error", () => {
        this.ready = false;
        if (!this.warned) {
          this.warned = true;
          this.logger.warn("Redis injoignable : synchronisation suspendue, l'API continue.");
        }
      });
      this.client.connect().catch(() => undefined);
    }
    return this.client;
  }

  isReady(): boolean {
    return this.enabled && this.ready;
  }

  /** Options de connexion de BullMQ (nouvel essai illimité, exigé par le worker). */
  bullOptions(): RedisOptions & { url: string } {
    return { url: this.url, maxRetriesPerRequest: null, enableOfflineQueue: true };
  }

  async close(): Promise<void> {
    await this.client?.quit().catch(() => undefined);
    this.client = null;
    this.ready = false;
  }
}

/** Verrou : `SET clé jeton NX PX bail` ; libéré seulement par son détenteur (script Lua). */
export class RedisSyncLock extends SyncLock {
  constructor(private readonly redis: RedisConnections) {
    super();
  }

  async acquire(key: string, ttlMs: number): Promise<string | null> {
    const client = this.redis.get();
    if (!client) return null;
    const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const ok = await client.set(`${PREFIX}lock:${key}`, token, "PX", ttlMs, "NX");
    return ok === "OK" ? token : null;
  }

  async release(key: string, token: string): Promise<void> {
    await this.redis
      .get()
      ?.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
        1,
        `${PREFIX}lock:${key}`,
        token,
      )
      .catch(() => undefined);
  }
}

/**
 * Cache Redis : valeur JSON avec expiration (`PX`, toujours) ; index des clés (ensemble trié par
 * date d'expiration) pour borner le nombre d'entrées ; ensemble par étiquette pour l'invalidation.
 * En cas d'erreur Redis : comme un cache vide (aucune donnée servie, aucune erreur propagée).
 */
export class RedisSourceCache extends SourceCache {
  constructor(
    private readonly redis: RedisConnections,
    private readonly limits: { maxEntries: number; maxEntryBytes: number },
  ) {
    super();
  }

  async get(key: string): Promise<CachedResponse | null> {
    const raw = await this.redis.get()?.get(`${PREFIX}cache:${key}`);
    return raw ? (JSON.parse(raw) as CachedResponse) : null;
  }

  async set(
    key: string,
    value: CachedResponse,
    ttlMs: number,
    tags: readonly string[],
  ): Promise<void> {
    const client = this.redis.get();
    if (!client || !(ttlMs > 0) || !Number.isFinite(ttlMs)) return;
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized) > this.limits.maxEntryBytes) return;
    const index = `${PREFIX}cache-index`;
    const now = Date.now();
    await client.zremrangebyscore(index, "-inf", now);
    if ((await client.zcard(index)) >= this.limits.maxEntries) return;
    const ttl = Math.round(ttlMs);
    // Index et étiquettes : expiration posée à la création (NX), puis seulement allongée (GT)
    const multi = client
      .multi()
      .set(`${PREFIX}cache:${key}`, serialized, "PX", ttl)
      .zadd(index, now + ttl, key)
      .pexpire(index, ttl, "NX")
      .pexpire(index, ttl, "GT");
    for (const tag of tags) {
      const tagKey = `${PREFIX}tag:${tag}`;
      multi.sadd(tagKey, key).pexpire(tagKey, ttl, "NX").pexpire(tagKey, ttl, "GT");
    }
    await multi.exec();
  }

  async invalidate(tag: string): Promise<number> {
    const client = this.redis.get();
    if (!client) return 0;
    const keys = await client.smembers(`${PREFIX}tag:${tag}`);
    if (keys.length > 0) {
      await client.del(...keys.map((k) => `${PREFIX}cache:${k}`));
      await client.zrem(`${PREFIX}cache-index`, ...keys);
    }
    await client.del(`${PREFIX}tag:${tag}`);
    return keys.length;
  }
}
