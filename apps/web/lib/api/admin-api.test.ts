import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateTournamentInput } from "@lislestart/shared";
import { createHttpAdminApi, nextEdition, toGames } from "./admin-api";

const TOURNAMENT: CreateTournamentInput = {
  name: "X",
  gameId: "g1",
  startsAt: "2027-01-10T14:00:00.000Z",
  endsAt: "2027-01-10T20:00:00.000Z",
  location: "online",
  visibility: "public",
  description: null,
  rules: null,
  participantMode: "solo",
  teamSize: null,
  registrationMode: "open",
  capacity: 8,
  waitlist: false,
  checkInMinutes: null,
  customFields: [],
  stages: [
    {
      format: "single_elimination",
      startsOn: null,
      settings: { bestOf: 3, finalBestOf: 3, seeding: "auto", stations: "" },
    },
  ],
};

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
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      });
      return new Response(JSON.stringify(body), { status });
    });
  afterEach(() => {
    calls.length = 0;
    vi.unstubAllGlobals();
  });
  const api = createHttpAdminApi("http://api", "sid=x");

  it("création : POST au format de l'API, puis inscription, check-in et champs en PUT", async () => {
    vi.stubGlobal("fetch", respond({ id: "t9", name: "X" }, 201));
    const result = await api.createTournament({
      ...TOURNAMENT,
      registrationMode: "approval",
      checkInMinutes: 30,
      customFields: [{ label: "Pseudo", required: true }],
    });
    expect(result).toEqual({ ok: true, tournament: { id: "t9", name: "X" } });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://api/tournaments",
      "PUT http://api/tournaments/t9/registration-settings",
      "PUT http://api/tournaments/t9/check-in-settings",
      "PUT http://api/tournaments/t9/registration-fields",
    ]);
    expect(calls[0]?.body).not.toHaveProperty("teamSize");
    expect(calls[1]?.body).toEqual({ mode: "validation" });
    expect(calls[2]?.body).toEqual({
      opensAt: "2027-01-10T13:30:00.000Z",
      closesAt: "2027-01-10T14:00:00.000Z",
    });
  });

  it("création : un réglage refusé après coup est signalé, sans faire republier", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "t9", name: "X" }), { status: 201 }))
      .mockResolvedValueOnce(new Response("{}", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await api.createTournament(TOURNAMENT);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      ok: true,
      warning: expect.stringMatching(/le mode d'inscription n'a pas pu être enregistré/),
    });
  });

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
      { tournamentId: "t1", bestOf: 3, correction: null },
    );
    await api.recordResult(
      "m1",
      { outcome: "score", scores: [0, 2] },
      { tournamentId: "t1", bestOf: 3, correction: "litige tranché" },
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

  it("forfait, retard et disqualification : routes du match et de l'équipe", async () => {
    vi.stubGlobal("fetch", respond({}));
    const match = { tournamentId: "t1", bestOf: 1, correction: null };
    await api.recordResult("m1", { outcome: "forfeit", participantId: "p1" }, match);
    await api.recordResult("m1", { outcome: "late", participantId: "p2" }, match);
    const dq = await api.recordResult(
      "m1",
      { outcome: "disqualification", participantId: "p1", reason: "Triche", policy: "void" },
      match,
    );
    expect(calls).toEqual([
      { url: "http://api/matches/m1/forfeit", method: "POST", body: { forfeitingTeamId: "p1" } },
      { url: "http://api/matches/m1/late", method: "POST", body: { teamId: "p2" } },
      {
        url: "http://api/tournaments/t1/teams/p1/disqualify",
        method: "POST",
        body: { scope: "tournament", policy: "void", reason: "Triche" },
      },
    ]);
    expect(dq.ok).toBe(true);
  });

  it("seeding, planning et postes : routes de l'étape, du match et du tournoi", async () => {
    vi.stubGlobal("fetch", respond({}));
    await api.setSeeding("s1", "manual", ["team-b", "team-a"]);
    await api.setSeeding("s1", "auto", ["ignoré"]);
    const schedule = {
      scheduledAt: "2027-01-23T09:00:00.000Z",
      estimatedDurationMinutes: 45,
      stationId: "st1",
    };
    await api.scheduleMatch("m1", schedule);
    await api.createStation("t1", "Table 3");
    expect(calls).toEqual([
      {
        url: "http://api/stages/s1/seeding",
        method: "PUT",
        body: { mode: "MANUAL", order: ["team-b", "team-a"] },
      },
      { url: "http://api/stages/s1/seeding", method: "PUT", body: { mode: "AUTO" } },
      { url: "http://api/matches/m1/schedule", method: "PATCH", body: schedule },
      { url: "http://api/tournaments/t1/stations", method: "POST", body: { name: "Table 3" } },
    ]);
  });

  it("import : fichier multipart pour l'aperçu, puis validation ou abandon", async () => {
    const batch = { canCommit: true, errorCount: 0, summary: { validRows: 2 } };
    vi.stubGlobal("fetch", respond(batch));
    const preview = await api.previewImport("t1", {
      kind: "results",
      stageId: "s1",
      allowCorrections: true,
      fileName: "resultats.csv",
      content: "bracket,round,match,winner\nwinners,1,1,A",
    });
    await api.commitImport("b1", true);
    await api.cancelImport("b1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://api/tournaments/t1/imports?kind=results&stageId=s1&allowCorrections=true",
      "POST http://api/imports/b1/commit",
      "DELETE http://api/imports/b1",
    ]);
    const file = (calls[0]?.body as FormData).get("file") as File;
    expect(file.name).toBe("resultats.csv");
    expect(await file.text()).toContain("winners,1,1,A");
    expect(calls[1]?.body).toEqual({ confirmInvalidation: true });
    expect(preview).toMatchObject({ ok: true, batch });
  });

  it("import : un fichier en erreur ne peut pas être validé", async () => {
    vi.stubGlobal("fetch", respond({ canCommit: false, errorCount: 3, summary: { validRows: 1 } }));
    const preview = await api.previewImport("t1", {
      kind: "participants",
      stageId: null,
      allowCorrections: false,
      fileName: "p.csv",
      content: "name\n",
    });
    expect(calls[0]?.url).toBe("http://api/tournaments/t1/imports?kind=participants");
    expect(preview.ok).toBe(false);
    expect(preview.message).toContain("3 erreur(s)");
  });

  it("litige tranché et annulation d'import : routes métier de l'API", async () => {
    vi.stubGlobal("fetch", respond({}));
    await api.decideDispute("d1", { scores: [2, 1], comment: "Preuve vidéo concluante" }, 3);
    await api.undoImport("i1");
    expect(calls).toEqual([
      {
        url: "http://api/disputes/d1/resolve",
        method: "POST",
        body: {
          decision: "SET_RESULT",
          games: [{ scores: [0, 1] }, { scores: [1, 0] }, { scores: [1, 0] }],
          note: "Preuve vidéo concluante",
        },
      },
      { url: "http://api/imports/i1/revert", method: "POST", body: {} },
    ]);
  });

  it("inscriptions et check-in : routes du tournoi", async () => {
    vi.stubGlobal("fetch", respond({}));
    await api.setRegistrationStatus("t1", "r1", "approved");
    await api.setRegistrationStatus("t1", "r1", "refused");
    await api.setRegistrationStatus("t1", "r1", "waitlisted");
    await api.setRegistrationStatus("t1", "r1", "pending");
    const window = { opensAt: "2027-01-23T09:00:00.000Z", closesAt: "2027-01-23T10:00:00.000Z" };
    expect((await api.setCheckIn("t1", window)).message).toBe("Check-in enregistré.");
    expect((await api.setCheckIn("t1", null)).message).toBe("Check-in désactivé.");
    await api.replaceAbsent("t1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://api/tournaments/t1/registrations/r1/accept",
      "POST http://api/tournaments/t1/registrations/r1/reject",
      "POST http://api/tournaments/t1/registrations/r1/waitlist",
      "POST http://api/tournaments/t1/registrations/r1/reopen",
      "PUT http://api/tournaments/t1/check-in-settings",
      "PUT http://api/tournaments/t1/check-in-settings",
      "POST http://api/tournaments/t1/check-in/process",
    ]);
    expect(calls[4]?.body).toEqual(window);
    expect(calls[5]?.body).toBeNull();
  });

  it("mode et barème de pronostic d'une étape", async () => {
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
    expect(calls).toEqual([
      { url: "http://api/stages/s1/prediction-mode", method: "PUT", body: { mode: "BOTH" } },
      {
        url: "http://api/stages/s1/prediction-scoring",
        method: "PUT",
        body: { winnerPoints: 10, exactScoreBonus: 5, progression: { type: "none" } },
      },
    ]);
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

describe("client HTTP : lectures, erreurs et panne réseau", () => {
  afterEach(() => vi.unstubAllGlobals());
  const api = createHttpAdminApi("http://api", null);
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body === undefined ? "" : JSON.stringify(body), { status })),
    );

  it("lectures : réponse JSON, null sur erreur ou panne", async () => {
    reply(200, [{ id: "g1" }]);
    expect(await api.listGames()).toEqual([{ id: "g1" }]);
    expect(await api.overview()).toEqual([{ id: "g1" }]);
    expect(await api.listTournaments()).toEqual([{ id: "g1" }]);
    expect(await api.tournament("t1")).toEqual([{ id: "g1" }]);
    expect(await api.predictionSettings("t1")).toEqual([{ id: "g1" }]);
    expect(await api.pickem("t1")).toEqual([{ id: "g1" }]);
    expect(await api.disputes()).toEqual([{ id: "g1" }]);
    expect(await api.startgg()).toEqual([{ id: "g1" }]);
    reply(500, {});
    expect(await api.overview()).toBeNull();
    expect(await api.searchStartgg("x")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("réseau"))),
    );
    expect(await api.listGames()).toBeNull();
  });

  it.each([
    [401, {}, /session a expiré/],
    [403, {}, /réservée aux administrateurs/],
    [404, {}, /introuvable/],
    [429, {}, /Trop de requêtes/],
    [
      400,
      { message: ["nom trop court", "date invalide"] },
      /Refusé par le serveur : nom trop court date invalide/,
    ],
    [409, { message: "déjà importé" }, /Refusé par le serveur : déjà importé/],
    [409, {}, /échoué côté serveur/],
    [500, undefined, /échoué côté serveur/],
  ])("écriture refusée (%i) : message compréhensible", async (status, body, message) => {
    reply(status, body);
    const result = await api.createGame("Échecs");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(message);
  });

  it("écriture : message du serveur ou message par défaut ; panne réseau", async () => {
    reply(201, { message: "Créé côté serveur." });
    expect((await api.createGame("Go")).message).toBe("Créé côté serveur.");
    reply(201, {});
    expect((await api.syncStartgg("t1")).message).toBe("Synchronisation lancée.");
    expect((await api.createPickem("t1", { publish: true } as never)).ok).toBe(true);
    expect((await api.cancelPickem("q1", "motif")).ok).toBe(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("réseau"))),
    );
    expect((await api.createGame("Go")).ok).toBe(false);
    expect(
      (
        await api.previewImport("t1", {
          kind: "participants",
          stageId: null,
          allowCorrections: false,
          fileName: "a.json",
          content: "{}",
        })
      ).ok,
    ).toBe(false);
  });

  it("aperçu d'import refusé par l'API : message de l'erreur", async () => {
    reply(413, { message: "Fichier trop lourd" });
    const result = await api.previewImport("t1", {
      kind: "participants",
      stageId: null,
      allowCorrections: false,
      fileName: "a.csv",
      content: "x",
    });
    expect(result).toMatchObject({ ok: false });
  });

  it.each([
    [400, { message: "Nom requis" }, /Le serveur a refusé le tournoi : Nom requis/],
    [
      400,
      {
        message: "Certains champs sont invalides.",
        errors: [{ field: "name", message: "Trop court." }],
      },
      /invalides\. name : Trop court\./,
    ],
    [400, {}, /publication a échoué/],
    [401, {}, /session a expiré/],
    [403, {}, /Seul un administrateur/],
    [429, {}, /Trop de requêtes/],
  ])("création de tournoi refusée (%i)", async (status, body, message) => {
    reply(status, body);
    const result = await api.createTournament(TOURNAMENT);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) });
  });

  it("création de tournoi : identifiant renvoyé ; panne réseau", async () => {
    reply(201, { id: "t9", name: "X" });
    expect(await api.createTournament(TOURNAMENT)).toEqual({
      ok: true,
      tournament: { id: "t9", name: "X" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("réseau"))),
    );
    expect((await api.createTournament(TOURNAMENT)).ok).toBe(false);
  });

  it("start.gg : événement introuvable, résolution refusée, duplication sans identifiant", async () => {
    reply(200, { events: [], selected: null });
    expect((await api.importStartgg("tournament/t")).message).toMatch(/aucun événement/);
    reply(404, {});
    expect((await api.importStartgg("tournament/t")).ok).toBe(false);
    reply(201, null);
    expect(
      await api.duplicateTournament("t1", { name: "a", startsAt: "b", endsAt: "c" }),
    ).toMatchObject({ ok: true });
    reply(200, null);
    expect(await api.searchStartgg("x")).toEqual(null);
  });

  it("réglages : échec du mode, barème non envoyé", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await api.savePredictionSettings({
      stageId: "s1",
      stageName: "S",
      format: "swiss",
      matchMode: false,
      bracketMode: true,
      points: 10,
      exactScoreBonus: 5,
      risingPoints: true,
    });
    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
