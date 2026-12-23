import { afterEach, describe, expect, it, vi } from "vitest";

const headerValues = new Map<string, string>();
const cookieValues = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => new Headers([...headerValues]),
  cookies: async () => ({
    get: (name: string) => (cookieValues.has(name) ? { value: cookieValues.get(name) } : undefined),
  }),
}));

const server = await import("./server");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  headerValues.clear();
  cookieValues.clear();
});

describe("accès à l'API depuis le serveur", () => {
  it("URL : API_URL, puis NEXT_PUBLIC_API_URL, puis localhost", () => {
    vi.stubEnv("API_URL", "http://api:4000");
    expect(server.apiUrl()).toBe("http://api:4000");
    vi.stubEnv("API_URL", "");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://public");
    expect(server.apiUrl()).toBe("http://public");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    expect(server.apiUrl()).toBe("http://localhost:4000");
  });

  it("jamais d'API simulée en production", () => {
    vi.stubEnv("API_MOCK", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect(server.isMockApi()).toBe(false);
  });

  it("IP du visiteur : X-Forwarded-For, puis X-Real-IP, sinon null", async () => {
    headerValues.set("x-forwarded-for", " 203.0.113.7 , 10.0.0.1");
    expect(await server.getRequestContext()).toEqual({ clientIp: "203.0.113.7" });
    headerValues.clear();
    headerValues.set("x-real-ip", "198.51.100.2");
    expect(await server.getRequestContext()).toEqual({ clientIp: "198.51.100.2" });
    headerValues.clear();
    expect(await server.getRequestContext()).toEqual({ clientIp: null });
  });

  it("clients HTTP : la session est relayée, jamais pour la lecture publique", async () => {
    vi.stubEnv("API_MOCK", "false");
    vi.stubEnv("API_URL", "http://api");
    cookieValues.set("sid", "abc");
    const cookies: (string | undefined)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        cookies.push((init?.headers as Record<string, string> | undefined)?.cookie);
        return new Response("[]", { status: 200 });
      }),
    );
    await (await server.getAdminApi()).listTournaments().catch(() => null);
    await (await server.getProfileApi()).profile();
    await (await server.getPredictionsApi()).mine().catch(() => null);
    await (await server.getGroupsApi()).mine().catch(() => null);
    await server
      .getPublicApi()
      .list()
      .catch(() => null);
    expect(cookies.slice(0, 4).every((c) => c?.includes("sid=abc"))).toBe(true);
    expect(cookies.at(-1)).toBeUndefined();
    expect(await server.getSessionId()).toBe("abc");
  });
});
