/**
 * Synchronisation start.gg (#57), briques pures : fenêtre, intervalle adaptatif, budget de
 * requêtes, classement des erreurs, disjoncteur, limiteur à deux parts, attente exponentielle
 * avec gigue, cache (borné, expirant, invalidable) et cache du client (fraîcheur, regroupement,
 * copie périmée, jeton refusé jamais masqué). 100 % hors ligne, temps virtuel.
 */
import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../src/connectors/connector.errors";
import { BudgetLimiter, jitteredBackoff } from "../../src/connectors/rate-limiter";
import { emptyStats, type RequestContext } from "../../src/connectors/request-context";
import { cacheKey, StartggClient } from "../../src/connectors/startgg/startgg.client";
import { loadSyncConfig } from "../../src/sync/sync.config";
import {
  capacityCheck,
  circuitState,
  classifyError,
  nextIntervalMs,
  passCost,
  shouldOpenCircuit,
  syncWindow,
  windowPosition,
} from "../../src/sync/sync.planner";
import {
  cacheTags,
  MemorySourceCache,
  MemorySyncLock,
  MemorySyncScheduler,
} from "../../src/sync/sync.ports";
import { FakeSleeper, FIXTURE_PAGE_SIZES, harness } from "../connectors/helpers";
import { FakeClock, simulate } from "../startgg/fake-transport";
import { useNoNetwork } from "../startgg/no-network";

useNoNetwork();

const config = loadSyncConfig({});
const at = (iso: string) => new Date(iso);
const MIN = 60_000;

describe("configuration", () => {
  it("valeurs par défaut documentées", () => {
    expect(config.window).toEqual({
      beforeMs: 30 * MIN,
      afterMs: 120 * MIN,
      maxOverrunMs: 24 * 60 * MIN,
    });
    expect(config.interval).toEqual({
      liveMs: 60_000,
      idleMs: 300_000,
      minMs: 30_000,
      maxMs: 900_000,
    });
    expect(config.budget).toMatchObject({
      totalPerMinute: 60,
      syncPerMinute: 40,
      adminReservedPerMinute: 20,
    });
    expect(config.incremental).toBe(true);
  });

  it("valeur invalide : erreur en français qui nomme la variable", () => {
    expect(() => loadSyncConfig({ SYNC_BUDGET_PER_MINUTE: "abc" })).toThrow(
      /SYNC_BUDGET_PER_MINUTE/,
    );
    expect(() => loadSyncConfig({ SYNC_BUDGET_PER_MINUTE: "60" })).toThrow(
      /SYNC_BUDGET_PER_MINUTE/,
    );
    expect(() =>
      loadSyncConfig({ SYNC_INTERVAL_MIN_SECONDS: "600", SYNC_INTERVAL_LIVE_SECONDS: "60" }),
    ).toThrow(/invalide/);
  });
});

describe("fenêtre de synchronisation", () => {
  const t = { startsAt: at("2026-11-28T09:00:00Z"), endsAt: at("2026-11-28T18:00:00Z") };
  const w = syncWindow(t, config);

  it("début − 30 min → fin + 2 h, arrêt dur à fin + 24 h", () => {
    expect(w.opensAt.toISOString()).toBe("2026-11-28T08:30:00.000Z");
    expect(w.closesAt.toISOString()).toBe("2026-11-28T20:00:00.000Z");
    expect(w.hardStopAt.toISOString()).toBe("2026-11-29T18:00:00.000Z");
  });

  it("avant, ouverte, dépassement tant que des matchs restent, puis fermée", () => {
    expect(windowPosition(at("2026-11-28T08:00:00Z"), w, true, false)).toBe("before");
    expect(windowPosition(at("2026-11-28T08:30:00Z"), w, true, false)).toBe("open");
    expect(windowPosition(at("2026-11-28T21:00:00Z"), w, true, false)).toBe("overrun");
    expect(windowPosition(at("2026-11-28T21:00:00Z"), w, false, false)).toBe("closed");
    expect(windowPosition(at("2026-11-29T18:00:00Z"), w, true, false)).toBe("closed");
  });

  it("activation forcée : ouverte même avant, fermée seulement à l'arrêt dur une fois fini", () => {
    expect(windowPosition(at("2026-11-27T00:00:00Z"), w, true, true)).toBe("open");
    expect(windowPosition(at("2026-11-30T00:00:00Z"), w, true, true)).toBe("open");
    expect(windowPosition(at("2026-11-30T00:00:00Z"), w, false, true)).toBe("closed");
  });
});

describe("intervalle adaptatif", () => {
  it("court en direct, de base sinon", () => {
    const input = { baseIntervalMs: 300_000, consecutiveFailures: 0 };
    expect(nextIntervalMs({ ...input, hasLive: true }, config)).toBe(60_000);
    expect(nextIntervalMs({ ...input, hasLive: false }, config)).toBe(300_000);
  });

  it("doublé à chaque échec, gigue ±10 %, toujours dans [min, max]", () => {
    const f = (n: number, r: number) =>
      nextIntervalMs(
        { hasLive: true, baseIntervalMs: 300_000, consecutiveFailures: n },
        config,
        () => r,
      );
    expect(f(1, 0.5)).toBe(120_000);
    expect(f(2, 0.5)).toBe(240_000);
    expect(f(1, 0)).toBe(108_000);
    expect(f(1, 1)).toBe(132_000);
    expect(f(10, 1)).toBe(900_000);
    expect(
      nextIntervalMs({ hasLive: false, baseIntervalMs: 1_000, consecutiveFailures: 0 }, config),
    ).toBe(30_000);
  });
});

describe("budget de requêtes", () => {
  const small = passCost({ participants: 8, matches: 14, phases: 1 }, config);

  it("coût d'une passe : légère 2, complète d'après les tailles de page", () => {
    // 1 tournoi + 1 phases + 1 groupe + ⌈8/88⌉ + ⌈14/9⌉ + ⌈8/400⌉ = 7
    expect(small).toEqual({ light: 2, full: 7, perMinute: 2.5 });
  });

  it("capacité : accepté, trop de tournois, budget dépassé, tournoi trop grand", () => {
    expect(capacityCheck(small, [], config)).toBeNull();
    expect(capacityCheck(small, Array(5).fill(small), config)).toBe("too_many_tournaments");
    const big = passCost({ participants: 600, matches: 1_200, phases: 4 }, config);
    expect(capacityCheck(big, [], config)).toBe("tournament_too_large");
    // Avec les valeurs par défaut, 5 tournois tiennent toujours (≤ 4,7 requêtes/min chacun) :
    // la limite du nombre de tournois joue avant celle du budget
    const many = loadSyncConfig({ SYNC_MAX_TOURNAMENTS: "10" });
    const medium = passCost({ participants: 256, matches: 280, phases: 1 }, many);
    expect(medium.full).toBeLessThanOrEqual(40);
    expect(capacityCheck(medium, Array(4).fill(medium), many)).toBeNull();
    expect(capacityCheck(medium, Array(5).fill(medium), many)).toBe("budget_exceeded");
  });
});

describe("erreurs et disjoncteur", () => {
  it("classement des erreurs de la source", () => {
    expect(classifyError("rate_limited")).toEqual({ code: "rate_limited", reaction: "retry" });
    expect(classifyError("server").reaction).toBe("retry");
    expect(classifyError("timeout").reaction).toBe("retry");
    expect(classifyError("network").reaction).toBe("retry");
    expect(classifyError("unauthorized")).toEqual({
      code: "token_rejected",
      reaction: "stop_token",
    });
    expect(classifyError("malformed")).toEqual({ code: "schema_changed", reaction: "pause_alert" });
    expect(classifyError("graphql").code).toBe("schema_changed");
    expect(classifyError("not_found")).toEqual({
      code: "source_not_found",
      reaction: "pause_probe",
    });
    expect(classifyError("internal").reaction).toBe("retry");
  });

  it("s'ouvre au 5e échec, semi-ouvert après 15 min", () => {
    expect(shouldOpenCircuit(4, config)).toBe(false);
    expect(shouldOpenCircuit(5, config)).toBe(true);
    const opened = at("2026-11-28T10:00:00Z");
    expect(circuitState(null, opened, config)).toBe("closed");
    expect(circuitState(opened, at("2026-11-28T10:14:59Z"), config)).toBe("open");
    expect(circuitState(opened, at("2026-11-28T10:15:00Z"), config)).toBe("half_open");
  });
});

describe("limiteur à deux parts", () => {
  it("la synchronisation ne prend jamais la part de l'administrateur", async () => {
    const clock = new FakeClock();
    const sleeper = new FakeSleeper(clock);
    const limiter = new BudgetLimiter({ total: 60, sync: 40, windowMs: 60_000 }, clock, sleeper);
    for (let i = 0; i < 40; i++) await limiter.acquire("sync");
    expect(limiter.inWindow("sync")).toBe(40);
    // Part de l'administrateur intacte : 20 requêtes sans attendre
    for (let i = 0; i < 20; i++) await limiter.acquire("admin");
    expect(sleeper.waits).toEqual([]);
    // 41e requête de synchronisation : attend la sortie de la plus ancienne
    await limiter.acquire("sync");
    expect(sleeper.waits).toEqual([60_000]);
  });

  it("jamais plus de 60 requêtes par fenêtre, toutes origines confondues", async () => {
    const clock = new FakeClock();
    const sleeper = new FakeSleeper(clock);
    const limiter = new BudgetLimiter({ total: 60, sync: 40, windowMs: 60_000 }, clock, sleeper);
    for (let i = 0; i < 61; i++) await limiter.acquire("admin");
    expect(sleeper.waits.length).toBe(1);
    expect(limiter.inWindow()).toBeLessThanOrEqual(60);
  });

  it("refuse des parts incohérentes", () => {
    const clock = new FakeClock();
    expect(
      () =>
        new BudgetLimiter({ total: 60, sync: 60, windowMs: 60_000 }, clock, new FakeSleeper(clock)),
    ).toThrow();
  });
});

describe("attente exponentielle avec gigue", () => {
  const policy = config.backoff;

  it("base × facteur^(n−1), plafonnée, gigue sur la moitié du délai", () => {
    expect(jitteredBackoff(1, policy, () => 0)).toBe(1_000);
    expect(jitteredBackoff(1, policy, () => 1)).toBe(2_000);
    expect(jitteredBackoff(3, policy, () => 1)).toBe(8_000);
    expect(jitteredBackoff(10, policy, () => 0.5)).toBe(22_500);
  });

  it("Retry-After plus long l'emporte, borné à 60 s", () => {
    expect(jitteredBackoff(1, policy, () => 0, 45)).toBe(45_000);
    expect(jitteredBackoff(1, policy, () => 0, 3_600)).toBe(60_000);
    expect(jitteredBackoff(1, policy, () => 0, -1)).toBe(1_000);
  });
});

describe("planificateur et verrou en mémoire", () => {
  it("une tâche par tournoi (idempotent), exécutée à son échéance", async () => {
    const clock = new FakeClock();
    const scheduler = new MemorySyncScheduler(clock);
    const seen: string[] = [];
    await scheduler.start(async (id) => void seen.push(id));
    await scheduler.schedule("t1", 60_000, new Date(clock.now() + 1_000));
    await scheduler.schedule("t1", 30_000, new Date(clock.now() + 1_000));
    expect(scheduler.jobs.size).toBe(1);
    expect(await scheduler.tick()).toBe(0);
    clock.advance(1_000);
    expect(await scheduler.tick()).toBe(1);
    clock.advance(30_000);
    expect(await scheduler.tick()).toBe(1);
    expect(seen).toEqual(["t1", "t1"]);
  });

  it("planificateur injoignable : erreur explicite, rien d'exécuté", async () => {
    const scheduler = new MemorySyncScheduler(new FakeClock());
    scheduler.up = false;
    await expect(scheduler.schedule("t1", 1, new Date())).rejects.toThrow(/Planificateur/);
  });

  it("verrou : un seul détenteur, expire, libéré seulement par son détenteur", async () => {
    const clock = new FakeClock();
    const lock = new MemorySyncLock(clock);
    const token = await lock.acquire("t1", 1_000);
    expect(token).not.toBeNull();
    expect(await lock.acquire("t1", 1_000)).toBeNull();
    await lock.release("t1", "pas-le-bon");
    expect(await lock.acquire("t1", 1_000)).toBeNull();
    clock.advance(1_000);
    expect(await lock.acquire("t1", 1_000)).not.toBeNull();
  });
});

describe("cache de la source", () => {
  const entry = (n: number) => ({ storedAt: 0, cacheClass: "live" as const, data: { n } });

  it("expire, borné en nombre et en taille, jamais sans expiration", async () => {
    const clock = new FakeClock();
    const cache = new MemorySourceCache(clock, { maxEntries: 2, maxEntryBytes: 200 });
    await cache.set("a", entry(1), 1_000, []);
    await cache.set("b", entry(2), 1_000, []);
    await cache.set("c", entry(3), 1_000, []);
    expect([...cache.entries.keys()]).toEqual(["b", "c"]);
    await cache.set("gros", { ...entry(4), data: { s: "x".repeat(500) } }, 1_000, []);
    await cache.set("infini", entry(5), Infinity, []);
    await cache.set("zero", entry(6), 0, []);
    expect(
      cache.entries.has("gros") || cache.entries.has("infini") || cache.entries.has("zero"),
    ).toBe(false);
    clock.advance(1_000);
    expect(await cache.get("b")).toBeNull();
  });

  it("invalidation par étiquette (fin de synchro, purge, anonymisation)", async () => {
    const cache = new MemorySourceCache(new FakeClock(), { maxEntries: 10, maxEntryBytes: 1_000 });
    const tags = cacheTags("10", "tournament/tournoi-exemple/event/simple-1c1");
    expect(tags).toEqual(["event:10", "tournament/tournoi-exemple"]);
    await cache.set("a", entry(1), 1_000, tags);
    await cache.set("b", entry(2), 1_000, ["event:99"]);
    expect(await cache.invalidate("event:10")).toBe(1);
    expect([...cache.entries.keys()]).toEqual(["b"]);
  });

  it("clé : empreinte de l'opération et des variables, sans aucun jeton", () => {
    const k = cacheKey("EventSets", { eventId: 10, page: 1, perPage: 8 });
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey("EventSets", { perPage: 8, page: 1, eventId: 10 })).toBe(k);
  });
});

describe("cache du client start.gg", () => {
  const slug = { slug: "tournament/tournoi-exemple" };

  function setup() {
    const base = harness();
    // Client sur l'horloge simulée (celui du harnais de #56 lit l'heure réelle)
    const h = {
      ...base,
      client: new StartggClient(base.transport, base.limiter, base.sleeper, {
        pageSizes: FIXTURE_PAGE_SIZES,
        clock: base.clock,
      }),
    };
    const cache = new MemorySourceCache(h.clock, { maxEntries: 100, maxEntryBytes: 1_048_576 });
    const stats = emptyStats();
    const context: RequestContext = {
      kind: "sync",
      stats,
      cache: {
        store: cache,
        policy: { freshMs: config.cache.freshMs, staleMaxMs: config.cache.staleMaxMs },
        tags: ["event:10"],
      },
      backoff: { policy: { ...config.backoff, maxAttempts: 2 }, random: () => 0 },
      retryNetwork: true,
    };
    /** Fait passer la première entrée en cache juste après sa fraîcheur. */
    const expire = (extraMs: number) => {
      const stored = JSON.parse([...cache.entries.values()][0]!.value) as {
        cacheClass: keyof typeof config.cache.freshMs;
      };
      const ms = config.cache.freshMs[stored.cacheClass] + extraMs;
      h.clock.advance(ms);
      return ms;
    };
    return { ...h, cache, stats, context, expire };
  }

  it("réponse fraîche servie sans requête ; sans contexte (admin), jamais de cache", async () => {
    const s = setup();
    await s.client.query("TournamentBySlug", slug, s.context);
    await s.client.query("TournamentBySlug", slug, s.context);
    expect(s.fake.calls.length).toBe(1);
    expect(s.stats).toMatchObject({ requests: 1, cacheHits: 1 });
    await s.client.query("TournamentBySlug", slug);
    expect(s.fake.calls.length).toBe(2);
  });

  it("requêtes identiques simultanées regroupées en une seule", async () => {
    const s = setup();
    await Promise.all([
      s.client.query("TournamentBySlug", slug, s.context),
      s.client.query("TournamentBySlug", slug, s.context),
      s.client.query("TournamentBySlug", slug, s.context),
    ]);
    expect(s.fake.calls.length).toBe(1);
  });

  it("recherche par nom jamais mise en cache (C3)", async () => {
    const s = setup();
    await s.client.query("SearchTournaments", { name: "Exemple", page: 1, perPage: 10 }, s.context);
    expect(s.cache.entries.size).toBe(0);
  });

  it("source en panne : copie périmée servie (âge noté), dans la limite de l'âge maximal", async () => {
    const s = setup();
    await s.client.query("TournamentBySlug", slug, s.context);
    const age = s.expire(60_000);
    s.fake.queue("TournamentBySlug", simulate.rateLimited(1), simulate.rateLimited(1));
    const data = await s.client.query("TournamentBySlug", slug, s.context);
    expect(data).toHaveProperty("tournament");
    expect(s.stats.staleAgeMs).toBe(age);
    // Au-delà de l'âge maximal : l'erreur remonte
    s.clock.advance(config.cache.staleMaxMs);
    s.fake.queue("TournamentBySlug", simulate.rateLimited(1), simulate.rateLimited(1));
    await expect(s.client.query("TournamentBySlug", slug, s.context)).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it("jeton refusé : jamais masqué par le cache", async () => {
    const s = setup();
    await s.client.query("TournamentBySlug", slug, s.context);
    s.expire(1);
    s.fake.queue("TournamentBySlug", simulate.unauthorized());
    await expect(s.client.query("TournamentBySlug", slug, s.context)).rejects.toMatchObject({
      code: "unauthorized",
    });
  });

  it("limite dépassée : nouvel essai après l'attente avec gigue (Retry-After plus long)", async () => {
    const s = setup();
    s.fake.queue("TournamentBySlug", simulate.rateLimited(5));
    await s.client.query("TournamentBySlug", slug, s.context);
    expect(s.sleeper.waits).toEqual([5_000]);
    expect(s.stats.requests).toBe(2);
  });

  it("erreurs typées, avec un code (jamais le texte de la source)", async () => {
    const s = setup();
    s.fake.queue("TournamentBySlug", simulate.graphqlError());
    const error = await s.client
      .query("TournamentBySlug", slug, s.context)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).code).toBe("graphql");
  });
});
