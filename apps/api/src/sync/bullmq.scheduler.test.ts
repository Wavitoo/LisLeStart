import { describe, expect, it, vi } from "vitest";
import { BullMqSyncScheduler } from "./bullmq.scheduler";
import type { RedisConnections } from "./redis.adapters";

/** Connexion Redis factice : `connect()` simule l'événement « ready » d'ioredis. */
function fakeRedis(ready: boolean) {
  const redis = {
    enabled: true,
    ready,
    readyListeners: [] as Array<() => void>,
    isReady: () => redis.ready,
    get: vi.fn(() => null),
    connect() {
      redis.ready = true;
      for (const listener of redis.readyListeners) listener();
    },
  };
  return redis;
}

describe("BullMqSyncScheduler.whenAvailable", () => {
  it("Redis pas encore prêt au démarrage : planifie à la connexion, puis à chaque reconnexion", () => {
    const redis = fakeRedis(false);
    const plan = vi.fn();
    new BullMqSyncScheduler(redis as unknown as RedisConnections).whenAvailable(plan);
    expect(plan).not.toHaveBeenCalled();
    expect(redis.get).toHaveBeenCalled(); // la connexion est lancée
    redis.connect();
    redis.connect();
    expect(plan).toHaveBeenCalledTimes(2);
  });

  it("Redis déjà prêt : planifie tout de suite ; Redis désactivé : jamais", () => {
    const plan = vi.fn();
    new BullMqSyncScheduler(fakeRedis(true) as unknown as RedisConnections).whenAvailable(plan);
    expect(plan).toHaveBeenCalledTimes(1);
    const off = { ...fakeRedis(true), enabled: false };
    new BullMqSyncScheduler(off as unknown as RedisConnections).whenAvailable(plan);
    expect(plan).toHaveBeenCalledTimes(1);
  });
});
