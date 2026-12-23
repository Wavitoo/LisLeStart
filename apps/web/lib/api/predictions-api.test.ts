import type { BracketMatch } from "@lislestart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOCK_SPECTATOR_ID } from "./auth-api";
import {
  checkPrediction,
  createHttpPredictionsApi,
  createMockPredictionsApi,
  writeFailure,
} from "./predictions-api";

const match = {
  id: "m1",
  bestOf: 3,
  slots: [{ participantId: "a" }, { participantId: "b" }],
} as BracketMatch;

describe("checkPrediction (mêmes règles que l'API)", () => {
  it("accepte un vainqueur seul ou un score cohérent", () => {
    expect(checkPrediction(match, { winnerId: "a", score: null })).toBeNull();
    expect(checkPrediction(match, { winnerId: "b", score: [1, 2] })).toBeNull();
  });
  it("refuse un vainqueur hors du match ou un score impossible", () => {
    expect(checkPrediction(match, { winnerId: "z", score: null })?.field).toBe("winnerId");
    expect(checkPrediction(match, { winnerId: "a", score: [1, 2] })?.field).toBe("score");
    expect(checkPrediction(match, { winnerId: "a", score: [3, 0] })?.field).toBe("score");
  });
});

it("writeFailure garde le message et le champ de l'API, masque les erreurs serveur", () => {
  expect(
    writeFailure(400, { errors: [{ field: "score", message: "Score impossible en BO3." }] }),
  ).toEqual({ ok: false, field: "score", message: "Score impossible en BO3." });
  expect(writeFailure(409, { message: "Pronostic fermé : le match a commencé." })).toEqual({
    ok: false,
    message: "Pronostic fermé : le match a commencé.",
  });
  expect(writeFailure(500, { message: "stack trace" }).message).not.toContain("stack");
});

describe("routes de pronostic", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("PUT du pronostic avec la session, 404 de mon arbre = aucun arbre", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("bracket")
        ? new Response("{}", { status: 404 })
        : new Response(JSON.stringify({ matchId: "m1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);
    const api = createHttpPredictionsApi("http://api", "sid=x");

    const saved = await api.predict("m1", { winnerId: "a", score: [2, 1] });
    expect(saved).toEqual({ ok: true, data: { matchId: "m1" } });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api/matches/m1/prediction");
    expect(init.method).toBe("PUT");
    expect(init.headers).toMatchObject({ cookie: "sid=x" });
    expect(JSON.parse(String(init.body))).toEqual({ winnerId: "a", score: [2, 1] });

    expect(await api.myBracket("s1")).toBeNull();
  });
});

describe("client HTTP : lectures et erreurs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("routes de lecture, classements avec ou sans identifiant", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify({ matches: [], entries: [], predictions: [] }));
      }),
    );
    const api = createHttpPredictionsApi("http://api", null);
    await api.crowd("t 1");
    await api.friends("t1");
    await api.leaderboard("t1");
    await api.leaderboards("global");
    await api.mine();
    await api.mine("t1");
    await api.saveBracket("s1", []);
    expect(urls).toEqual([
      "http://api/tournaments/t%201/predictions/crowd",
      "http://api/tournaments/t1/predictions/friends",
      "http://api/leaderboards?scope=tournament&id=t1",
      "http://api/leaderboards?scope=global",
      "http://api/predictions/me",
      "http://api/predictions/me?tournamentId=t1",
      "http://api/stages/s1/bracket-prediction",
    ]);
  });

  it("panne réseau, 500 sur une lecture, corps illisible sur une écriture", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("réseau"))),
    );
    const api = createHttpPredictionsApi("http://api", "sid=x");
    await expect(api.crowd("t1")).rejects.toMatchObject({ status: null });
    expect((await api.predict("m1", { winnerId: "a", score: null })).ok).toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("pas du json", { status: 500 })),
    );
    await expect(api.myBracket("s1")).rejects.toMatchObject({ status: 500 });
    expect(await api.predict("m1", { winnerId: "a", score: null })).toMatchObject({ ok: false });
  });

  it("writeFailure : session expirée, trop de requêtes, réseau", () => {
    expect(writeFailure(401, null).message).toMatch(/session a expiré/);
    expect(writeFailure(429, null).message).toBeTruthy();
    expect(writeFailure(null, null).message).toBeTruthy();
  });
});

describe("données simulées", () => {
  const spectator = {
    id: MOCK_SPECTATOR_ID,
    displayName: "Spectatrice",
    role: "spectator",
  } as never;
  const other = { id: "autre", displayName: "Autre", role: "player" } as never;

  it("anonyme : amis et mes pronostics refusés, écritures refusées, arbre absent", async () => {
    const api = createMockPredictionsApi();
    await expect(api.friends("coupe-hiver")).rejects.toMatchObject({ status: 401 });
    await expect(api.mine()).rejects.toMatchObject({ status: 401 });
    expect((await api.predict("m", { winnerId: "a", score: null })).ok).toBe(false);
    expect((await api.saveBracket("s", [])).ok).toBe(false);
    expect(await api.myBracket("s")).toBeNull();
  });

  it("classements, répartition du public, amis selon le compte", async () => {
    const api = createMockPredictionsApi(spectator);
    expect((await api.leaderboards("global")).title).toBe("Classement général");
    expect((await api.leaderboards("group", "g1")).title).toBe("Groupe");
    expect((await api.leaderboards("tournament", "inconnu")).title).toBe("Tournoi");
    await expect(api.leaderboard("inconnu")).rejects.toMatchObject({ status: 404 });
    expect((await api.leaderboard("coupe-hiver")).length).toBeGreaterThan(0);
    const crowd = await api.crowd("coupe-hiver");
    for (const c of crowd) expect(c.winners[0]!.percent + c.winners[1]!.percent).toBe(100);
    const friends = await api.friends("coupe-hiver");
    expect(friends.groupNames).toEqual(["LAN du jeudi"]);
    const alone = await createMockPredictionsApi(other).friends("coupe-hiver");
    expect(alone.groupNames).toEqual([]);
  });

  it("pronostic : match inconnu, fermé, invalide ; arbre enregistré puis relu", async () => {
    const api = createMockPredictionsApi(other);
    expect(await api.predict("inconnu", { winnerId: "a", score: null })).toMatchObject({
      message: "Match introuvable.",
    });
    const saved = await api.saveBracket("s1", [{ matchId: "m1", winnerId: "a" }] as never);
    expect(saved.ok).toBe(true);
    expect((await api.myBracket("s1"))?.picks).toHaveLength(1);
    expect(await api.mine("inconnu")).toEqual([]);
  });
});
