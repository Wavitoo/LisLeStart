import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpAdminApi, nextEdition, toGames } from "./admin-api";

describe("toGames", () => {
  it("BO1 : le score est celui de l'unique manche", () => {
    expect(toGames([13, 9], 1)).toEqual([{ scores: [13, 9] }]);
  });

  it("BO3 : manches du perdant d'abord, la victoire en dernier", () => {
    expect(toGames([1, 2], 3)).toEqual([
      { scores: [1, 0] },
      { scores: [0, 1] },
      { scores: [0, 1] },
    ]);
    expect(toGames([2, 0], 3)).toEqual([{ scores: [1, 0] }, { scores: [1, 0] }]);
  });
});

it("nextEdition : même durée une semaine plus tard, nom suffixé", () => {
  expect(
    nextEdition({
      name: "Coupe",
      startsAt: "2026-12-13T17:00:00.000Z",
      endsAt: "2026-12-14T17:00:00.000Z",
    }),
  ).toEqual({
    name: "Coupe (copie)",
    startsAt: "2026-12-20T17:00:00.000Z",
    endsAt: "2026-12-21T17:00:00.000Z",
  });
});

describe("routes de l'API réellement appelées", () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const respond = (body: unknown, status = 200) =>
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify(body), { status });
    });
  afterEach(() => {
    calls.length = 0;
    vi.unstubAllGlobals();
  });
  const api = createHttpAdminApi("http://api", "sid=x");

  it("journal d'audit : GET /audit avec filtres et curseur", async () => {
    vi.stubGlobal("fetch", respond([]));
    await api.auditLog({ action: "score.corrected", target: "match:m1", cursor: "a9" });
    expect(calls[0]?.url).toBe(
      "http://api/audit?limit=50&action=score.corrected&target=match%3Am1&cursor=a9",
    );
  });

  it("résultat et correction", async () => {
    vi.stubGlobal("fetch", respond({}));
    await api.recordResult(
      "m1",
      { outcome: "score", scores: [2, 1] },
      { bestOf: 3, correction: null },
    );
    await api.recordResult(
      "m1",
      { outcome: "score", scores: [0, 2] },
      { bestOf: 3, correction: "litige tranché" },
    );
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://api/matches/m1/result",
      "POST http://api/matches/m1/result/correct",
    ]);
    expect(calls[1]?.body).toEqual({
      games: [{ scores: [0, 1] }, { scores: [0, 1] }],
      reason: "litige tranché",
    });
  });

  it("forfait : refusé sans appel tant que l'API ne le gère pas", async () => {
    vi.stubGlobal("fetch", respond({}));
    const result = await api.recordResult(
      "m1",
      { outcome: "forfeit", participantId: "p1" },
      { bestOf: 1, correction: null },
    );
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("mode de pronostic d'une étape", async () => {
    vi.stubGlobal("fetch", respond({}));
    await api.savePredictionSettings({
      stageId: "s1",
      stageName: "Finale",
      format: "single_elimination",
      matchMode: true,
      bracketMode: true,
      points: 10,
      exactScoreBonus: 5,
      risingPoints: false,
    });
    expect(calls[0]).toEqual({
      url: "http://api/stages/s1/prediction-mode",
      method: "PUT",
      body: { mode: "BOTH" },
    });
  });

  it("duplication et modèle", async () => {
    vi.stubGlobal("fetch", respond({ id: "t2" }, 201));
    const edition = { name: "Coupe (copie)", startsAt: "a", endsAt: "b" };
    const result = await api.duplicateTournament("t1", edition);
    await api.saveTemplate("t1", "Modèle");
    expect(result).toMatchObject({ ok: true, id: "t2" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://api/tournaments/t1/duplicate",
      "POST http://api/tournaments/t1/template",
    ]);
    expect(calls[0]?.body).toEqual(edition);
  });

  it("start.gg : recherche, import de l'événement résolu, synchro", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? "GET", body: init?.body });
        const body = url.includes("/search")
          ? {
              results: [
                {
                  reference: "tournament/t",
                  name: "T",
                  startsAt: null,
                  participants: 8,
                  url: null,
                },
              ],
            }
          : url.endsWith("/resolve")
            ? { events: [{ reference: "tournament/t/event/e" }], selected: null }
            : {};
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    expect(await api.searchStartgg("t")).toEqual([
      {
        slug: "tournament/t",
        name: "T",
        startsAt: "",
        entrantCount: 8,
        url: "",
        alreadyImported: false,
      },
    ]);
    await api.importStartgg("tournament/t");
    await api.syncStartgg("t1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://api/connectors/startgg/search?name=t",
      "POST http://api/connectors/startgg/resolve",
      "POST http://api/connectors/startgg/import",
      "POST http://api/tournaments/t1/sync/run",
    ]);
    expect(JSON.parse(String(calls[2]?.body))).toEqual({ reference: "tournament/t/event/e" });
  });
});
