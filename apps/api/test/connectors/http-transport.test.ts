/**
 * Transport HTTP réel, testé avec un `fetch` INJECTÉ (jamais le vrai) : adresse fixe, en-tête
 * Bearer, aucune redirection suivie, délai d'attente, corps borné ; jeton jamais exposé.
 * Lecture du jeton : variable d'environnement seulement, une fois.
 */
import { describe, expect, it } from "vitest";
import { loadStartggConfig, SecretToken } from "../../src/config";
import { UpstreamError } from "../../src/connectors/connector.errors";
import {
  STARTGG_API_URL,
  STARTGG_MAX_BODY_BYTES,
  StartggHttpTransport,
} from "../../src/connectors/startgg/startgg.http-transport";
import { STARTGG_QUERIES } from "../../src/connectors/startgg/startgg.queries";
import { useNoNetwork } from "../startgg/no-network";
import { fakeToken } from "./helpers";

const guard = useNoNetwork();

const request = {
  operationName: "TournamentBySlug",
  query: STARTGG_QUERIES.TournamentBySlug,
  variables: { slug: "tournament/tournoi-exemple" },
};

function capture(response: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response();
  };
  return { calls, fetchImpl };
}

describe("transport HTTP start.gg", () => {
  it("adresse fixe, POST JSON, Bearer, aucune redirection suivie", async () => {
    const token = fakeToken();
    const { calls, fetchImpl } = capture(
      () => new Response(JSON.stringify({ data: { tournament: null } }), { status: 200 }),
    );
    const transport = new StartggHttpTransport(new SecretToken(token), { fetch: fetchImpl });
    const res = await transport.execute(request);
    expect(res).toMatchObject({ status: 200, body: { data: { tournament: null } }, headers: {} });
    expect(STARTGG_API_URL).toBe("https://api.start.gg/gql/alpha");
    expect(calls[0]!.url).toBe(STARTGG_API_URL);
    expect(calls[0]!.init).toMatchObject({ method: "POST", redirect: "error" });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${token}`,
    );
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(request);
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("garde l'en-tête retry-after et un corps non JSON en texte", async () => {
    const { fetchImpl } = capture(
      () => new Response("Too Many Requests", { status: 429, headers: { "retry-after": "7" } }),
    );
    const res = await new StartggHttpTransport(new SecretToken(fakeToken()), {
      fetch: fetchImpl,
    }).execute(request);
    expect(res).toMatchObject({
      status: 429,
      headers: { "retry-after": "7" },
      body: "Too Many Requests",
    });
  });

  it("délai dépassé : erreur 502 en français, sans le jeton", async () => {
    const token = fakeToken();
    const fetchImpl = (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error(`abandon ${token}`))),
      );
    const transport = new StartggHttpTransport(new SecretToken(token), {
      fetch: fetchImpl,
      timeoutMs: 1,
    });
    const error = await transport.execute(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as Error).message).toMatch(/ne répond pas/);
    expect((error as Error).message).not.toContain(token);
  });

  it("panne réseau : message générique, l'erreur d'origine n'est pas reprise", async () => {
    const token = fakeToken();
    const fetchImpl = async () => {
      throw new Error(`ECONNREFUSED Authorization: Bearer ${token}`);
    };
    const error = await new StartggHttpTransport(new SecretToken(token), { fetch: fetchImpl })
      .execute(request)
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe("Connexion à start.gg impossible. Réessaie plus tard.");
  });

  it("corps trop volumineux : refusé", async () => {
    const { fetchImpl } = capture(
      () =>
        new Response("{}", {
          status: 200,
          headers: { "content-length": String(STARTGG_MAX_BODY_BYTES + 1) },
        }),
    );
    await expect(
      new StartggHttpTransport(new SecretToken(fakeToken()), { fetch: fetchImpl }).execute(request),
    ).rejects.toThrow(/trop volumineuse/);
  });

  it("n'a jamais touché le vrai réseau", () => {
    expect(guard.attempts).toEqual([]);
  });
});

describe("jeton start.gg", () => {
  it("lu dans STARTGG_API_TOKEN seulement ; absent ou vide → non configuré", () => {
    expect(loadStartggConfig({}).token).toBeNull();
    expect(loadStartggConfig({ STARTGG_API_TOKEN: "   " }).token).toBeNull();
    const token = fakeToken();
    const config = loadStartggConfig({ STARTGG_API_TOKEN: ` ${token} ` });
    expect(config.token?.reveal()).toBe(token);
  });

  it("jamais visible : JSON, texte, inspection, message d'erreur", async () => {
    const token = fakeToken();
    const config = loadStartggConfig({ STARTGG_API_TOKEN: token });
    const { inspect } = await import("node:util");
    for (const text of [
      JSON.stringify(config),
      String(config.token),
      `${config.token}`,
      inspect(config, { depth: 5, showHidden: true }),
      new Error(`échec ${config.token}`).message,
    ]) {
      expect(text).not.toContain(token);
    }
  });
});
