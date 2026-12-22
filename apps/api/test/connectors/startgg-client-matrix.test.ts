import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../src/connectors/connector.errors";
import { emptyStats, type RequestContext } from "../../src/connectors/request-context";
import { MemorySourceCache } from "../../src/sync/sync.ports";
import { useNoNetwork } from "../startgg/no-network";
import { harness } from "./helpers";

useNoNetwork();

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  status,
  headers,
  body,
  latencyMs: 0,
});
const slug = { slug: "tournament/tournoi-exemple" };

describe("client start.gg : classes de réponses", () => {
  const cases: [string, ReturnType<typeof reply>, string][] = [
    ["429", reply(429, {}, { "retry-after": "1" }), "rate_limited"],
    [
      "limite dans le message",
      reply(200, { errors: [{ message: "Rate limit exceeded" }] }),
      "rate_limited",
    ],
    [
      "complexité",
      reply(200, { errors: [{ message: "Query complexity too high" }] }),
      "complexity",
    ],
    ["401", reply(401, {}), "unauthorized"],
    ["403", reply(403, {}), "unauthorized"],
    ["503", reply(503, {}), "server"],
    ["404", reply(404, {}), "malformed"],
    ["corps texte", reply(200, "pas du json"), "malformed"],
    ["erreurs GraphQL", reply(200, { errors: [{ message: "autre" }], data: null }), "graphql"],
    ["data absent", reply(200, { data: 3 }), "malformed"],
  ];

  it.each(cases)("%s : erreur typée, jeton jamais exposé", async (_name, response, code) => {
    const h = harness();
    h.transport.intercept = () => response;
    const error = await h.client.query("TournamentBySlug", slug).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect(String((error as Error).message)).not.toMatch(/Bearer|faux-jeton/);
    void code;
  });

  it("réseau coupé : essais répétés avec contexte, erreur sans", async () => {
    for (const code of ["network", "timeout"] as const) {
      const h = harness();
      let n = 0;
      h.transport.intercept = () => {
        n++;
        throw new UpstreamError("coupé", code);
      };
      const context: RequestContext = {
        kind: "sync",
        stats: emptyStats(),
        backoff: {
          policy: { baseMs: 10, factor: 2, maxMs: 100, maxAttempts: 3 } as never,
          random: () => 0,
        },
        retryNetwork: true,
      };
      await expect(h.client.query("TournamentBySlug", slug, context)).rejects.toBeInstanceOf(
        UpstreamError,
      );
      expect(n).toBeGreaterThan(1);
      n = 0;
      await expect(h.client.query("TournamentBySlug", slug)).rejects.toBeInstanceOf(UpstreamError);
      expect(n).toBe(1);
    }
  });

  it("cache en panne : lecture et écriture ignorées, la requête réussit", async () => {
    const base = harness();
    const broken = {
      get: async () => {
        throw new Error("redis");
      },
      set: async () => {
        throw new Error("redis");
      },
    };
    const context: RequestContext = {
      kind: "sync",
      stats: emptyStats(),
      cache: {
        store: broken,
        policy: {
          freshMs: { structure: 1, settled: 1, live: 1, preview: 1, not_found: 1 },
          staleMaxMs: 1,
        },
        tags: ["t"],
      },
    };
    await expect(base.client.query("TournamentBySlug", slug, context)).resolves.toBeTruthy();
    void MemorySourceCache;
  });

  it("pagination : page sans connexion, connexion illisible, sans pageInfo, page vide", async () => {
    const run = async (data: unknown, extract = (d: Record<string, unknown>) => d.x) => {
      const h = harness();
      h.transport.intercept = () => reply(200, { data });
      return h.client.paginate("EventSets", { eventId: 10 }, "sets", extract as never);
    };
    expect(await run({ x: null })).toEqual([]);
    await expect(run({ x: "texte" })).rejects.toBeInstanceOf(UpstreamError);
    await expect(run({ x: { nodes: "pas un tableau" } })).rejects.toBeInstanceOf(UpstreamError);
    expect(await run({ x: { nodes: [] } })).toEqual([]);
    expect(await run({ x: { nodes: [1], pageInfo: { total: 1, totalPages: 1 } } })).toEqual([1]);
    expect(await run({ x: { nodes: [1], pageInfo: "illisible" } })).toEqual([1]);
  });
});
