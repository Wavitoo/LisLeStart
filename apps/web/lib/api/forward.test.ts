import { afterEach, describe, expect, it, vi } from "vitest";

const headerValues = new Map<string, string>();
let outsideRequest = false;
vi.mock("next/headers", () => ({
  headers: async () => {
    if (outsideRequest) throw new Error("hors requête");
    return new Headers([...headerValues]);
  },
}));

const { apiFetch, clientIpOf } = await import("./forward");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  headerValues.clear();
  outsideRequest = false;
});

describe("IP du visiteur", () => {
  it("dernière entrée de X-Forwarded-For (ajoutée par le proxy), puis X-Real-IP, sinon null", () => {
    expect(clientIpOf(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7 " }))).toBe(
      "203.0.113.7",
    );
    expect(clientIpOf(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIpOf(new Headers())).toBeNull();
  });
});

describe("apiFetch", () => {
  const call = async (init?: RequestInit) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await apiFetch("http://api/x", init);
    return fetchMock.mock.calls[0] as [string, RequestInit];
  };

  it("sans WEB_PROXY_SECRET : requête inchangée", async () => {
    headerValues.set("x-forwarded-for", "203.0.113.7");
    const init = { headers: { cookie: "sid=1" }, cache: "no-store" as const };
    expect(await call(init)).toEqual(["http://api/x", init]);
  });

  it("avec le secret : IP du visiteur et secret ajoutés, en-têtes existants gardés", async () => {
    vi.stubEnv("WEB_PROXY_SECRET", "secret-de-relais");
    headerValues.set("x-forwarded-for", "6.6.6.6, 203.0.113.7");
    const [, init] = await call({ headers: { cookie: "sid=1" } });
    expect(init.headers).toEqual({
      cookie: "sid=1",
      "x-seedline-web-secret": "secret-de-relais",
      "x-seedline-client-ip": "203.0.113.7",
    });
  });

  it("pas d'IP connue ou hors requête : rien n'est relayé", async () => {
    vi.stubEnv("WEB_PROXY_SECRET", "secret-de-relais");
    expect((await call())[1]).toEqual({ headers: {} });
    outsideRequest = true;
    expect((await call())[1]).toEqual({ headers: {} });
  });

  it("content-type JSON retiré quand il n'y a pas de corps (refusé par l'API)", async () => {
    const headers = { "content-type": "application/json", cookie: "sid=1" };
    expect((await call({ method: "POST", headers }))[1].headers).toEqual({ cookie: "sid=1" });
    expect((await call({ method: "POST", headers, body: "{}" }))[1].headers).toEqual(headers);
  });
});
