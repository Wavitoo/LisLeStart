/**
 * Test de mutation du mapping start.gg : chaque champ de chaque réponse est tour à tour remplacé
 * par une valeur du mauvais type. Le connecteur doit répondre ou lever une erreur contrôlée
 * (ConnectorError) ; jamais un plantage (TypeError…) qui ferait un 500. Hors ligne, sur fixtures.
 */
import { describe, expect, it } from "vitest";
import { ConnectorError } from "../../src/connectors/connector.errors";
import { readFixture } from "../startgg/fake-transport";
import { useNoNetwork } from "../startgg/no-network";
import { EVENT_REFERENCE, harness } from "./helpers";

useNoNetwork();

type Path = (string | number)[];

function leaves(value: unknown, path: Path = [], out: Path[] = []): Path[] {
  if (Array.isArray(value)) value.forEach((v, i) => leaves(v, [...path, i], out));
  else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) leaves(v, [...path, k], out);
  } else out.push(path);
  return out;
}

/** Remplace la valeur au chemin ; sans effet si ce chemin n'existe pas dans cette page. */
function setAt(root: unknown, path: Path, value: unknown): unknown {
  if (path.length === 0) return value;
  let node = root as Record<string | number, unknown> | undefined;
  for (const key of path.slice(0, -1)) node = node?.[key] as Record<string | number, unknown>;
  if (node && typeof node === "object") node[path.at(-1)!] = value;
  return root;
}

const MUTATIONS: unknown[] = ["x", null, 1.5, true, [], {}, -1, "9".repeat(40)];

async function operationBodies(
  run: (h: ReturnType<typeof harness>) => Promise<unknown>,
): Promise<Map<string, unknown>> {
  const bodies = new Map<string, unknown>();
  const transforms: Record<string, (b: unknown) => unknown> = {};
  const probe = harness();
  await run(probe);
  for (const request of probe.transport.requests) {
    const name = request.operationName;
    if (transforms[name]) continue;
    transforms[name] = (b) => {
      if (!bodies.has(name)) bodies.set(name, structuredClone(b));
      return b;
    };
  }
  await run(harness(transforms));
  return bodies;
}

async function fuzz(
  label: string,
  run: (h: ReturnType<typeof harness>) => Promise<unknown>,
  maxPaths = 100000,
) {
  const bodies = await operationBodies(run);
  expect(bodies.size, label).toBeGreaterThan(0);
  let runs = 0;
  for (const [name, body] of bodies) {
    const all = leaves(body);
    const step = Math.max(1, Math.floor(all.length / maxPaths));
    for (let i = 0; i < all.length; i += step) {
      for (const mutation of MUTATIONS) {
        const path = all[i]!;
        const h = harness({
          [name]: (b) => setAt(b, path, structuredClone(mutation)),
        });
        try {
          await run(h);
        } catch (error) {
          // « Aucune fixture » : le faux transport ne connaît pas l'identifiant corrompu (limite du banc)
          const benign = String(error).includes("Aucune fixture start.gg");
          if (!benign && !(error instanceof ConnectorError)) {
            throw new Error(
              `${label} ${name} ${JSON.stringify(path)}=${JSON.stringify(mutation)} : ${String(error)}`,
              { cause: error },
            );
          }
        }
        runs++;
      }
    }
  }
  expect(runs).toBeGreaterThan(0);
}

describe("start.gg : réponses corrompues champ par champ", () => {
  it("fetchEvent ne plante jamais", async () => {
    await fuzz("fetchEvent", (h) => h.connector.fetchEvent(EVENT_REFERENCE));
  }, 120_000);

  it("resolve ne plante jamais", async () => {
    await fuzz("resolve", (h) => h.connector.resolve({ reference: EVENT_REFERENCE }));
  }, 60_000);

  it("search ne plante jamais", async () => {
    await fuzz("search", (h) => h.connector.search("Exemple", 1));
  }, 60_000);

  it("fetchUpdates ne plante jamais", async () => {
    const event = await harness().connector.fetchEvent(EVENT_REFERENCE);
    const known = new Set(event.participants.map((p) => p.externalId));
    const page1 = readFixture("event-sets-page-1.json");
    const page2 = readFixture("event-sets-page-2.json");
    const empty = {
      data: { event: { sets: { pageInfo: { total: 0, totalPages: 1 }, nodes: [] } } },
    };
    const respond = (h: ReturnType<typeof harness>, mutate: (b: unknown) => unknown) => {
      h.transport.intercept = (request) => {
        if (request.operationName !== "EventSetsUpdatedSince") return null;
        const page = Number((request.variables as { page?: number }).page ?? 1);
        const raw = page === 1 ? page1 : page === 2 ? page2 : empty;
        const body = page === 1 ? mutate(structuredClone(raw)) : structuredClone(raw);
        return { status: 200, headers: {}, latencyMs: 0, body };
      };
    };
    const ok = harness();
    respond(ok, (b) => b);
    const result = await ok.connector.fetchUpdates(
      event.externalId,
      new Date(0),
      known,
      {} as never,
    );
    expect(result.matches.length).toBeGreaterThan(0);

    const all = leaves(page1);
    const step = Math.max(1, Math.floor(all.length / 100000));
    for (let i = 0; i < all.length; i += step) {
      for (const mutation of MUTATIONS) {
        const h = harness();
        respond(h, (b) => setAt(b, all[i]!, structuredClone(mutation)));
        try {
          await h.connector.fetchUpdates(event.externalId, new Date(0), known, {} as never);
        } catch (error) {
          if (!(error instanceof ConnectorError)) {
            throw new Error(`fetchUpdates ${JSON.stringify(all[i])}=${JSON.stringify(mutation)}`, {
              cause: error,
            });
          }
        }
      }
    }
  }, 120_000);
});
