import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { normalizeInviteCode } from "../src/groups/groups.schemas";
import { rankEntries } from "../src/groups/groups.service";
import { createTestApp, type TestApp } from "./support";

let t: TestApp;
const cookies: Record<string, string> = {};

beforeEach(async () => {
  t = await createTestApp();
  for (const name of ["pacome", "mila", "zero", "intrus"]) {
    const user = await t.users.create({
      email: `${name}@example.test`,
      displayName: name,
      passwordHash: "hash-de-test",
      role: "spectator",
    });
    t.groups.names.set(user.id, name);
    cookies[name] = await t.sessions.create(user.id);
  }
});

afterEach(async () => {
  await t.app.close();
});

const call = (who: string | null, method: "GET" | "POST", url: string, payload?: object) =>
  t.app.inject({ method, url, payload, cookies: who ? { sid: cookies[who]! } : {} });

async function createGroup(who = "pacome", name = "LAN du jeudi") {
  const res = await call(who, "POST", "/groups", { name });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; inviteCode: string; memberCount: number; name: string };
}

describe("créer, inviter, rejoindre", () => {
  it("crée un groupe dont le créateur est membre, avec un code à partager", async () => {
    const group = await createGroup();
    expect(group).toMatchObject({ name: "LAN du jeudi", memberCount: 1 });
    expect(group.inviteCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await call("pacome", "GET", "/me/groups")).json()).toEqual([group]);
  });

  it("refuse un nom vide ou trop long, en français et lié au champ", async () => {
    const res = await call("pacome", "POST", "/groups", { name: "x".repeat(41) });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toContain("40 caractères maximum");
    expect((await call("pacome", "POST", "/groups", { name: "  " })).statusCode).toBe(400);
  });

  it("rejoint par code ou par lien, sans tenir compte de la casse, et sans doublon", async () => {
    const { id, inviteCode } = await createGroup();
    const link = `https://seedline.test/groupes?code=${inviteCode.toLowerCase().replace("-", "")}`;
    const joined = await call("mila", "POST", "/groups/join", { code: link });
    expect(joined.statusCode).toBe(200);
    expect(joined.json()).toMatchObject({ id, memberCount: 2 });
    const again = await call("mila", "POST", "/groups/join", { code: inviteCode });
    expect(again.json()).toMatchObject({ id, memberCount: 2 });
  });

  it("répond 400 pour un code mal formé et 404 pour un code inconnu", async () => {
    expect((await call("mila", "POST", "/groups/join", { code: "ABC" })).statusCode).toBe(400);
    expect((await call("mila", "POST", "/groups/join", { code: "ZZZZ-ZZZZ" })).statusCode).toBe(
      404,
    );
  });

  it("exige une session", async () => {
    expect((await call(null, "GET", "/me/groups")).statusCode).toBe(401);
    expect((await call(null, "POST", "/groups", { name: "X" })).statusCode).toBe(401);
  });
});

describe("GET /leaderboards?scope=group", () => {
  it("classe les seuls membres, ex æquo au même rang, avec ma ligne", async () => {
    const { id, inviteCode } = await createGroup();
    await call("mila", "POST", "/groups/join", { code: inviteCode });
    await call("zero", "POST", "/groups/join", { code: inviteCode });
    const [pacome, mila, zero, intrus] = t.users.users.map((u) => u.id);
    t.groups.points.set(pacome!, 90).set(mila!, 120).set(zero!, 90).set(intrus!, 999);

    const res = await call("zero", "GET", `/leaderboards?scope=group&id=${id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      scope: "group",
      title: "LAN du jeudi",
      participantCount: 3,
      nextOffset: null,
      entries: [
        { rank: 1, userId: mila, displayName: "mila", points: 120 },
        { rank: 2, userId: pacome, displayName: "pacome", points: 90 },
        { rank: 2, userId: zero, displayName: "zero", points: 90 },
      ],
      me: { rank: 2, userId: zero, displayName: "zero", points: 90 },
    });
  });

  it("est réservé aux membres : 403 pour un non-membre, 404 pour un groupe inconnu", async () => {
    const { id } = await createGroup();
    expect((await call("intrus", "GET", `/leaderboards?scope=group&id=${id}`)).statusCode).toBe(
      403,
    );
    expect((await call("intrus", "GET", "/leaderboards?scope=group&id=nope")).statusCode).toBe(404);
    expect((await call(null, "GET", `/leaderboards?scope=group&id=${id}`)).statusCode).toBe(401);
  });
});

describe("GET /leaderboards : général et par tournoi", () => {
  it("classe tous les pronostiqueurs du général, sans session, et ajoute ma ligne si connecté", async () => {
    const [pacome, mila] = t.users.users.map((u) => u.id);
    t.groups.points.set(pacome!, 40).set(mila!, 75);

    const anonymous = await call(null, "GET", "/leaderboards?scope=global");
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json()).toMatchObject({
      scope: "global",
      title: "Classement général",
      participantCount: 2,
      me: null,
      entries: [
        { rank: 1, displayName: "mila", points: 75 },
        { rank: 2, displayName: "pacome", points: 40 },
      ],
    });
    const connected = await call("pacome", "GET", "/leaderboards?scope=global");
    expect(connected.json()).toMatchObject({ me: { rank: 2, points: 40 } });
  });

  it("classe un tournoi public ; 404 s'il est inconnu, 400 sans identifiant", async () => {
    const [pacome] = t.users.users.map((u) => u.id);
    t.groups.tournaments.set("t1", { name: "Open d'échecs", points: new Map([[pacome!, 30]]) });

    const res = await call(null, "GET", "/leaderboards?scope=tournament&id=t1");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      scope: "tournament",
      title: "Open d'échecs",
      entries: [{ rank: 1, displayName: "pacome", points: 30 }],
    });
    expect((await call(null, "GET", "/leaderboards?scope=tournament&id=nope")).statusCode).toBe(
      404,
    );
    expect((await call(null, "GET", "/leaderboards?scope=tournament")).statusCode).toBe(400);
    expect((await call(null, "GET", "/leaderboards?scope=saison")).statusCode).toBe(400);
  });

  it("classe une saison, par année (défaut : l'année en cours)", async () => {
    const [pacome, mila] = t.users.users.map((u) => u.id);
    t.groups.seasons.set(
      2027,
      new Map([
        [mila!, 80],
        [pacome!, 20],
      ]),
    );
    const res = await call(null, "GET", "/leaderboards?scope=season&id=2027");
    expect(res.json()).toMatchObject({
      scope: "season",
      title: "Saison 2027",
      entries: [
        { displayName: "mila", points: 80 },
        { displayName: "pacome", points: 20 },
      ],
    });
    expect((await call(null, "GET", "/leaderboards?scope=season&id=abc")).statusCode).toBe(400);
    expect((await call(null, "GET", "/leaderboards?scope=season")).json()).toMatchObject({
      entries: [],
    });
  });

  it("pagine : limit, offset et nextOffset", async () => {
    const ids = t.users.users.map((u) => u.id);
    ids.forEach((id, i) => t.groups.points.set(id, 100 - i * 10));
    const first = (await call(null, "GET", "/leaderboards?scope=global&limit=3")).json();
    expect(first.entries.map((e: { rank: number }) => e.rank)).toEqual([1, 2, 3]);
    expect(first.nextOffset).toBe(3);
    const last = (await call(null, "GET", "/leaderboards?scope=global&limit=3&offset=3")).json();
    expect(last.entries).toHaveLength(1);
    expect(last).toMatchObject({ nextOffset: null, participantCount: 4 });
    expect((await call(null, "GET", "/leaderboards?scope=global&limit=0")).statusCode).toBe(400);
    expect((await call(null, "GET", "/leaderboards?scope=global&offset=-1")).statusCode).toBe(400);
  });
});

describe("règles pures", () => {
  it("normalise le code saisi ou collé", () => {
    expect(normalizeInviteCode(" k7pm q2xd ")).toBe("K7PM-Q2XD");
    expect(normalizeInviteCode("https://x.test/groupes?code=K7PM-Q2XD")).toBe("K7PM-Q2XD");
    expect(normalizeInviteCode("K7PM-Q2X")).toBeNull();
    expect(normalizeInviteCode("O0O0-I1I1")).toBeNull();
  });

  it("garde le haut du classement trié même avec beaucoup d'ex æquo", () => {
    const rows = ["b", "a", "c", "d"].map((n, i) => ({
      userId: n,
      displayName: n,
      points: i < 3 ? 10 : 5,
    }));
    expect(rankEntries(rows).map((e) => [e.displayName, e.rank])).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 1],
      ["d", 4],
    ]);
  });
});
