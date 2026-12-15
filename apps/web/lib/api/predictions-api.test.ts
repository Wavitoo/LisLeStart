import type { BracketMatch } from "@lislestart/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPrediction, createHttpPredictionsApi, writeFailure } from "./predictions-api";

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
