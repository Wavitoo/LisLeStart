/** Limiteur, reprises et réduction de page : temps 100 % virtuel, aucune vraie attente. */
import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../src/connectors/connector.errors";
import {
  backoffDelay,
  DEFAULT_BACKOFF,
  SlidingWindowLimiter,
  STARTGG_DOCUMENTED_LIMIT,
  STARTGG_RATE_LIMIT,
} from "../../src/connectors/rate-limiter";
import {
  classify,
  MAX_PAGE_SHRINKS,
  OBJECTS_PER_NODE,
  pageSizeFor,
  StartggClient,
  STARTGG_MAX_OBJECTS,
} from "../../src/connectors/startgg/startgg.client";
import type {
  StartggRequest,
  StartggResponse,
  StartggTransport,
} from "../../src/connectors/startgg/startgg.transport";
import { FakeClock, simulate } from "../startgg/fake-transport";
import { useNoNetwork } from "../startgg/no-network";
import { FakeSleeper, harness } from "./helpers";

useNoNetwork();

describe("limiteur à fenêtre glissante", () => {
  it("garde une marge sous la limite documentée de start.gg", () => {
    expect(STARTGG_DOCUMENTED_LIMIT).toEqual({ limit: 80, windowMs: 60_000 });
    expect(STARTGG_RATE_LIMIT.windowMs).toBe(60_000);
    expect(STARTGG_RATE_LIMIT.limit).toBeLessThan(80);
  });

  it("accepte 80 requêtes dans la fenêtre, la suivante attend (temps virtuel)", async () => {
    const clock = new FakeClock();
    const sleeper = new FakeSleeper(clock);
    const limiter = new SlidingWindowLimiter(STARTGG_DOCUMENTED_LIMIT, clock, sleeper);
    const start = clock.now();
    for (let i = 0; i < 80; i++) await limiter.acquire();
    expect(sleeper.waits).toEqual([]);
    expect(clock.now()).toBe(start);
    await limiter.acquire();
    expect(sleeper.waits).toEqual([60_000]);
    expect(clock.now() - start).toBe(60_000);
  });

  it("moyenne glissante : jamais plus de `limit` requêtes sur 60 s, à aucun moment", async () => {
    const clock = new FakeClock();
    const sleeper = new FakeSleeper(clock);
    const limiter = new SlidingWindowLimiter(STARTGG_RATE_LIMIT, clock, sleeper);
    const times: number[] = [];
    for (let i = 0; i < 250; i++) {
      await limiter.acquire();
      times.push(clock.now());
      clock.advance(i % 7 === 0 ? 900 : 100); // rythme irrégulier
    }
    for (const t of times) {
      const inWindow = times.filter((x) => x > t - 60_000 && x <= t).length;
      expect(inWindow).toBeLessThanOrEqual(STARTGG_RATE_LIMIT.limit);
    }
    const average = (times.length / (times.at(-1)! - times[0]! + 1)) * 60_000;
    expect(average).toBeLessThanOrEqual(STARTGG_DOCUMENTED_LIMIT.limit);
  });

  it("les appels simultanés sont servis dans l'ordre", async () => {
    const clock = new FakeClock();
    const limiter = new SlidingWindowLimiter(
      { limit: 2, windowMs: 1000 },
      clock,
      new FakeSleeper(clock),
    );
    const order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((i) => limiter.acquire().then(() => order.push(i))));
    expect(order).toEqual([1, 2, 3, 4]);
  });
});

describe("attente exponentielle bornée", () => {
  it("double à chaque essai, plafonnée", () => {
    expect([1, 2, 3, 4, 5, 6].map((a) => backoffDelay(a, DEFAULT_BACKOFF))).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });

  it("respecte un retry-after plus long, borné à 60 s", () => {
    expect(backoffDelay(1, DEFAULT_BACKOFF, 10)).toBe(10_000);
    expect(backoffDelay(1, DEFAULT_BACKOFF, 3600)).toBe(60_000);
    expect(backoffDelay(3, DEFAULT_BACKOFF, 1)).toBe(8_000);
  });
});

describe("reprise après « limite dépassée »", () => {
  it("attend puis réussit (429 + retry-after de la fixture)", async () => {
    const h = harness();
    h.fake.queue("SearchTournaments", simulate.rateLimited(5), simulate.rateLimited(5));
    const page = await h.connector.search("Exemple", 1);
    expect(page.results).toHaveLength(2);
    expect(h.sleeper.waits).toEqual([5_000, 5_000]);
    expect(h.fake.calls.map((c) => c.status)).toEqual([429, 429, 200]);
  });

  it("reconnaît aussi le refus par son message, quel que soit le statut", () => {
    const response = (status: number, body: unknown): StartggResponse => ({
      status,
      headers: {},
      body,
      latencyMs: 0,
    });
    expect(
      classify(response(200, { success: false, message: "Rate limit exceeded - api-token" })).kind,
    ).toBe("rate_limited");
    expect(
      classify(
        response(400, {
          success: false,
          message:
            "Query complexity too high. A maximum of 1000 objects may be returned by each request. (actual: 1235)",
        }),
      ).kind,
    ).toBe("complexity");
  });

  it("abandonne après le nombre maximal d'essais : 502 en français", async () => {
    const h = harness();
    h.fake.queue(
      "SearchTournaments",
      ...Array.from({ length: DEFAULT_BACKOFF.maxAttempts }, () => simulate.rateLimited(1)),
    );
    await expect(h.connector.search("Exemple", 1)).rejects.toThrow(UpstreamError);
    expect(h.fake.calls).toHaveLength(DEFAULT_BACKOFF.maxAttempts);
    expect(h.sleeper.waits).toEqual([2_000, 4_000, 8_000]);
  });

  it("chaque essai repasse par le limiteur (un seul jeton, aucun contournement)", async () => {
    const h = harness({}, { limit: 1, windowMs: 60_000 });
    h.fake.queue("SearchTournaments", simulate.rateLimited(0));
    await h.connector.search("Exemple", 1);
    // 2 essais : backoff de 2 s, puis le limiteur attend la fin de la fenêtre de 60 s
    expect(h.sleeper.waits).toEqual([2_000, 58_000]);
  });
});

/** Transport scripté : refuse les pages trop grandes, comme start.gg au-delà de 1000 objets. */
class ComplexityTransport implements StartggTransport {
  readonly perPages: number[] = [];

  constructor(
    private readonly maxPerPage: number,
    private readonly total: number,
  ) {}

  async execute(request: StartggRequest): Promise<StartggResponse> {
    const { page, perPage } = request.variables as { page: number; perPage: number };
    this.perPages.push(perPage);
    if (perPage > this.maxPerPage) {
      return {
        status: 200,
        headers: {},
        body: { success: false, message: "Query complexity too high." },
        latencyMs: 0,
      };
    }
    const start = (page - 1) * perPage;
    const nodes = Array.from(
      { length: Math.max(0, Math.min(perPage, this.total - start)) },
      (_, i) => ({
        id: start + i + 1,
      }),
    );
    return {
      status: 200,
      headers: {},
      body: {
        data: {
          event: {
            sets: {
              pageInfo: {
                total: this.total,
                totalPages: Math.ceil(this.total / perPage),
                page,
                perPage,
              },
              nodes,
            },
          },
        },
      },
      latencyMs: 0,
    };
  }
}

describe("limite de 1000 objets par requête", () => {
  it("la taille de page calculée reste sous la limite, objets imbriqués compris", () => {
    for (const list of Object.keys(OBJECTS_PER_NODE) as (keyof typeof OBJECTS_PER_NODE)[]) {
      expect(pageSizeFor(list) * OBJECTS_PER_NODE[list]).toBeLessThanOrEqual(STARTGG_MAX_OBJECTS);
      expect(pageSizeFor(list)).toBeGreaterThanOrEqual(1);
    }
    expect(pageSizeFor("sets")).toBe(9);
  });

  const client = (transport: StartggTransport, sets: number) => {
    const clock = new FakeClock();
    const sleeper = new FakeSleeper(clock);
    return new StartggClient(
      transport,
      new SlidingWindowLimiter(STARTGG_RATE_LIMIT, clock, sleeper),
      sleeper,
      { pageSizes: { sets } },
    );
  };
  const sets = (data: Record<string, unknown>) => (data.event as Record<string, unknown>).sets;

  it("réduit la taille de page de moitié après « complexité trop élevée », sans perte ni doublon", async () => {
    const transport = new ComplexityTransport(4, 21);
    const nodes = await client(transport, 16).paginate("EventSets", { eventId: 1 }, "sets", sets);
    expect(transport.perPages.slice(0, 3)).toEqual([16, 8, 4]);
    expect((nodes as { id: number }[]).map((n) => n.id)).toEqual(
      Array.from({ length: 21 }, (_, i) => i + 1),
    );
  });

  it("abandonne après le nombre maximal de réductions (502)", async () => {
    const transport = new ComplexityTransport(0, 5);
    await expect(
      client(transport, 16).paginate("EventSets", { eventId: 1 }, "sets", sets),
    ).rejects.toThrow(/trop lourde/);
    expect(transport.perPages).toEqual([16, 8, 4, 2].slice(0, MAX_PAGE_SHRINKS + 1));
  });
});

describe("limiteurs : paramètres invalides, files et vraie attente", () => {
  it("refuse une limite ou des parts invalides", async () => {
    const { BudgetLimiter, systemSleeper } = await import("../../src/connectors/rate-limiter");
    const clock = { now: () => 0 };
    expect(() => new SlidingWindowLimiter({ limit: 0, windowMs: 1 }, clock, systemSleeper)).toThrow(
      "Limite de requêtes invalide",
    );
    expect(
      () => new BudgetLimiter({ total: 5, sync: 5, windowMs: 1000 }, clock, systemSleeper),
    ).toThrow("Parts de la limite");
    expect(
      () => new BudgetLimiter({ total: 5, sync: 2, windowMs: 0 }, clock, systemSleeper),
    ).toThrow();
  });

  it("compte la fenêtre et dort réellement quand elle est pleine", async () => {
    const { BudgetLimiter, systemSleeper } = await import("../../src/connectors/rate-limiter");
    let now = 0;
    const clock = { now: () => now };
    const sliding = new SlidingWindowLimiter({ limit: 1, windowMs: 5 }, clock, {
      sleep: async (ms) => {
        now += ms;
      },
    });
    await sliding.acquire();
    await sliding.acquire();
    expect(sliding.inWindow()).toBe(1);

    const budget = new BudgetLimiter({ total: 3, sync: 1, windowMs: 1000 }, clock, {
      sleep: async (ms) => {
        now += ms;
      },
    });
    await budget.acquire("sync");
    await budget.acquire("sync"); // part de la synchro épuisée : attend la sortie de la première
    await budget.acquire("admin");
    expect(budget.inWindow()).toBeGreaterThan(0);
    expect(budget.inWindow("sync")).toBeGreaterThan(0);

    const real = new SlidingWindowLimiter(
      { limit: 1, windowMs: 20 },
      { now: () => Date.now() },
      systemSleeper,
    );
    await real.acquire();
    const started = Date.now();
    await real.acquire();
    expect(Date.now() - started).toBeGreaterThanOrEqual(10);
  });
});

describe("quota restant (back-office)", () => {
  const shares = { total: 3, sync: 1, windowMs: 1000 };
  const noSleep = { sleep: async () => undefined };

  it("compte les requêtes de la fenêtre et date la remise à zéro", async () => {
    const { BudgetLimiter } = await import("../../src/connectors/rate-limiter");
    const clock = new FakeClock(10_000);
    const budget = new BudgetLimiter(shares, clock, noSleep);
    expect(await budget.usage()).toEqual({ remaining: 3, limit: 3, resetsAt: 11_000 });
    await budget.acquire("admin");
    clock.advance(200);
    await budget.acquire("sync");
    expect(await budget.usage()).toEqual({ remaining: 1, limit: 3, resetsAt: 11_000 });
    clock.advance(900); // la première sort de la fenêtre
    expect(await budget.usage()).toEqual({ remaining: 2, limit: 3, resetsAt: 11_200 });
  });

  it("lit le quota dans Redis, et se replie en local si Redis échoue ou manque", async () => {
    const { RedisBudgetLimiter } = await import("../../src/connectors/redis-budget-limiter");
    const clock = new FakeClock(0);
    const evalOk = { eval: async () => [2, 400] };
    const ok = new RedisBudgetLimiter(() => evalOk as never, shares, clock, noSleep);
    expect(await ok.usage()).toEqual({ remaining: 1, limit: 3, resetsAt: 1400 });

    const failing = { eval: async () => Promise.reject(new Error("down")) };
    const down = new RedisBudgetLimiter(() => failing as never, shares, clock, noSleep);
    // repli : part de l'administrateur seule (total − sync)
    expect(await down.usage()).toEqual({ remaining: 2, limit: 2, resetsAt: 1000 });
    const none = new RedisBudgetLimiter(() => null, shares, clock, noSleep);
    expect((await none.usage()).limit).toBe(2);
  });
});
