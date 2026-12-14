/**
 * Coupe le réseau pour les suites start.gg : fetch, http et https sont remplacés par des stubs qui
 * lèvent une erreur s'ils sont appelés, et la suite échoue en fin de fichier si l'un d'eux l'a été.
 */
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { afterAll, beforeAll, expect, vi } from "vitest";

export interface NetworkGuard {
  /** Appels réseau tentés (nom de la fonction), vide si tout s'est bien passé. */
  readonly attempts: string[];
}

function forbidden(name: string, attempts: string[]) {
  return (..._args: unknown[]): never => {
    attempts.push(name);
    throw new Error(`Appel réseau interdit dans les tests start.gg : ${name}.`);
  };
}

/** À appeler en tête de chaque fichier de test start.gg. */
export function useNoNetwork(): NetworkGuard {
  const guard: NetworkGuard = { attempts: [] };
  beforeAll(() => {
    vi.stubGlobal("fetch", vi.fn(forbidden("fetch", guard.attempts)));
    for (const [label, mod] of [
      ["http", http],
      ["https", https],
    ] as const) {
      vi.spyOn(mod, "request").mockImplementation(forbidden(`${label}.request`, guard.attempts));
      vi.spyOn(mod, "get").mockImplementation(forbidden(`${label}.get`, guard.attempts));
    }
    // Propage les stubs aux imports nommés (`import { request } from "node:http"`).
    syncBuiltinESMExports();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    expect(guard.attempts, "aucun appel réseau ne doit avoir été tenté").toEqual([]);
  });
  return guard;
}
