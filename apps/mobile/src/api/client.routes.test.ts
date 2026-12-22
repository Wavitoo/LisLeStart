import { describe, expect, it, vi } from "vitest";
import { createHttpApi } from "./client";

const ok = (payload: unknown) => async () => new Response(JSON.stringify(payload), { status: 200 });

describe("createHttpApi : toutes les routes", () => {
  it("chaque méthode appelle la bonne URL avec le bon verbe", async () => {
    const calls: [string, string | undefined, unknown][] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
      return new Response(JSON.stringify({}), { status: 200 });
    });
    const api = createHttpApi("http://api", fetchImpl as never);

    await api.predictionFeed();
    await api.me();
    await api.register({
      email: "a@example.test",
      password: "x",
      displayName: "A",
      role: "player",
    });
    await api.logout();
    await api.pickemFeed();
    await api.leaderboard("global");
    await api.myGroups();
    await api.myBadges();

    expect(calls.map(([url, method]) => `${method ?? "GET"} ${url}`)).toEqual([
      "GET http://api/predictions/feed",
      "GET http://api/auth/me",
      "POST http://api/auth/register",
      "POST http://api/auth/logout",
      "GET http://api/pickem/feed",
      "GET http://api/leaderboards?scope=global",
      "GET http://api/me/groups",
      "GET http://api/me/badges",
    ]);
    expect(calls[2]![2]).toMatchObject({ role: "player" });
  });

  it("me : erreur autre que 401 propagée", async () => {
    const api = createHttpApi(
      "http://api",
      (async () => new Response("", { status: 500 })) as never,
    );
    await expect(api.me()).rejects.toMatchObject({ status: 500 });
  });

  it("réponse non JSON sur une route de lecture : erreur lisible", async () => {
    const api = createHttpApi(
      "http://api",
      (async () => new Response("pas du json", { status: 200 })) as never,
    );
    await expect(api.myGroups()).rejects.toBeTruthy();
    const good = createHttpApi("http://api", ok([]) as never);
    await expect(good.myGroups()).resolves.toEqual([]);
  });
});
