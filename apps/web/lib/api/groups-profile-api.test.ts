import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpGroupsApi, createMockGroupsApi } from "./groups-api";
import { createHttpProfileApi } from "./profile-api";

const calls: { url: string; method: string; body: unknown; cookie?: string }[] = [];
const respond = (body: unknown, status = 200) =>
  vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      cookie: (init?.headers as Record<string, string> | undefined)?.cookie,
    });
    return new Response(JSON.stringify(body), { status });
  });

afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
});

describe("client HTTP des groupes d'amis", () => {
  const api = createHttpGroupsApi("http://api", "sid=abc");

  it("mes groupes, création, adhésion et classement du groupe, avec la session", async () => {
    vi.stubGlobal("fetch", respond({ id: "g1", name: "LAN" }));
    await api.mine();
    expect(await api.create("LAN")).toEqual({ ok: true, group: { id: "g1", name: "LAN" } });
    await api.join("K7PM-Q2XD");
    await api.leaderboard("g 1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://api/me/groups",
      "POST http://api/groups",
      "POST http://api/groups/join",
      "GET http://api/leaderboards?scope=group&id=g%201",
    ]);
    expect(calls[2]?.body).toEqual({ code: "K7PM-Q2XD" });
    expect(calls.every((c) => c.cookie === "sid=abc")).toBe(true);
  });

  it("refus : message de l'API ; panne réseau : message générique", async () => {
    vi.stubGlobal("fetch", respond({ message: "Code d'invitation inconnu." }, 404));
    expect(await api.join("XXXX")).toMatchObject({
      ok: false,
      message: "Code d'invitation inconnu.",
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect((await api.create("LAN")).ok).toBe(false);
    await expect(api.mine()).rejects.toMatchObject({ status: null });
  });
});

describe("client HTTP du profil", () => {
  const api = createHttpProfileApi("http://api", "sid=abc");

  it("profil et titre choisi", async () => {
    vi.stubGlobal("fetch", respond({ displayName: "Nova" }));
    expect(await api.profile()).toEqual({ displayName: "Nova" });
    expect(await api.setTitle("b1")).toEqual({ ok: true });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://api/me/profile",
      "PUT http://api/me/title",
    ]);
    expect(calls[1]?.body).toEqual({ badgeId: "b1" });
  });

  it("session expirée, refus motivé, panne : messages en français", async () => {
    vi.stubGlobal("fetch", respond({}, 401));
    expect(await api.profile()).toBeNull();
    expect(await api.setTitle(null)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/session a expiré/),
    });
    vi.stubGlobal("fetch", respond({ message: "Badge pas encore gagné." }, 400));
    expect(await api.setTitle("b9")).toEqual({ ok: false, message: "Badge pas encore gagné." });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect(await api.profile()).toBeNull();
    expect((await api.setTitle("b1")).ok).toBe(false);
  });
});

describe("client HTTP des groupes : cas restants", () => {
  it("sans session, 401, 429, 400 détaillé, 500 masqué, lecture en erreur", async () => {
    const api = createHttpGroupsApi("http://api", null);
    vi.stubGlobal("fetch", respond({}, 401));
    expect(await api.create("LAN")).toMatchObject({
      message: expect.stringMatching(/session a expiré/),
    });
    vi.stubGlobal("fetch", respond({}, 429));
    expect((await api.create("LAN")).ok).toBe(false);
    vi.stubGlobal("fetch", respond({ errors: [{ message: "Nom trop court." }] }, 400));
    expect(await api.create("L")).toMatchObject({ message: "Nom trop court." });
    vi.stubGlobal("fetch", respond({ message: "secret" }, 500));
    expect(JSON.stringify(await api.create("LAN"))).not.toContain("secret");
    await expect(api.leaderboard("g1")).rejects.toMatchObject({ status: 500 });
    expect(calls.every((c) => c.cookie === undefined)).toBe(true);
  });
});

describe("groupes simulés", () => {
  const me = { id: "u-test", displayName: "Testeur", role: "spectator" } as never;

  it("sans session : tout est refusé", async () => {
    const api = createMockGroupsApi(null);
    await expect(api.mine()).rejects.toMatchObject({ status: 401 });
    expect((await api.create("X")).ok).toBe(false);
    expect((await api.join("X")).ok).toBe(false);
  });

  it("création, adhésion par lien, code inconnu, classement réservé aux membres", async () => {
    const api = createMockGroupsApi(me);
    const created = await api.create("  Ma LAN  ");
    expect(created).toMatchObject({ ok: true, group: { name: "Ma LAN", memberCount: 1 } });
    const code = created.ok ? created.group.inviteCode : "";
    const other = createMockGroupsApi({ id: "u-autre", displayName: "Autre" } as never);
    expect(await other.join(`https://exemple.test/groupes?code=${code}`)).toMatchObject({
      ok: true,
      group: { memberCount: 2 },
    });
    expect((await other.join(code)).ok && true).toBe(true); // déjà membre : pas de doublon
    expect((await api.join("ZZZZ-ZZZZ")).ok).toBe(false);
    const id = created.ok ? created.group.id : "";
    expect((await api.leaderboard(id)).participantCount).toBe(2);
    await expect(createMockGroupsApi({ id: "x" } as never).leaderboard(id)).rejects.toMatchObject({
      status: 403,
    });
    await expect(api.leaderboard("inconnu")).rejects.toMatchObject({ status: 404 });
    expect((await api.mine()).some((g) => g.id === id)).toBe(true);
  });
});
