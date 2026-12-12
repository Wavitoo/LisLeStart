import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password";
import { createTestApp, type TestApp } from "./support";

const past = new Date(Date.now() - 60_000);
const future = new Date(Date.now() + 3_600_000);

let t: TestApp;
let me: string;
let cookie: string;

beforeEach(async () => {
  t = await createTestApp();
  const passwordHash = await hashPassword("mot de passe de test");
  const user = await t.users.create({
    email: "moi@example.test",
    displayName: "Pacôme",
    passwordHash,
    role: "spectator",
  });
  me = user.id;
  cookie = await t.sessions.create(me);

  const duel = { participantIds: ["hiboux", "brise"] };
  t.predictions.tournaments.set("coupe", {
    isPublic: true,
    matches: [
      { id: "quart1", status: "live", startedAt: past, ...duel },
      { id: "quart2", status: "scheduled", startedAt: past, ...duel },
      { id: "quart3", status: "scheduled", startedAt: future, ...duel },
    ],
  });
  t.predictions.tournaments.set("privee", { isPublic: false, matches: [] });

  for (const matchId of ["quart1", "quart2", "quart3"]) {
    t.predictions.predictions.push(
      { matchId, userId: me, winner: "hiboux", score: "2-1" },
      { matchId, userId: "mila", winner: "hiboux", score: "2-0" },
      { matchId, userId: "inconnu", winner: "brise", score: null },
    );
  }
  t.predictions.names.set("mila", "Mila.K").set(me, "Pacôme");
  t.predictions.groups.push({ name: "LAN du jeudi", members: [me, "mila"] });
});

afterEach(async () => {
  await t.app.close();
});

const get = (url: string, withSession = false) =>
  t.app.inject({ method: "GET", url, cookies: withSession ? { sid: cookie } : {} });

describe("GET /tournaments/:id/predictions/crowd", () => {
  it("donne la répartition des seuls matchs verrouillés, sans session", async () => {
    const res = await get("/tournaments/coupe/predictions/crowd");
    expect(res.statusCode).toBe(200);
    const { matches } = res.json();
    // quart2 est verrouillé par l'heure, même encore « scheduled » ; quart3 reste caché
    expect(matches.map((m: { matchId: string }) => m.matchId)).toEqual(["quart1", "quart2"]);
    expect(matches[0]).toEqual({
      matchId: "quart1",
      predictionCount: 3,
      winners: [
        { participantId: "hiboux", count: 2, percent: 67 },
        { participantId: "brise", count: 1, percent: 33 },
      ],
      scores: [
        { score: [2, 1], count: 1, percent: 50 },
        { score: [2, 0], count: 1, percent: 50 },
      ],
    });
  });

  it("répond 404 pour un tournoi sur invitation ou inconnu", async () => {
    expect((await get("/tournaments/privee/predictions/crowd")).statusCode).toBe(404);
    expect((await get("/tournaments/nope/predictions/crowd")).statusCode).toBe(404);
  });
});

describe("GET /tournaments/:id/predictions/friends", () => {
  it("exige une session", async () => {
    expect((await get("/tournaments/coupe/predictions/friends")).statusCode).toBe(401);
  });

  it("montre mes pronostics et ceux de mes groupes, après verrouillage seulement", async () => {
    const res = await get("/tournaments/coupe/predictions/friends", true);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.groupNames).toEqual(["LAN du jeudi"]);
    expect(body.matches.map((m: { matchId: string }) => m.matchId)).toEqual(["quart1", "quart2"]);
    expect(body.matches[0].predictions).toEqual([
      { userId: me, displayName: "Pacôme", isMe: true, winnerId: "hiboux", score: [2, 1] },
      { userId: "mila", displayName: "Mila.K", isMe: false, winnerId: "hiboux", score: [2, 0] },
    ]);
  });

  it("répond 404 pour un tournoi sur invitation", async () => {
    expect((await get("/tournaments/privee/predictions/friends", true)).statusCode).toBe(404);
  });
});
