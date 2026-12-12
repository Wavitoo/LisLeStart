import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password";
import { createTestApp, type TestApp } from "./support";

let t: TestApp;
let sid: string;
let userId: string;

beforeEach(async () => {
  t = await createTestApp();
  const user = await t.users.create({
    email: "fan@example.test",
    displayName: "Fan",
    passwordHash: await hashPassword("mot de passe de test"),
    role: "spectator",
  });
  userId = user.id;
  sid = await t.sessions.create(user.id);
  t.badges.histories.set(userId, {
    predictions: [],
    pickems: [],
    wins: [{ tournamentId: "t1", tournamentName: "Coupe d'automne", at: new Date("2026-11-21") }],
  });
});

afterEach(async () => {
  await t.app.close();
});

const get = (url: string) => t.app.inject({ method: "GET", url, cookies: { sid } });
const putTitle = (payload: Record<string, unknown>) =>
  t.app.inject({ method: "PUT", url: "/me/title", cookies: { sid }, payload });

describe("badges et titres", () => {
  it("sans session : 401", async () => {
    expect((await t.app.inject({ method: "GET", url: "/me/profile" })).statusCode).toBe(401);
  });

  it("le profil liste les badges obtenus et verrouillés", async () => {
    const res = await get("/me/profile");
    expect(res.statusCode).toBe(200);
    const { title, badges } = res.json();
    expect(title).toBeNull();
    expect(badges[0]).toMatchObject({
      id: "top-predictor:t1",
      tournamentName: "Coupe d'automne",
      earnedAt: "2026-11-21T00:00:00.000Z",
    });
    expect(badges.find((b: { id: string }) => b.id === "streak-5")).toMatchObject({
      earnedAt: null,
      progress: 0,
      target: 5,
    });
  });

  it("GET /me/badges ne renvoie que les badges obtenus", async () => {
    const res = await get("/me/badges");
    expect(res.json()).toEqual([
      {
        id: "top-predictor:t1",
        name: "Meilleur pronostiqueur",
        description: "1er d'un tournoi : Coupe d'automne",
        earnedAt: "2026-11-21T00:00:00.000Z",
      },
    ]);
  });

  it("choisit un badge obtenu comme titre, puis le retire", async () => {
    const chosen = await putTitle({ badgeId: "top-predictor:t1" });
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json().title.id).toBe("top-predictor:t1");
    expect((await putTitle({ badgeId: null })).json().title).toBeNull();
  });

  it("refuse un badge pas encore obtenu ou un champ inconnu", async () => {
    const locked = await putTitle({ badgeId: "streak-5" });
    expect(locked.statusCode).toBe(400);
    expect(locked.json().message).toContain("pas encore obtenu");
    expect((await putTitle({ badgeId: null, userId: "autre" })).statusCode).toBe(400);
    expect(t.badges.titles.get(userId)).toBeUndefined();
  });
});
