import type { CreateTournamentInput } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
// Les vrais clients HTTP du web, branchés sur l'API complète (gardes, validation, Fastify)
import { createHttpAdminApi } from "../../web/lib/api/admin-api";
import { createHttpAuthApi } from "../../web/lib/api/auth-api";
import { createHttpGroupsApi } from "../../web/lib/api/groups-api";
import { createHttpPredictionsApi } from "../../web/lib/api/predictions-api";
import { createHttpProfileApi } from "../../web/lib/api/profile-api";
import { createHttpApi as createMobileApi } from "../../mobile/src/api/client";
import { hashPassword } from "../src/auth/password";
import { createTestApp, type TestApp } from "./support";

interface Call {
  route: string;
  status: number;
  body: string;
}

let t: TestApp;
let cookie: string;
const calls: Call[] = [];

beforeAll(async () => {
  t = await createTestApp();
  const admin = await t.users.create({
    email: "admin.contrat@example.test",
    displayName: "admin_contrat",
    passwordHash: await hashPassword("mot de passe de test"),
    role: "admin",
  });
  cookie = `sid=${await t.sessions.create(admin.id)}`;
  // fetch du serveur Next → app.inject : mêmes en-têtes, même corps, sans réseau
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const request = new Request(input, init);
    const headers = Object.fromEntries(request.headers);
    const payload = init.body == null ? undefined : Buffer.from(await request.arrayBuffer());
    const res = await t.app.inject({
      method: method as "GET",
      url: url.pathname + url.search,
      headers,
      payload,
    });
    calls.push({ route: `${method} ${url.pathname}`, status: res.statusCode, body: res.body });
    const empty = res.statusCode === 204 || res.body === "";
    return new Response(empty ? null : res.body, { status: res.statusCode });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await t.app.close();
});

const TOURNAMENT: CreateTournamentInput = {
  name: "Coupe contrat",
  gameId: "jeu-inconnu",
  startsAt: new Date(Date.now() + 3 * 864e5).toISOString(),
  endsAt: new Date(Date.now() + 4 * 864e5).toISOString(),
  location: "online",
  visibility: "public",
  description: null,
  rules: null,
  participantMode: "solo",
  teamSize: null,
  registrationMode: "approval",
  capacity: 8,
  waitlist: false,
  checkInMinutes: 30,
  customFields: [{ label: "Pseudo", required: true }],
  stages: [
    {
      format: "single_elimination",
      startsOn: null,
      settings: { bestOf: 3, finalBestOf: 5, seeding: "auto", stations: "Table 1" },
    },
  ],
};

/**
 * Refus dus à la forme de la requête, pas aux données : champs invalides (400 avec `errors`),
 * corps ou type de contenu refusé par Fastify (400/415 « FST_… »), route inexistante (404).
 * Les autres statuts (404 d'élément, 409, règle métier, 500 du faux Prisma) prouvent que la
 * requête a passé la validation, ce qui suffit ici.
 */
const shapeErrors = () =>
  calls.filter(
    (c) =>
      c.status === 415 ||
      (c.status === 400 && /"errors"|FST_|Body cannot be empty/.test(c.body)) ||
      (c.status === 404 && /Route .* not found|Cannot (GET|POST|PUT|PATCH|DELETE)/.test(c.body)),
  );

describe("contrat : le filtre détecte bien un refus de forme", () => {
  it("corps invalide et content-type JSON sans corps (bug de la liste d'attente)", async () => {
    calls.length = 0;
    const headers = { cookie, "content-type": "application/json" };
    await fetch("http://api/stages/s1/seeding", { method: "PUT", headers, body: '{"mode":"x"}' });
    await fetch("http://api/tournaments/t1/registrations/r1/waitlist", { method: "POST", headers });
    await fetch("http://api/route-inexistante", { method: "POST", headers, body: "{}" });
    expect(shapeErrors()).toHaveLength(3);
    calls.length = 0;
  });
});

describe("contrat : chaque écriture des clients web et mobile passe la validation de l'API", () => {
  it("back-office, pronostics, groupes, profil et authentification", async () => {
    const admin = createHttpAdminApi("http://api", cookie);
    await admin.createGame("Jeu contrat");
    await admin.addStatistic("g1", {
      key: "kills",
      label: "Kills",
      kind: "NUMBER",
      choices: [],
    });
    await admin.createTournament(TOURNAMENT);
    await admin.duplicateTournament("t1", {
      name: "Copie",
      startsAt: TOURNAMENT.startsAt,
      endsAt: TOURNAMENT.endsAt,
    });
    await admin.saveTemplate("t1", "Modèle");
    for (const status of ["approved", "refused", "waitlisted", "pending"] as const) {
      await admin.setRegistrationStatus("t1", "r1", status);
    }
    await admin.setCheckIn("t1", { opensAt: TOURNAMENT.startsAt, closesAt: TOURNAMENT.endsAt });
    await admin.setCheckIn("t1", null);
    await admin.replaceAbsent("t1");
    await admin.setSeeding("s1", "manual", ["a", "b"]);
    await admin.setSeeding("s1", "auto", []);
    await admin.scheduleMatch("m1", {
      scheduledAt: TOURNAMENT.startsAt,
      estimatedDurationMinutes: 30,
      stationId: null,
    });
    await admin.createStation("t1", "Table 2");
    const match = { tournamentId: "t1", bestOf: 3, correction: null };
    await admin.recordResult("m1", { outcome: "score", scores: [2, 1] }, match);
    await admin.recordResult(
      "m1",
      { outcome: "score", scores: [2, 0] },
      { ...match, correction: "Erreur de saisie" },
    );
    await admin.recordResult("m1", { outcome: "forfeit", participantId: "a" }, match);
    await admin.recordResult("m1", { outcome: "late", participantId: "a" }, match);
    await admin.recordResult(
      "m1",
      { outcome: "disqualification", participantId: "a", reason: "Triche", policy: "keep" },
      match,
    );
    await admin.previewImport("t1", {
      kind: "participants",
      stageId: null,
      allowCorrections: false,
      fileName: "a.csv",
      content: "name\nA",
    });
    await admin.commitImport("b1", true);
    await admin.cancelImport("b1");
    await admin.undoImport("i1");
    await admin.savePredictionSettings({
      stageId: "s1",
      matchMode: true,
      bracketMode: true,
      points: 3,
      exactScoreBonus: 2,
      risingPoints: true,
    } as never);
    await admin.createPickem("t1", {
      template: "yes_no",
      title: "Une prolongation ?",
      stageId: null,
      subject: "overtime",
      points: 5,
      closesAt: null,
      publish: true,
    });
    await admin.cancelPickem("q1", "Donnée manquante");
    await admin.decideDispute("d1", { scores: [2, 1], comment: "Preuve vidéo" }, 3);
    await admin.importStartgg("tournament/contrat");
    await admin.syncStartgg("t1");

    const predictions = createHttpPredictionsApi("http://api", cookie);
    await predictions.predict("m1", { winnerId: "a", score: [2, 1] });
    await predictions.saveBracket("s1", [{ matchId: "m1", winnerTeamId: "a" }]);
    const groups = createHttpGroupsApi("http://api", cookie);
    await groups.create("Les amis");
    await groups.join("K7PM-Q2XD");
    await createHttpProfileApi("http://api", cookie).setTitle("first-win");

    const auth = createHttpAuthApi("http://api");
    await auth.register({
      email: "nouveau@example.test",
      password: "motdepasse-de-test",
      displayName: "nouveau_contrat",
      role: "spectator",
    });
    await auth.login({ email: "nouveau@example.test", password: "motdepasse-de-test" });
    await auth.logout(cookie.slice("sid=".length));

    // App mobile : même vérification, avec son propre client HTTP (le cookie est posé à la main,
    // Android le garde lui-même)
    const mobileFetch: typeof fetch = (input, init) =>
      fetch(input as string, {
        ...init,
        headers: { ...(init?.headers as Record<string, string>), cookie },
      });
    const mobile = createMobileApi("http://api", mobileFetch);
    const ignore = () => undefined;
    await mobile.savePrediction("m1", { winnerId: "a", score: [2, 1] }).catch(ignore);
    await mobile.answerPickem("q1", "yes").catch(ignore);
    await mobile
      .login({ email: "nouveau@example.test", password: "motdepasse-de-test" })
      .catch(ignore);
    await mobile.logout().catch(ignore);

    expect(calls.length).toBeGreaterThan(30);
    expect(calls.map((c) => c.route)).toContain("PUT /pickem/questions/q1/answer");
    expect(shapeErrors()).toEqual([]);
  });
});
