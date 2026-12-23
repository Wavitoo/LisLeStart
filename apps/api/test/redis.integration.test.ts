/**
 * Adaptateurs Redis sur un vrai Redis : verrou, cache de la source, limiteur partagé, adaptateur
 * Socket.IO. Sauté sans TEST_REDIS_URL (voir docker compose up -d redis).
 */
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BullMqSyncScheduler } from "../src/sync/bullmq.scheduler";
import { SchedulerUnavailableError } from "../src/sync/sync.ports";
import { RedisBudgetLimiter } from "../src/connectors/redis-budget-limiter";
import type { MsClock, Sleeper } from "../src/connectors/rate-limiter";
import { RedisIoAdapter } from "../src/realtime/realtime.adapter";
import {
  RedisConnections,
  redisDisabled,
  RedisSourceCache,
  RedisSyncLock,
} from "../src/sync/redis.adapters";

const url = process.env.TEST_REDIS_URL;

describe("redisDisabled", () => {
  it("désactive Redis pour une URL vide, illisible ou en .invalid", () => {
    expect(redisDisabled("")).toBe(true);
    expect(redisDisabled("pas une url")).toBe(true);
    expect(redisDisabled("redis://test.invalid:6379")).toBe(true);
    expect(redisDisabled("redis://localhost:6379")).toBe(false);
  });

  it("sans Redis : aucun client, jamais prêt, verrou et cache neutres", async () => {
    const conn = new RedisConnections("");
    expect(conn.enabled).toBe(false);
    expect(conn.get()).toBeNull();
    expect(conn.isReady()).toBe(false);
    expect(await new RedisSyncLock(conn).acquire("t", 1000)).toBeNull();
    await new RedisSyncLock(conn).release("t", "jeton");
    const cache = new RedisSourceCache(conn, { maxEntries: 5, maxEntryBytes: 1000 });
    expect(await cache.get("k")).toBeNull();
    await cache.set("k", { body: 1 } as never, 1000, []);
    expect(await cache.invalidate("tag")).toBe(0);
    await conn.close();
  });
});

describe.skipIf(!url)("Redis réel", () => {
  let conn: RedisConnections;
  let raw: Redis;
  const run = `it${Date.now().toString(36)}`;

  beforeAll(async () => {
    conn = new RedisConnections(url!);
    raw = new Redis(url!);
    let ready = 0;
    conn.onReady = () => ready++;
    conn.readyListeners.push(() => ready++);
    conn.get();
    for (let i = 0; i < 50 && !conn.isReady(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(conn.isReady()).toBe(true);
    expect(ready).toBeGreaterThanOrEqual(2);
  });

  afterAll(async () => {
    const keys = await raw.keys("seedline:startgg:*");
    if (keys.length) await raw.del(...keys);
    await conn.close();
    raw.disconnect();
  });

  it("options BullMQ et client réutilisé", () => {
    expect(conn.get()).toBe(conn.get());
    expect(conn.bullOptions()).toMatchObject({ url, maxRetriesPerRequest: null });
  });

  it("verrou : un seul détenteur, libéré seulement par son jeton", async () => {
    const lock = new RedisSyncLock(conn);
    const token = await lock.acquire(`${run}-a`, 5000);
    expect(token).toBeTruthy();
    expect(await lock.acquire(`${run}-a`, 5000)).toBeNull();
    await lock.release(`${run}-a`, "mauvais-jeton");
    expect(await lock.acquire(`${run}-a`, 5000)).toBeNull();
    await lock.release(`${run}-a`, token!);
    expect(await lock.acquire(`${run}-a`, 5000)).toBeTruthy();
  });

  it("cache : écriture, lecture, taille, TTL, plafond d'entrées, invalidation par étiquette", async () => {
    const cache = new RedisSourceCache(conn, { maxEntries: 3, maxEntryBytes: 200 });
    const value = { status: 200, body: { ok: true } } as never;
    await cache.set(`${run}-1`, value, 5000, ["tournoi:1", "event:1"]);
    expect(await cache.get(`${run}-1`)).toEqual(value);
    expect(await cache.get(`${run}-absent`)).toBeNull();

    await cache.set(`${run}-gros`, { body: "x".repeat(500) } as never, 5000, []);
    expect(await cache.get(`${run}-gros`)).toBeNull();
    await cache.set(`${run}-ttl0`, value, 0, []);
    await cache.set(`${run}-ttlnan`, value, Number.NaN, []);
    expect(await cache.get(`${run}-ttl0`)).toBeNull();

    await cache.set(`${run}-2`, value, 5000, ["tournoi:1"]);
    await cache.set(`${run}-3`, value, 5000, []);
    await cache.set(`${run}-4`, value, 5000, []); // plafond atteint : ignoré
    expect(await cache.get(`${run}-4`)).toBeNull();

    expect(await cache.invalidate("tournoi:1")).toBe(2);
    expect(await cache.get(`${run}-1`)).toBeNull();
    expect(await cache.invalidate("tournoi:1")).toBe(0);
  });

  it("limiteur partagé : budget, attente, part de la synchro, repli sans Redis", async () => {
    await raw.del("seedline:startgg:limiter:admin", "seedline:startgg:limiter:sync");
    const waits: number[] = [];
    const clock: MsClock = { now: () => Date.now() };
    const sleeper: Sleeper = {
      sleep: async () => {
        waits.push(1);
        await raw.del("seedline:startgg:limiter:admin", "seedline:startgg:limiter:sync");
      },
    };
    const limiter = new RedisBudgetLimiter(
      () => conn.get(),
      { total: 3, sync: 1, windowMs: 60_000 },
      clock,
      sleeper,
    );
    await limiter.acquire("admin");
    await limiter.acquire("sync");
    await limiter.acquire("sync"); // part de la synchro épuisée : attend, puis passe
    expect(waits.length).toBeGreaterThan(0);
    waits.length = 0;
    await limiter.acquire("admin");
    await limiter.acquire("admin");
    await limiter.acquire("admin"); // budget total épuisé : attend
    expect(waits.length).toBeGreaterThan(0);

    // Quota lu par le script en lecture seule : 3 requêtes au plus dans la fenêtre
    const usage = await limiter.usage();
    expect(usage.limit).toBe(3);
    expect(usage.remaining).toBeGreaterThanOrEqual(0);
    expect(usage.remaining).toBeLessThan(3);
    expect(usage.resetsAt).toBeGreaterThan(Date.now());

    const down = new RedisBudgetLimiter(
      () => null,
      { total: 3, sync: 1, windowMs: 60_000 },
      clock,
      sleeper,
    );
    await down.acquire("admin"); // repli local
    await down.acquire(); // kind par défaut
    await expect(down.acquire("sync")).rejects.toThrow(/Limiteur partagé indisponible/);
  });

  it("planificateur BullMQ : passage planifié, déclenchement manuel, arrêt", async () => {
    const seen: string[] = [];
    const scheduler = new BullMqSyncScheduler(conn, `test-${run}`, "t");
    expect(scheduler.available()).toBe(true);
    await scheduler.start(async (id) => void seen.push(id));
    await scheduler.schedule("t1", 60_000, new Date());
    await scheduler.trigger("t1");
    await scheduler.trigger("t1");
    for (let i = 0; i < 100 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(seen).toContain("t1");
    await scheduler.unschedule("t1");
    await scheduler.stop();
    await scheduler.stop();

    const noHandler = new BullMqSyncScheduler(conn, `test-${run}-b`);
    await noHandler.schedule("t2", 60_000, new Date());
    await noHandler.stop();

    const off = new BullMqSyncScheduler(new RedisConnections(""));
    expect(off.available()).toBe(false);
    await expect(off.trigger("t")).rejects.toBeInstanceOf(SchedulerUnavailableError);
  });

  it("adaptateur Socket.IO : connexion, serveur CORS, arrêt propre", async () => {
    const moduleRef = await Test.createTestingModule({}).compile();
    const app = moduleRef.createNestApplication(new FastifyAdapter());
    const adapter = new RedisIoAdapter(app, "http://localhost:3000");
    await adapter.connectToRedis(url!);
    const server = adapter.createIOServer(0);
    expect(server).toBeTruthy();
    await adapter.dispose();
    await app.close();

    const without = new RedisIoAdapter(app, "http://localhost:3000");
    expect(without.createIOServer(0)).toBeTruthy();
    await without.dispose();
  });
});

describe("Redis injoignable", () => {
  it("passe en mode dégradé sans lever d'erreur", async () => {
    const conn = new RedisConnections("redis://127.0.0.1:1");
    conn.get();
    await new Promise((r) => setTimeout(r, 200));
    expect(conn.isReady()).toBe(false);
    const cache = new RedisSourceCache(conn, { maxEntries: 1, maxEntryBytes: 10 });
    await expect(cache.get("k")).rejects.toBeTruthy();
    await conn.close();
  });
});
