/**
 * Limiteur à deux parts (voir `BudgetLimiter`) dont la fenêtre est stockée dans Redis : PARTAGÉE
 * par toutes les instances de l'API (pendant un déploiement, l'ancienne et la nouvelle tournent
 * en même temps ; elles utilisent le même jeton, donc la même limite chez start.gg).
 *
 * Un script Lua fait la vérification et l'enregistrement en une seule opération atomique, sur
 * l'horloge de Redis (la même pour toutes les instances). Si Redis ne répond pas, on se replie
 * sur un limiteur local réduit à la part de l'administrateur : même avec deux instances, on reste
 * sous la limite documentée ; la synchronisation, elle, est suspendue (planificateur injoignable).
 */
import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import { UpstreamError } from "./connector.errors";
import {
  BudgetLimiter,
  type BudgetShares,
  type MsClock,
  type QuotaUsage,
  type RequestKind,
  type RequestLimiter,
  type Sleeper,
} from "./rate-limiter";

const SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - window)
local a = redis.call('ZCARD', KEYS[1])
local s = redis.call('ZCARD', KEYS[2])
local function oldest(key)
  local r = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  if r[2] then return tonumber(r[2]) end
  return now
end
if a + s >= tonumber(ARGV[2]) then
  return math.max(1, math.min(oldest(KEYS[1]), oldest(KEYS[2])) + window - now)
end
if ARGV[1] == 'sync' and s >= tonumber(ARGV[3]) then
  return math.max(1, oldest(KEYS[2]) + window - now)
end
local key = KEYS[1]
if ARGV[1] == 'sync' then key = KEYS[2] end
redis.call('ZADD', key, now, ARGV[5])
redis.call('PEXPIRE', key, window)
return 0
`;

/** Lecture seule : requêtes des deux parts dans la fenêtre et la plus ancienne. */
const USAGE_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local from = now - tonumber(ARGV[1])
local count = redis.call('ZCOUNT', KEYS[1], '(' .. from, '+inf') + redis.call('ZCOUNT', KEYS[2], '(' .. from, '+inf')
local oldest = now
for _, key in ipairs(KEYS) do
  local r = redis.call('ZRANGEBYSCORE', key, '(' .. from, '+inf', 'WITHSCORES', 'LIMIT', 0, 1)
  if r[2] and tonumber(r[2]) < oldest then oldest = tonumber(r[2]) end
end
return {count, oldest}
`;

const KEYS = ["seedline:startgg:limiter:admin", "seedline:startgg:limiter:sync"] as const;

export class RedisBudgetLimiter implements RequestLimiter {
  private readonly logger = new Logger("StartggLimiter");
  private readonly fallback: BudgetLimiter;
  private degraded = false;

  constructor(
    private readonly redis: () => Redis | null,
    private readonly shares: BudgetShares,
    clock: MsClock,
    private readonly sleeper: Sleeper,
  ) {
    this.fallback = new BudgetLimiter(
      { total: shares.total - shares.sync, sync: 0, windowMs: shares.windowMs },
      clock,
      sleeper,
    );
  }

  async usage(): Promise<QuotaUsage> {
    const client = this.redis();
    if (!client) return this.fallback.usage();
    try {
      const [count, oldest] = (await client.eval(
        USAGE_SCRIPT,
        2,
        ...KEYS,
        String(this.shares.windowMs),
      )) as [number, number];
      return {
        remaining: Math.max(0, this.shares.total - Number(count)),
        limit: this.shares.total,
        resetsAt: Number(oldest) + this.shares.windowMs,
      };
    } catch {
      return this.fallback.usage();
    }
  }

  async acquire(kind: RequestKind = "admin"): Promise<void> {
    for (;;) {
      let wait: number;
      try {
        const client = this.redis();
        if (!client) throw new Error("Redis non configuré");
        wait = Number(
          await client.eval(
            SCRIPT,
            2,
            ...KEYS,
            kind,
            String(this.shares.total),
            String(this.shares.sync),
            String(this.shares.windowMs),
            randomUUID(),
          ),
        );
        if (this.degraded) {
          this.degraded = false;
          this.logger.log("Limiteur partagé de nouveau disponible.");
        }
      } catch {
        if (!this.degraded) {
          this.degraded = true;
          this.logger.warn("Limiteur partagé indisponible (Redis) : repli local réduit.");
        }
        if (kind === "sync") {
          throw new UpstreamError(
            "Limiteur partagé indisponible : synchronisation suspendue.",
            "network",
          );
        }
        return this.fallback.acquire("admin");
      }
      if (!(wait > 0)) return;
      await this.sleeper.sleep(wait);
    }
  }
}
