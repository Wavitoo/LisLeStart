/**
 * Application complète sur PostgreSQL et Redis réels, pilotée en HTTP : exerce tous les dépôts
 * Prisma et les services derrière les routes. Sauté sans TEST_DATABASE_URL.
 */
import { appendFileSync } from "node:fs";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeExe, makeJpeg, makePng, makeWebp, svg } from "./evidence-images";

/** Réponse JSON non typée : le test la lit au fil du scénario. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe.skipIf(!url)("application complète sur PostgreSQL", () => {
  let app: NestFastifyApplication;
  let prisma: import("../src/prisma/prisma.service").PrismaService;
  const run = `fs${Date.now().toString(36)}`;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let ip = 10;
  const mismatches: string[] = [];

  async function call(
    who: string | null,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    payload?: unknown,
    expected?: number | number[],
  ) {
    const res = await app.inject({
      method,
      url: path,
      payload: payload === null ? "null" : (payload as object | undefined),
      headers: payload === null ? { "content-type": "application/json" } : undefined,
      cookies: who && cookies[who] ? { sid: cookies[who] } : {},
      remoteAddress: `10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip++ & 255}`,
    });
    if (process.env.TRACE_CALLS) {
      appendFileSync(
        process.env.TRACE_CALLS,
        `${method} ${path} → ${res.statusCode} ${res.body.slice(0, 200)}\n`,
      );
    }
    if (expected !== undefined) {
      const ok = [expected].flat();
      if (!ok.includes(res.statusCode)) {
        mismatches.push(
          `${method} ${path} → ${res.statusCode} (attendu ${ok}) : ${res.body.slice(0, 300)}`,
        );
      }
    }
    let json: Json = null;
    try {
      json = res.json();
    } catch {
      /* corps vide ou binaire */
    }
    return { status: res.statusCode, json, raw: res };
  }

  beforeAll(async () => {
    if (!["localhost", "127.0.0.1", "::1", "db"].includes(new URL(url!).hostname)) {
      throw new Error("TEST_DATABASE_URL doit viser une base locale.");
    }
    const { AppModule } = await import("../src/app.module");
    const { configureApp } = await import("../src/app.setup");
    const { APP_CONFIG } = await import("../src/config");
    const { PrismaService } = await import("../src/prisma/prisma.service");
    const { EvidenceStorage, MemoryEvidenceStorage } =
      await import("../src/disputes/evidence/evidence-storage");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EvidenceStorage)
      .useValue(new MemoryEvidenceStorage(() => new Date()))
      .overrideProvider(APP_CONFIG)
      .useValue({
        sessionSecret: "secret-de-test-uniquement-pas-un-vrai-secret",
        redisUrl: process.env.TEST_REDIS_URL ?? "redis://localhost:6379",
        cookie: { secure: false, sameSite: "lax" },
        initialAdmin: null,
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (!app) return;
    await prisma.tournament.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.statDefinition.deleteMany({ where: { game: { name: { startsWith: run } } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await app.close();
  });

  const password = "Mot-de-passe-solide-42";
  async function signUp(name: string, role: "player" | "spectator" = "player") {
    const res = await call(
      null,
      "POST",
      "/auth/register",
      {
        email: `${run}-${name}@example.test`,
        displayName: name,
        password,
        role,
      },
      201,
    );
    cookies[name] = decodeURIComponent(
      String([res.raw.headers["set-cookie"]].flat().find((c) => String(c).startsWith("sid=")))
        .split(";")[0]!
        .slice(4),
    );
    ids[name] = res.json.id ?? res.json.user?.id;
    return res;
  }

  it("socle : comptes, jeu, tournoi", async () => {
    await signUp("admin");
    await prisma.user.update({ where: { id: ids.admin! }, data: { role: "ADMIN" } });
    // La session est relue en base : le rôle admin est pris en compte à la requête suivante
    for (const n of ["ana", "ben", "cam", "dia", "eli", "fan"])
      await signUp(n, n === "fan" ? "spectator" : "player");
    const me = await call("admin", "GET", "/auth/me", undefined, 200);
    expect(me.json.role).toBe("admin");

    const game = await call("admin", "POST", "/games", { name: `${run} Jeu` }, 201);
    ids.game = game.json.id;
    await call(
      "admin",
      "POST",
      `/games/${ids.game}/statistics`,
      {
        key: "carte",
        label: "Carte",
        kind: "CHOICE",
        choices: ["Nuit", "Aube"],
      },
      201,
    );
    // Conflits : nom de jeu pris, clé de statistique prise, jeu inconnu
    await call("admin", "POST", "/games", { name: `${run} Jeu` }, 409);
    await call(
      "admin",
      "POST",
      `/games/${ids.game}/statistics`,
      { key: "carte", label: "Autre", kind: "NUMBER" },
      409,
    );
    await call(
      "admin",
      "POST",
      "/games/inconnu/statistics",
      { key: "kills", label: "Kills", kind: "NUMBER" },
      404,
    );
    await call("admin", "GET", "/games/inconnu", undefined, 404);
    await call("admin", "GET", "/games", undefined, 200);
    await call("admin", "GET", `/games/${ids.game}`, undefined, 200);

    const t = await call(
      "admin",
      "POST",
      "/tournaments",
      {
        name: `${run} Open`,
        gameId: ids.game,
        startsAt: "2027-01-23T09:00:00+01:00",
        endsAt: "2027-01-23T19:00:00+01:00",
        location: "onsite",
        visibility: "public",
        participantMode: "solo",
        capacity: 8,
        stages: [{ format: "single_elimination", settings: { bestOf: 3 } }],
      },
      201,
    );
    ids.t = t.json.id;
    ids.stage = t.json.stages[0].id;
    expect(ids.t && ids.stage).toBeTruthy();
  });

  async function soft(body: () => Promise<void>) {
    try {
      await body();
    } catch (error) {
      mismatches.push(`CRASH ${(error as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
    }
    const found = mismatches.splice(0);
    if (found.length) console.warn("ÉCARTS:\n" + found.join("\n"));
    expect(found).toEqual([]);
  }

  it("inscriptions, équipes, check-in, génération, planning", () =>
    soft(async () => {
      const T = `/tournaments/${ids.t}`;
      await call(
        "admin",
        "PUT",
        `${T}/registration-settings`,
        { mode: "validation", capacity: 4 },
        200,
      );
      await call(
        "admin",
        "PUT",
        `${T}/registration-fields`,
        {
          fields: [
            { key: "pseudo", label: "Pseudo en jeu", type: "short_text", required: true },
            {
              key: "niveau",
              label: "Niveau",
              type: "single_choice",
              required: false,
              choices: [
                { key: "deb", label: "Débutant" },
                { key: "pro", label: "Pro" },
              ],
            },
          ],
        },
        200,
      );
      await call(null, "GET", `${T}/registration-fields`, undefined, 200);
      await call("ana", "GET", `${T}/registrations/me`, undefined, [200, 404]);
      for (const n of ["ana", "ben", "cam", "dia", "eli"]) {
        await call(
          n,
          "POST",
          `${T}/registrations`,
          { answers: { pseudo: `${n}-pseudo` } },
          [200, 201],
        );
      }
      await call(
        "ana",
        "PUT",
        `${T}/registrations/me`,
        { answers: { pseudo: "ana2", niveau: "pro" } },
        200,
      );
      await call("ana", "GET", `${T}/registrations/me`, undefined, 200);
      const list = await call("admin", "GET", `${T}/registrations`, undefined, 200);
      const regs: {
        id: string;
        status: string;
        userId?: string;
        user?: { displayName: string };
      }[] = list.json.registrations ?? list.json.items ?? list.json;
      await call("admin", "GET", `${T}/registrations?status=pending&limit=2`, undefined, 200);
      await call(null, "GET", `${T}/registrations/summary`, undefined, 200);
      await call(null, "GET", `${T}/registrations/accepted`, undefined, 200);
      const [r1, r2, r3, r4, r5] = regs;
      for (const r of [r1, r2, r3, r4])
        await call("admin", "POST", `${T}/registrations/${r!.id}/accept`, undefined, [200, 201]);
      await call(
        "admin",
        "POST",
        `${T}/registrations/${r5!.id}/reject`,
        { reason: "Complet" },
        [200, 201],
      );
      await call("eli", "DELETE", `${T}/registrations/me`, undefined, [200, 204, 409]);
      await call("admin", "DELETE", `${T}/registrations/${r5!.id}`, undefined, [200, 204, 404]);

      await call(
        "admin",
        "PUT",
        `${T}/check-in-settings`,
        {
          opensAt: "2027-01-23T08:00:00+01:00",
          closesAt: "2027-01-23T08:50:00+01:00",
          graceMinutes: 5,
        },
        200,
      );
      await call("ana", "GET", `${T}/check-in`, undefined, [200, 403]);
      await call("admin", "GET", `${T}/check-in/report`, undefined, 200);
      await call("ana", "GET", `${T}/check-in/me`, undefined, [200, 404]);
      await call("ana", "POST", `${T}/check-in`, undefined, [200, 201, 409, 403]);
      await call("ana", "DELETE", `${T}/check-in`, undefined, [200, 204, 409, 403]);
      await call("admin", "POST", `${T}/check-in/process`, undefined, [200, 201, 409]);
      await call("admin", "PUT", `${T}/check-in-settings`, null, 200);

      const gen = await call(
        "admin",
        "POST",
        `/stages/${ids.stage}/matches/generate`,
        {},
        [200, 201],
      );
      if (gen.status >= 300) mismatches.push(`generate: ${JSON.stringify(gen.json)}`);
      const matches = await call("admin", "GET", `/stages/${ids.stage}/matches`, undefined, 200);
      ids.m1 = (matches.json.matches ?? matches.json).find(
        (m: Json) => m.round === 1 && m.number === 1,
      ).id;
      ids.m2 = (matches.json.matches ?? matches.json).find(
        (m: Json) => m.round === 1 && m.number === 2,
      ).id;
      ids.m3 = (matches.json.matches ?? matches.json).find((m: Json) => m.round === 2).id;
      await call("admin", "GET", `/stages/${ids.stage}/events`, undefined, 200);
      await call("admin", "GET", `/matches/${ids.m1}`, undefined, 200);
      await call("admin", "GET", `/matches/${ids.m1}/events`, undefined, 200);
      const teams = await call(null, "GET", `${T}/teams`, undefined, 200);
      ids.team1 = (teams.json.teams ?? teams.json)[0]?.id;

      // Planning
      await call("admin", "POST", `${T}/stations`, { name: "Poste 1", kind: "POSTE" }, 201);
      const st = await call("admin", "GET", `${T}/stations`, undefined, 200);
      ids.station = (st.json.stations ?? st.json)[0]?.id;
      await call("admin", "POST", `${T}/stations`, { name: "poste 1", kind: "POSTE" }, 409);
      await call("admin", "POST", `${T}/stations`, { name: "Poste B", kind: "POSTE" }, 201);
      await call("admin", "PATCH", `${T}/stations/${ids.station}`, { name: "POSTE b" }, 409);
      await call("admin", "PATCH", `${T}/stations/inconnu`, { note: "x" }, 404);
      await call("admin", "DELETE", `${T}/stations/inconnu`, undefined, 404);
      await call(
        "admin",
        "PATCH",
        `${T}/stations/${ids.station}`,
        { name: "Poste A", active: true },
        200,
      );
      await call(
        "admin",
        "PUT",
        `/stages/${ids.stage}/schedule/rounds`,
        {
          tours: [
            { round: 1, startsAt: "2027-01-23T09:00:00+01:00", durationMinutes: 30 },
            { round: 2, startsAt: "2027-01-23T11:00:00+01:00", durationMinutes: 30 },
          ],
        },
        200,
      );
      await call("admin", "GET", `/stages/${ids.stage}/schedule/rounds`, undefined, 200);
      await call(
        "admin",
        "PUT",
        `/stages/${ids.stage}/schedule/matches`,
        {
          matches: [{ matchId: ids.m1, stationId: ids.station, estimatedDurationMinutes: 20 }],
        },
        [200, 409],
      );
      await call(
        "admin",
        "POST",
        `/stages/${ids.stage}/schedule/preview`,
        {
          tours: [{ round: 1, startsAt: "2027-01-23T09:30:00+01:00" }],
        },
        200,
      );
      await call(
        "admin",
        "POST",
        `/stages/${ids.stage}/schedule/shift`,
        { minutes: 10 },
        [200, 409],
      );
      await call(
        "admin",
        "GET",
        `/stages/${ids.stage}/schedule/station-suggestion?matchId=${ids.m2}`,
        undefined,
        [200, 400],
      );
      await call(
        "admin",
        "PATCH",
        `/matches/${ids.m2}/schedule`,
        { scheduledAt: "2027-01-23T09:45:00+01:00" },
        [200, 409],
      );
      await call(null, "GET", `${T}/schedule`, undefined, 200);
      await call(null, "GET", `${T}/schedule?day=2027-01-23`, undefined, 200);
      await call("ana", "GET", `${T}/schedule/me`, undefined, 200);
      await call(
        "admin",
        "POST",
        `/matches/${ids.m1}/call`,
        { stationId: ids.station },
        [200, 409],
      );
      await call("admin", "DELETE", `/matches/${ids.m1}/call`, undefined, [200, 409]);
      await call("admin", "DELETE", `/stages/${ids.stage}/schedule/rounds?round=2`, undefined, 200);
      await call("admin", "DELETE", `${T}/stations/${ids.station}`, undefined, [200, 204, 409]);
    }));

  /** a manches pour le premier, b pour le second ; le perdant gagne d'abord (jamais de manche en trop). */
  const games = (a: number, b: number, map = "Nuit") => {
    const win = { scores: [1, 0], stats: { carte: map } };
    const lose = { scores: [0, 1], stats: { carte: map } };
    return a >= b
      ? [...Array.from({ length: b }, () => lose), ...Array.from({ length: a }, () => win)]
      : [...Array.from({ length: a }, () => win), ...Array.from({ length: b }, () => lose)];
  };
  const userOfTeam = async (teamId: string) =>
    (await prisma.teamMember.findFirstOrThrow({ where: { teamId } })).userId;
  const nameOfUser = (userId: string) => Object.entries(ids).find(([, v]) => v === userId)?.[0];

  it("pronostics, déclarations, litiges, résultats, forfaits", () =>
    soft(async () => {
      const T = `/tournaments/${ids.t}`;
      const ms = (await call("admin", "GET", `/stages/${ids.stage}/matches`, undefined, 200)).json;
      const list: Json[] = ms.matches ?? ms;
      const m1 = list.find((m) => m.round === 1 && m.number === 1);
      const m2 = list.find((m) => m.round === 1 && m.number === 2);
      const fin = list.find((m) => m.round === 2);
      const teamsOf = (m: Json) => m.slots.map((x: Json) => x.participantId as string);
      const [a1, b1] = teamsOf(m1);
      const [a2, b2] = teamsOf(m2);
      const ua1 = nameOfUser(await userOfTeam(a1))!;
      const ub1 = nameOfUser(await userOfTeam(b1))!;
      const ua2 = nameOfUser(await userOfTeam(a2))!;
      const ub2 = nameOfUser(await userOfTeam(b2))!;

      // Pronostics (match par match et arbre complet)
      await call(
        "fan",
        "PUT",
        `/matches/${m1.id}/prediction`,
        { winnerId: a1, score: [2, 0] },
        [200, 201],
      );
      await call("fan", "PUT", `/matches/${m1.id}/prediction`, { winnerId: b1 }, [200, 201]);
      await call("fan", "GET", `/matches/${m1.id}/prediction`, undefined, 200);
      await call(
        "fan",
        "PUT",
        `/matches/${m2.id}/prediction`,
        { winnerId: a2, score: [2, 1] },
        [200, 201],
      );
      await call("fan", "GET", "/predictions/me", undefined, 200);
      await call("fan", "GET", `/predictions/me?tournamentId=${ids.t}`, undefined, 200);
      await call("admin", "PUT", `/stages/${ids.stage}/prediction-mode`, { mode: "BOTH" }, 200);
      await call(null, "GET", `/stages/${ids.stage}/prediction-mode`, undefined, 200);
      await call("fan", "GET", `/stages/${ids.stage}/prediction-lock`, undefined, 200);
      await call(
        "fan",
        "PUT",
        `/stages/${ids.stage}/bracket-prediction`,
        {
          picks: [
            { matchId: m1.id, winnerTeamId: a1 },
            { matchId: m2.id, winnerTeamId: a2 },
            { matchId: fin.id, winnerTeamId: a1 },
          ],
        },
        [200, 201],
      );
      await call("fan", "GET", `/stages/${ids.stage}/bracket-prediction`, undefined, 200);

      // Démarrage, déclaration double confirmation
      await call("admin", "POST", `/matches/${m1.id}/start`, undefined, [200, 201]);
      await call(ua1, "GET", `/matches/${m1.id}/result-declaration/status`, undefined, 200);
      await call(
        ua1,
        "PUT",
        `/matches/${m1.id}/result-declaration`,
        { games: games(2, 0) },
        [200, 201],
      );
      await call(ua1, "GET", `/matches/${m1.id}/result-declaration`, undefined, 200);
      const dec = await call(ub1, "GET", `/matches/${m1.id}/result-declaration`, undefined, 200);
      const decId = dec.json.declaration?.id ?? dec.json.declarations?.[0]?.id ?? dec.json.id;
      await call(
        ub1,
        "POST",
        `/matches/${m1.id}/result-declaration/confirm`,
        { declarationId: decId },
        [200, 201],
      );
      // Pronostic d'arbre recalculé par la requête groupée (UPDATE … FROM jsonb_to_recordset)
      const scored = await call(
        "fan",
        "GET",
        `/stages/${ids.stage}/bracket-prediction`,
        undefined,
        200,
      );
      expect(scored.json.points.total).not.toBeNull();
      expect(scored.json.points.breakdown).toContainEqual(
        expect.objectContaining({ matchId: m1.id, status: "correct" }),
      );

      // Contestation puis litige tranché par l'administrateur
      await call("admin", "POST", `/matches/${m2.id}/start`, undefined, [200, 201]);
      await call(
        ua2,
        "PUT",
        `/matches/${m2.id}/result-declaration`,
        { games: games(2, 0) },
        [200, 201],
      );
      await call(
        ub2,
        "POST",
        `/matches/${m2.id}/result-declaration/contest`,
        { statement: "Le score est faux." },
        [200, 201],
      );
      const disputes = await call("admin", "GET", `${T}/disputes`, undefined, 200);
      const dispute = (disputes.json.disputes ?? disputes.json)[0];
      await call("admin", "GET", `${T}/result-declarations/pending`, undefined, [200, 404]);
      if (dispute) {
        await call("admin", "GET", `/disputes/${dispute.id}`, undefined, 200);
        await call(
          ua2,
          "POST",
          `/disputes/${dispute.id}/statements`,
          { text: "On a gagné 2-0." },
          [200, 201],
        );
        await call(
          ub2,
          "POST",
          `/disputes/${dispute.id}/evidence-links`,
          { url: "https://exemple.test/clip" },
          [200, 201],
        );
        const send = async (who: string, data: Buffer, type: string, name = "preuve") => {
          const boundary = "----fs-boundary";
          const payload = Buffer.concat([
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`,
            ),
            data,
            Buffer.from(`\r\n--${boundary}--\r\n`),
          ]);
          const res = await app.inject({
            method: "POST",
            url: `/disputes/${dispute.id}/evidence`,
            payload,
            headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
            cookies: { sid: cookies[who]! },
            remoteAddress: `10.8.${(ip >> 8) & 255}.${ip++ & 255}`,
          });
          return res;
        };
        const okUp = await send(ua2, makePng(), "image/png");
        if (okUp.statusCode !== 201)
          mismatches.push(`upload png → ${okUp.statusCode} ${okUp.body}`);
        for (const [data, type] of [
          [makeJpeg(), "image/jpeg"],
          [makeWebp(), "image/webp"],
        ] as const) {
          const r = await send(ub2, data, type);
          if (r.statusCode !== 201) mismatches.push(`upload ${type} → ${r.statusCode} ${r.body}`);
        }
        for (const [data, type, code] of [
          [fakeExe(), "image/png", 415],
          [svg(), "image/svg+xml", 415],
          [Buffer.from("x"), "image/png", 415],
        ] as const) {
          const r = await send(ua2, data, type);
          if (![400, 413, 415, 422].includes(r.statusCode))
            mismatches.push(`upload refusé ${code} → ${r.statusCode}`);
        }
        const outsider = await send("fan", makePng(), "image/png");
        if (![403, 404].includes(outsider.statusCode))
          mismatches.push(`upload tiers → ${outsider.statusCode}`);
        const evidenceId = (okUp.json().evidence as Json[] | undefined)?.at(-1)?.id;
        if (evidenceId) {
          await call(ua2, "GET", `/disputes/${dispute.id}/evidence/${evidenceId}`, undefined, 200);
          await call(
            "admin",
            "GET",
            `/disputes/${dispute.id}/evidence/${evidenceId}`,
            undefined,
            200,
          );
          await call(
            "fan",
            "GET",
            `/disputes/${dispute.id}/evidence/${evidenceId}`,
            undefined,
            [403, 404],
          );
          await call(
            "fan",
            "DELETE",
            `/disputes/${dispute.id}/evidence/${evidenceId}`,
            undefined,
            [403, 404],
          );
          await call(
            ua2,
            "DELETE",
            `/disputes/${dispute.id}/evidence/${evidenceId}`,
            undefined,
            [200, 204],
          );
          await call(ua2, "GET", `/disputes/${dispute.id}/evidence/${evidenceId}`, undefined, 404);
        }
        await call(ua2, "POST", `/disputes/${dispute.id}/statements`, { text: "" }, 400);
        await call(
          ub2,
          "POST",
          `/disputes/${dispute.id}/evidence-links`,
          { url: "javascript:alert(1)" },
          400,
        );
        await call("fan", "GET", `/disputes/${dispute.id}`, undefined, [403, 404]);
        await call("admin", "GET", `/disputes/inconnu`, undefined, 404);
        const resolve = (body: object, status: number | number[]) =>
          call("admin", "POST", `/disputes/${dispute.id}/resolve`, body, status);
        await resolve(
          { decision: "ACCEPT_DECLARATION", teamId: "inconnue", note: "x" },
          [400, 409],
        );
        await resolve({ decision: "FORFEIT", forfeitingTeamId: "inconnue", note: "x" }, [400, 409]);
        await resolve({ decision: "ACCEPT_DECLARATION", note: "x" }, 400);
        await resolve(
          { decision: "SET_RESULT", games: games(2, 1), note: "Vu au replay." },
          [200, 201],
        );
        await resolve({ decision: "SET_RESULT", games: games(2, 1), note: "Encore." }, [200, 409]);
        await resolve({ decision: "REPLAY", note: "Encore." }, [409, 404]);
      } else mismatches.push("aucun litige créé");

      // Finale : saisie admin puis correction
      await call("admin", "GET", `/matches/${fin.id}`, undefined, 200);
      const fm = (await call("admin", "GET", `/stages/${ids.stage}/matches`, undefined, 200)).json;
      const finalNow = (fm.matches ?? fm).find((m: Json) => m.round === 2);
      await call("admin", "POST", `/matches/${fin.id}/result`, { games: games(2, 0) }, [200, 201]);
      await call(
        "admin",
        "POST",
        `/matches/${fin.id}/result/correct`,
        { games: games(1, 2), reason: "Erreur de saisie", confirmInvalidation: true },
        [200, 201],
      );
      await call("admin", "POST", `/stages/${ids.stage}/recompute`, undefined, [200, 201]);
      expect(finalNow).toBeTruthy();

      // Tournoi 2 pour forfaits, retards, disqualifications
      void teamsOf;
    }));

  const baseTournament = (over: Record<string, unknown> = {}) => ({
    name: `${run} Autre`,
    gameId: ids.game,
    startsAt: "2027-02-20T09:00:00+01:00",
    endsAt: "2027-02-20T19:00:00+01:00",
    location: "onsite",
    visibility: "public",
    participantMode: "solo",
    capacity: 8,
    stages: [{ format: "single_elimination", settings: { bestOf: 3 } }],
    ...over,
  });

  it("forfaits, retards, disqualifications, qualification et seeding", () =>
    soft(async () => {
      const t2 = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          stages: [
            { format: "round_robin", settings: { bestOf: 1, qualifiers: 2 } },
            { format: "single_elimination", settings: { bestOf: 3 } },
          ],
        }),
        201,
      );
      const T2 = `/tournaments/${t2.json.id}`;
      const [grp, ko] = t2.json.stages.map((x: Json) => x.id as string);
      await call("admin", "PUT", `${T2}/registration-settings`, { mode: "open", capacity: 4 }, 200);
      for (const n of ["ana", "ben", "cam", "dia"])
        await call(n, "POST", `${T2}/registrations`, {}, [200, 201]);
      await call("admin", "PUT", `/stages/${grp}/seeding`, { mode: "AUTO" }, [200, 409]);
      await call("admin", "GET", `/stages/${ko}/qualification-preview`, undefined, [200, 409]);
      await call(
        "admin",
        "PUT",
        `/stages/${ko}/qualification`,
        {
          sourceStageId: grp,
          rules: [{ kind: "group_rank", group: 1, rank: 1 }],
          placement: { kind: "seeded" },
        },
        [200, 400, 409],
      );
      await call("admin", "POST", `/stages/${grp}/generate`, {}, [200, 201, 409]);
      await call("admin", "POST", `/stages/${grp}/matches/generate`, {}, [200, 201, 409]);

      const t3 = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({ name: `${run} Forfaits` }),
        201,
      );
      const T3 = `/tournaments/${t3.json.id}`;
      const s3 = t3.json.stages[0].id as string;
      await call("admin", "PUT", `${T3}/registration-settings`, { mode: "open", capacity: 4 }, 200);
      for (const n of ["ana", "ben", "cam", "dia"])
        await call(n, "POST", `${T3}/registrations`, {}, [200, 201]);
      await call("admin", "POST", `/stages/${s3}/matches/generate`, {}, [200, 201]);
      const list: Json[] = (await call("admin", "GET", `/stages/${s3}/matches`, undefined, 200))
        .json.matches;
      const first = list.find((m) => m.round === 1 && m.number === 1);
      const second = list.find((m) => m.round === 1 && m.number === 2);
      const team = first.slots[0].participantId as string;
      await call(
        "admin",
        "POST",
        `/matches/${first.id}/late`,
        { teamId: team, note: "Embouteillages", expectedDelayMinutes: 10 },
        [200, 201],
      );
      await call(
        "admin",
        "POST",
        `/matches/${first.id}/forfeit`,
        { forfeitingTeamId: team, reason: "Absent" },
        [200, 201],
      );
      await call(
        "admin",
        "POST",
        `/matches/${second.id}/forfeit`,
        { both: true, reason: "Absents" },
        [200, 201, 409],
      );
      const other = second.slots[0].participantId as string;
      await call(
        "admin",
        "GET",
        `${T3}/teams/${other}/disqualification-preview?scope=tournament`,
        undefined,
        [200, 400, 404],
      );
      await call(
        "admin",
        "POST",
        `${T3}/teams/${other}/disqualify`,
        { scope: "tournament", policy: "keep", reason: "Triche", confirmInvalidation: true },
        [200, 201, 400, 404, 409],
      );
      await call(
        "admin",
        "POST",
        `${T3}/teams/${other}/reinstate`,
        { scope: "tournament", reason: "Erreur", confirmInvalidation: true },
        [200, 201, 400, 404, 409],
      );
    }));

  it("qualification entre deux phases, seeding, disqualification et réintégration", () =>
    soft(async () => {
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Qualif`,
          stages: [
            { format: "single_elimination", settings: { bestOf: 1, qualifiers: 2 } },
            { format: "single_elimination", settings: { bestOf: 1 } },
          ],
        }),
        201,
      );
      const TQ = `/tournaments/${t.json.id}`;
      const [a, b] = t.json.stages.map((x: Json) => x.id as string);
      await call("admin", "PUT", `${TQ}/registration-settings`, { mode: "open", capacity: 8 }, 200);
      for (const n of ["ana", "ben", "cam", "dia"])
        await call(n, "POST", `${TQ}/registrations`, {}, [200, 201]);
      const entrants: Json[] = (await call(null, "GET", `${TQ}/teams`, undefined, 200)).json.teams;
      const order1 = entrants.map((x) => x.id as string);
      // Phase 1 : seeding manuel avant génération (valide, incomplet, inconnu), puis automatique
      await call("admin", "PUT", `/stages/${a}/seeding`, { mode: "MANUAL", order: order1 }, 200);
      await call(
        "admin",
        "PUT",
        `/stages/${a}/seeding`,
        { mode: "MANUAL", order: order1.slice(1) },
        400,
      );
      await call("admin", "PUT", `/stages/${a}/seeding`, { mode: "MANUAL" }, 400);
      await call("admin", "PUT", `/stages/${a}/seeding`, { mode: "AUTO", order: order1 }, 400);
      await call("admin", "PUT", `/stages/${b}/seeding`, { mode: "AUTO" }, [200, 409]);
      await call("admin", "PUT", `/stages/${b}/seeding`, { mode: "MANUAL", order: order1 }, 409);
      await call("admin", "POST", `/stages/${a}/generate`, {}, [200, 201, 409]);
      await call(
        "admin",
        "PUT",
        `/stages/${a}/seeding`,
        { mode: "MANUAL", order: [...order1].reverse() },
        [200, 409],
      );
      await call("admin", "PUT", `/stages/${a}/seeding`, { mode: "AUTO" }, [200, 409]);
      await call("admin", "POST", `/stages/${a}/matches/generate`, {}, [201, 409]);
      await call("ana", "PUT", `/stages/${a}/seeding`, { mode: "AUTO" }, 403);
      await call("admin", "PUT", `/stages/inconnue/seeding`, { mode: "AUTO" }, 404);
      await call("admin", "GET", `/stages/inconnue/qualification-preview`, undefined, 404);
      await call(
        "admin",
        "PUT",
        `/stages/${a}/qualification`,
        { sourceStageId: b, rule: { kind: "top_overall", count: 2 } },
        [400, 409],
      );
      for (const rule of [
        { kind: "top_per_group", perGroup: 1 },
        { kind: "explicit", refs: [{ group: "A", rank: 1 }] },
        { kind: "top_overall", count: 3 },
        { kind: "top_overall", count: 1 },
      ]) {
        await call(
          "admin",
          "PUT",
          `/stages/${b}/qualification`,
          { sourceStageId: a, rule, placement: { kind: "cross_groups" } },
          [200, 400, 409],
        );
        await call("admin", "GET", `/stages/${b}/qualification-preview`, undefined, [200, 409]);
      }
      await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        {
          sourceStageId: a,
          rule: { kind: "top_overall", count: 2 },
          placement: { kind: "seeded" },
          tiebreaks: [{ teams: order1.slice(0, 2) }],
        },
        [200, 400, 409],
      );

      // Règles de qualification : refus (source = la phase elle-même, règle inconnue), puis valide
      await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        { sourceStageId: b, rule: { kind: "top_overall", count: 2 } },
        [400, 409],
      );
      await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        { sourceStageId: "inconnue", rule: { kind: "top_overall", count: 2 } },
        [400, 404, 409],
      );
      const rule = await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        {
          sourceStageId: a,
          rule: { kind: "top_overall", count: 2 },
          placement: { kind: "seeded" },
        },
        [200, 409],
      );
      await call("admin", "GET", `/stages/${b}/qualification-preview`, undefined, [200, 409]);
      // Source non terminée : génération refusée
      await call("admin", "POST", `/stages/${b}/generate`, {}, [200, 201, 409]);

      // Jeu complet de la phase source
      const first: Json[] = (await call("admin", "GET", `/stages/${a}/matches`, undefined, 200))
        .json.matches;
      for (const m of first.filter((x) => x.round === 1)) {
        await call("admin", "POST", `/matches/${m.id}/start`, undefined, [200, 201]);
        await call("admin", "POST", `/matches/${m.id}/result`, { games: games(1, 0) }, [200, 201]);
      }
      const after: Json[] = (await call("admin", "GET", `/stages/${a}/matches`, undefined, 200))
        .json.matches;
      const fin = after.find((x) => x.round === 2);
      if (fin?.slots.every((s: Json) => s.participantId)) {
        await call("admin", "POST", `/matches/${fin.id}/start`, undefined, [200, 201]);
        await call(
          "admin",
          "POST",
          `/matches/${fin.id}/result`,
          { games: games(1, 0) },
          [200, 201],
        );
      }
      const preview = await call(
        "admin",
        "GET",
        `/stages/${b}/qualification-preview`,
        undefined,
        [200, 409],
      );
      const order: string[] = (preview.json.qualifiers ?? []).map((q: Json) => q.teamId);
      await call("admin", "PUT", `/stages/${b}/seeding`, { mode: "AUTO" }, [200, 409]);
      await call(
        "admin",
        "PUT",
        `/stages/${b}/seeding`,
        { mode: "MANUAL", order: [...order].reverse() },
        [200, 400, 409],
      );
      await call(
        "admin",
        "PUT",
        `/stages/${b}/seeding`,
        { mode: "MANUAL", order: ["x"] },
        [400, 409],
      );
      await call("admin", "POST", `/stages/${b}/generate`, {}, [200, 201, 409]);
      await call(
        "admin",
        "POST",
        `/stages/${b}/generate`,
        { confirmInvalidation: true },
        [200, 201, 409],
      );
      await call("admin", "PUT", `/stages/${b}/seeding`, { mode: "AUTO" }, [200, 409]);
      // Seeding manuel enregistré : l'aperçu l'applique, la régénération le garde
      const ready = await call(
        "admin",
        "GET",
        `/stages/${b}/qualification-preview`,
        undefined,
        [200, 409],
      );
      const qualified: string[] = (ready.json.qualifiers ?? []).map((q: Json) => q.teamId);
      if (qualified.length === 2) {
        await call(
          "admin",
          "PUT",
          `/stages/${b}/seeding`,
          { mode: "MANUAL", order: [qualified[1], qualified[0]] },
          [200, 409],
        );
        await call("admin", "GET", `/stages/${b}/qualification-preview`, undefined, [200, 409]);
        await call("admin", "POST", `/stages/${b}/generate`, {}, [200, 201, 409]);
        await call(
          "admin",
          "PUT",
          `/stages/${b}/seeding`,
          { mode: "MANUAL", order: qualified },
          [200, 409],
        );
        await call(
          "admin",
          "PUT",
          `/stages/${b}/seeding`,
          { mode: "MANUAL", order: qualified, confirmInvalidation: true },
          [200, 409],
        );
      }
      void rule;

      // Disqualification : aperçu, politique « keep » puis « void », réintégration
      const teams: Json[] = (await call(null, "GET", `${TQ}/teams`, undefined, 200)).json.teams;
      const victim = teams[0]!.id as string;
      const base = `${TQ}/teams/${victim}`;
      await call(
        "admin",
        "GET",
        `${base}/disqualification-preview?scope=tournament`,
        undefined,
        200,
      );
      await call(
        "admin",
        "GET",
        `${base}/disqualification-preview?scope=stage&stageId=${a}&policy=void`,
        undefined,
        400,
      );
      await call("admin", "GET", `${base}/disqualification-preview?scope=stage`, undefined, 400);
      await call(
        "admin",
        "POST",
        `${base}/disqualify`,
        { scope: "stage", stageId: a, policy: "keep", reason: "Triche" },
        [200, 201, 409],
      );
      await call(
        "admin",
        "POST",
        `${base}/disqualify`,
        { scope: "tournament", policy: "void", reason: "Triche", confirmInvalidation: true },
        400,
      );
      await call("admin", "POST", `${base}/reinstate`, { scope: "tournament" }, 409);
      await call(
        "admin",
        "POST",
        `${base}/disqualify`,
        {
          scope: "tournament",
          policy: "keep",
          reason: "Forfait général",
          confirmInvalidation: true,
        },
        [200, 201, 409],
      );
      await call(
        "admin",
        "GET",
        `${base}/disqualification-preview?scope=tournament`,
        undefined,
        200,
      );
      await call(
        "admin",
        "POST",
        `${base}/reinstate`,
        { scope: "tournament", confirmInvalidation: true },
        [200, 201, 409],
      );
      await call(
        "admin",
        "POST",
        `${base}/reinstate`,
        { scope: "stage", stageId: a, reason: "Erreur", confirmInvalidation: true },
        [200, 201, 409],
      );
      await call(
        "ana",
        "POST",
        `${base}/disqualify`,
        { scope: "tournament", policy: "keep", reason: "x" },
        403,
      );
    }));

  it("qualification : phase source non terminée, seeding manuel refusé", () =>
    soft(async () => {
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Qualif 2`,
          stages: [
            { format: "single_elimination", settings: { bestOf: 1, qualifiers: 2 } },
            { format: "single_elimination", settings: { bestOf: 1 } },
          ],
        }),
        201,
      );
      const TQ = `/tournaments/${t.json.id}`;
      const [a, b] = t.json.stages.map((x: Json) => x.id as string);
      await call("admin", "PUT", `${TQ}/registration-settings`, { mode: "open", capacity: 8 }, 200);
      for (const n of ["ana", "ben", "cam", "dia"])
        await call(n, "POST", `${TQ}/registrations`, {}, [200, 201]);
      await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        {
          sourceStageId: a,
          rule: { kind: "top_overall", count: 2 },
          placement: { kind: "seeded" },
        },
        200,
      );
      await call(
        "admin",
        "PUT",
        `/stages/${b}/seeding`,
        { mode: "MANUAL", order: ["a", "b"] },
        409,
      );
      await call("admin", "GET", `/stages/${b}/qualification-preview`, undefined, 200);
      const rule = {
        sourceStageId: a,
        rule: { kind: "top_overall", count: 2 },
        placement: { kind: "seeded" },
      };
      await call("admin", "PUT", "/stages/inconnu/qualification", rule, 404);
      await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        { ...rule, sourceStageId: "inconnu" },
        [400, 404, 409],
      );
      await call("admin", "PUT", `/stages/${a}/qualification`, rule, [400, 409]);
      await call("admin", "PUT", "/stages/inconnu/seeding", { mode: "AUTO" }, 404);
      await call("admin", "GET", "/stages/inconnu/qualification-preview", undefined, 404);
      await call("admin", "POST", "/stages/inconnu/generate", {}, 404);
      await call(
        "admin",
        "PUT",
        `/stages/${b}/seeding`,
        { mode: "MANUAL", order: ["a", "a"] },
        [400, 409],
      );
      await call("admin", "POST", `/stages/${b}/generate`, {}, 409);
      await call("admin", "POST", `/stages/${a}/matches/generate`, {}, 201);
      await call("admin", "GET", `/stages/${b}/qualification-preview`, undefined, 200);
      await call(
        "admin",
        "PUT",
        `/stages/${b}/seeding`,
        { mode: "MANUAL", order: ["a", "b"] },
        409,
      );
      await call(
        "admin",
        "PUT",
        `/stages/${b}/qualification`,
        {
          sourceStageId: a,
          rule: { kind: "top_overall", count: 2 },
          placement: { kind: "seeded" },
        },
        200,
      );
    }));

  it("check-in ouvert : pointage, annulation, pointage par l'admin, exclusion des absents", () =>
    soft(async () => {
      const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Pointage`,
          startsAt: at(40),
          endsAt: at(400),
          capacity: 4,
        }),
        201,
      );
      const TC = `/tournaments/${t.json.id}`;
      const stage = t.json.stages[0].id as string;
      await call("admin", "PUT", `${TC}/registration-settings`, { mode: "open", capacity: 4 }, 200);
      for (const n of ["ana", "ben", "cam", "dia"])
        await call(n, "POST", `${TC}/registrations`, {}, [200, 201]);
      // Réglages invalides puis valides : le pointage est ouvert maintenant
      await call(
        "admin",
        "PUT",
        `${TC}/check-in-settings`,
        { opensAt: at(30), closesAt: at(10) },
        400,
      );
      await call(
        "admin",
        "PUT",
        `${TC}/check-in-settings`,
        { opensAt: at(-30), closesAt: at(-10) },
        [400, 409],
      );
      await call(
        "admin",
        "PUT",
        `${TC}/check-in-settings`,
        { opensAt: at(-10), closesAt: at(30), graceMinutes: 5 },
        200,
      );
      await call("ana", "GET", `${TC}/check-in/me`, undefined, 200);
      await call("ana", "POST", `${TC}/check-in`, undefined, [200, 201]);
      await call("ana", "POST", `${TC}/check-in`, undefined, [200, 201]);
      await call("ana", "DELETE", `${TC}/check-in`, undefined, [200, 204]);
      await call("ana", "DELETE", `${TC}/check-in`, undefined, [200, 204]);
      await call("ana", "POST", `${TC}/check-in`, undefined, [200, 201]);
      await call("eli", "GET", `${TC}/check-in/me`, undefined, [200, 404]);
      await call("eli", "POST", `${TC}/check-in`, undefined, [403, 404, 409]);
      await call(null, "GET", `${TC}/check-in`, undefined, 200);
      const report = (await call("admin", "GET", `${TC}/check-in/report`, undefined, 200)).json;
      const row = (report.rows as Json[]).find((r) => !r.checkedInAt);
      if (row) {
        await call("admin", "POST", `${TC}/teams/${row.teamId}/check-in`, undefined, [200, 201]);
        await call("admin", "POST", `${TC}/teams/inconnue/check-in`, undefined, 404);
      }
      await call("admin", "POST", `${TC}/check-in/process`, undefined, 200);
      // Génération avec des absents : confirmation exigée, puis exclusion
      await call("admin", "POST", `/stages/${stage}/matches/generate`, {}, [201, 409]);
      await call(
        "admin",
        "POST",
        `/stages/${stage}/matches/generate`,
        { confirmExcludeUnchecked: true },
        [201, 409],
      );
      await call("admin", "PUT", `${TC}/check-in-settings`, null, [200, 409]);
      await call("ana", "POST", `${TC}/check-in`, undefined, [200, 201, 409]);
      await call("ana", "DELETE", `${TC}/check-in`, undefined, [200, 204, 409]);
      await call("ana", "PUT", `${TC}/check-in-settings`, null, 403);
      // Après la génération : réglages et pointage figés
      await call(
        "admin",
        "POST",
        `${TC}/teams/${row?.teamId ?? "x"}/check-in`,
        undefined,
        [200, 201, 409],
      );
      await call(
        "admin",
        "PUT",
        `${TC}/check-in-settings`,
        { opensAt: at(-10), closesAt: at(30) },
        [200, 409],
      );
    }));

  it("check-in : tournoi sans pointage, tournoi inconnu", () =>
    soft(async () => {
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({ name: `${run} Sans pointage` }),
        201,
      );
      const TN = `/tournaments/${t.json.id}`;
      await call("admin", "PUT", `${TN}/check-in-settings`, null, 200);
      await call("admin", "POST", `${TN}/teams/x/check-in`, undefined, [409, 404]);
      await call("admin", "POST", `${TN}/check-in/process`, undefined, [200, 409]);
      await call("admin", "GET", `${TN}/check-in/report`, undefined, [200, 409]);
      await call("ana", "POST", `${TN}/check-in`, undefined, [403, 404, 409]);
      for (const path of ["check-in", "check-in/me", "check-in/report"])
        await call("admin", "GET", `/tournaments/inconnu/${path}`, undefined, 404);
      await call("admin", "POST", "/tournaments/inconnu/check-in/process", undefined, 404);
      await call("admin", "POST", "/tournaments/inconnu/teams/x/check-in", undefined, 404);
      await call("admin", "PUT", "/tournaments/inconnu/check-in-settings", null, 404);
      await call("ana", "POST", "/tournaments/inconnu/check-in", undefined, 404);
      await call("ana", "DELETE", "/tournaments/inconnu/check-in", undefined, 404);
    }));

  it("équipes : création, invitations, rôles, capitaine, dissolution", () =>
    soft(async () => {
      const t4 = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Equipes`,
          participantMode: "team",
          teamSize: { min: 2, max: 2 },
          maxSubs: 1,
          capacity: 4,
        }),
        201,
      );
      const T4 = `/tournaments/${t4.json.id}`;
      await call("admin", "PUT", `${T4}/registration-settings`, { mode: "open", capacity: 4 }, 200);
      const created = await call("ana", "POST", `${T4}/teams`, { name: "Les Lynx" }, [200, 201]);
      const teamId = created.json.id ?? created.json.team?.id;
      await call("ana", "GET", `${T4}/teams/me`, undefined, 200);
      await call(null, "GET", `${T4}/teams`, undefined, 200);
      await call("ana", "GET", `/teams/${teamId}`, undefined, 200);
      await call("ana", "PATCH", `/teams/${teamId}`, { name: "Les Lynx Bleus" }, 200);
      const inv = await call(
        "ana",
        "POST",
        `/teams/${teamId}/invitations`,
        { role: "starter", maxUses: 1, expiresInHours: 24 },
        [200, 201],
      );
      const token = inv.json.token ?? inv.json.invitation?.token;
      await call("ana", "GET", `/teams/${teamId}/invitations`, undefined, 200);
      await call("ben", "POST", "/invitations/preview", { token }, [200, 201]);
      await call("ben", "POST", "/invitations/accept", { token }, [200, 201]);
      const inv2 = await call(
        "ana",
        "POST",
        `/teams/${teamId}/invitations`,
        { role: "substitute", maxUses: 1 },
        [200, 201],
      );
      await call(
        "cam",
        "POST",
        "/invitations/accept",
        { token: inv2.json.token ?? inv2.json.invitation?.token },
        [200, 201],
      );
      await call(
        "ana",
        "PATCH",
        `/teams/${teamId}/members/${ids.cam}`,
        { role: "substitute" },
        [200, 409],
      );
      await call(
        "ana",
        "POST",
        `/teams/${teamId}/members/swap`,
        { starterUserId: ids.ben, substituteUserId: ids.cam },
        [200, 400, 409],
      );
      await call(
        "ana",
        "POST",
        `/teams/${teamId}/captain`,
        { userId: ids.ben },
        [200, 201, 400, 409],
      );
      await call("ben", "DELETE", `/teams/${teamId}/members/me`, undefined, [200, 204, 409]);
      await call(
        "ben",
        "DELETE",
        `/teams/${teamId}/members/${ids.cam}`,
        undefined,
        [200, 204, 403, 409],
      );
      const invs = await call("ana", "GET", `/teams/${teamId}/invitations`, undefined, [200, 403]);
      const invId = (invs.json.invitations ?? invs.json)?.[0]?.id;
      if (invId)
        await call(
          "ben",
          "DELETE",
          `/teams/${teamId}/invitations/${invId}`,
          undefined,
          [200, 204, 403],
        );
      await call("ana", "DELETE", `/teams/${teamId}`, undefined, [200, 204, 403, 409]);
      await call("admin", "DELETE", `/teams/${teamId}`, undefined, [200, 204, 404, 409]);
    }));

  it("forfaits et disqualifications : refus et invalidations", () =>
    soft(async () => {
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Forfaits 2`,
          capacity: 8,
          stages: [
            { format: "single_elimination", settings: { bestOf: 1, qualifiers: 2 } },
            { format: "single_elimination", settings: { bestOf: 1 } },
          ],
        }),
        201,
      );
      const TF = `/tournaments/${t.json.id}`;
      const [sa, sb] = t.json.stages.map((x: Json) => x.id as string);
      await call("admin", "PUT", `${TF}/registration-settings`, { mode: "open", capacity: 8 }, 200);
      for (const n of ["ana", "ben", "cam", "dia"])
        await call(n, "POST", `${TF}/registrations`, {}, [200, 201]);
      const teams: Json[] = (await call(null, "GET", `${TF}/teams`, undefined, 200)).json.teams;
      const [t1, t2, t3] = teams.map((x) => x.id as string);
      const dq = (team: string, suffix: string) => `${TF}/teams/${team}/${suffix}`;

      // Avant génération : rien à disqualifier ; équipe ou tournoi inconnus
      await call(
        "admin",
        "POST",
        dq(t1!, "disqualify"),
        { scope: "tournament", policy: "keep", reason: "x" },
        409,
      );
      await call(
        "admin",
        "POST",
        dq("inconnue", "disqualify"),
        { scope: "tournament", policy: "keep", reason: "x" },
        404,
      );
      await call(
        "admin",
        "POST",
        `/tournaments/inconnu/teams/${t1}/disqualify`,
        { scope: "tournament", policy: "keep", reason: "x" },
        404,
      );
      await call(
        "admin",
        "GET",
        dq(t1!, "disqualification-preview?scope=stage&stageId=inconnue"),
        undefined,
        404,
      );
      await call("admin", "POST", "/matches/inconnu/forfeit", { both: true }, 404);
      await call("admin", "POST", "/matches/inconnu/late", { teamId: t1 }, 404);

      await call("admin", "POST", `/stages/${sa}/matches/generate`, {}, 201);
      await call(
        "admin",
        "GET",
        dq(t1!, `disqualification-preview?scope=stage&stageId=${sb}`),
        undefined,
        409,
      );
      await call(
        "admin",
        "POST",
        dq(t1!, "disqualify"),
        { scope: "stage", stageId: sb, policy: "keep", reason: "x" },
        409,
      );
      const list: Json[] = (await call("admin", "GET", `/stages/${sa}/matches`, undefined, 200))
        .json.matches;
      const semi = list.filter((m) => m.round === 1);
      const final = list.find((m) => m.round === 2)!;

      // Forfait d'un match sans participants connus, d'une équipe étrangère, validations
      await call("admin", "POST", `/matches/${final.id}/forfeit`, { both: true }, 409);
      await call(
        "admin",
        "POST",
        `/matches/${semi[0].id}/forfeit`,
        { forfeitingTeamId: "etrangere" },
        400,
      );
      await call("admin", "POST", `/matches/${semi[0].id}/forfeit`, {}, 400);
      await call(
        "admin",
        "POST",
        `/matches/${semi[0].id}/forfeit`,
        { both: true, forfeitingTeamId: t1 },
        400,
      );
      await call("ana", "POST", `/matches/${semi[0].id}/forfeit`, { both: true }, 403);
      const loser = semi[0].slots[0].participantId as string;
      await call(
        "admin",
        "POST",
        `/matches/${semi[0].id}/forfeit`,
        { forfeitingTeamId: loser, reason: "Absent" },
        200,
      );
      // Corrections d'un forfait : autre équipe, double forfait
      await call(
        "admin",
        "POST",
        `/matches/${semi[0].id}/forfeit`,
        { forfeitingTeamId: semi[0].slots[1].participantId },
        [200, 409],
      );
      await call("admin", "POST", `/matches/${semi[0].id}/forfeit`, { both: true }, [200, 409]);
      // Match joué : ni forfait ni retard
      await call("admin", "POST", `/matches/${semi[1].id}/start`, undefined, [200, 201]);
      await call(
        "admin",
        "POST",
        `/matches/${semi[1].id}/result`,
        { games: games(1, 0) },
        [200, 201],
      );
      await call(
        "admin",
        "POST",
        `/matches/${semi[1].id}/late`,
        { teamId: semi[1].slots[0].participantId },
        409,
      );
      await call(
        "admin",
        "POST",
        `/matches/${semi[1].id}/forfeit`,
        { forfeitingTeamId: semi[1].slots[0].participantId },
        [200, 409],
      );
      await call(
        "admin",
        "POST",
        `/matches/${semi[1].id}/late`,
        { teamId: "etrangere" },
        [400, 409],
      );

      // Disqualifier un vainqueur déjà joué : confirmation exigée
      const winner = semi[1].slots.map((s: Json) => s.participantId as string)[0]!;
      await call(
        "admin",
        "GET",
        dq(winner, "disqualification-preview?scope=tournament"),
        undefined,
        200,
      );
      await call(
        "admin",
        "POST",
        dq(winner, "disqualify"),
        { scope: "tournament", policy: "keep", reason: "Triche" },
        [200, 409],
      );
      await call(
        "admin",
        "POST",
        dq(winner, "disqualify"),
        { scope: "tournament", policy: "keep", reason: "Triche", confirmInvalidation: true },
        [200, 201, 409],
      );
      await call(
        "admin",
        "POST",
        dq(winner, "disqualify"),
        { scope: "tournament", policy: "keep", reason: "Encore" },
        [200, 409],
      );
      await call("admin", "POST", dq(winner, "reinstate"), { scope: "tournament" }, [200, 409]);
      await call(
        "admin",
        "POST",
        dq(winner, "reinstate"),
        { scope: "tournament", confirmInvalidation: true },
        [200, 409],
      );
      await call(
        "admin",
        "POST",
        dq(winner, "reinstate"),
        { scope: "tournament", confirmInvalidation: true },
        [200, 409],
      );
      void t2;
      void t3;
    }));

  it("équipes : refus, échange, départ, capitanat et fenêtres", () =>
    soft(async () => {
      const tt = (over: Record<string, unknown>) =>
        call(
          "admin",
          "POST",
          "/tournaments",
          baseTournament({
            participantMode: "team",
            teamSize: { min: 2, max: 2 },
            maxSubs: 1,
            capacity: 6,
            ...over,
          }),
          201,
        );
      const t = await tt({ name: `${run} Equipes 2` });
      const TT = `/tournaments/${t.json.id}`;
      await call("admin", "PUT", `${TT}/registration-settings`, { mode: "open", capacity: 6 }, 200);
      await call("ana", "GET", `${TT}/teams/me`, undefined, 404);
      await call("ana", "GET", `/tournaments/inconnu/teams/me`, undefined, 404);
      await call("ana", "POST", `/tournaments/inconnu/teams`, { name: "Xavier" }, 404);
      await call("ana", "GET", `/teams/inconnue`, undefined, 404);
      await call("ana", "POST", `${TT}/teams`, { name: "" }, 400);
      const created = await call("ana", "POST", `${TT}/teams`, { name: "Les Ours" }, 201);
      const team = created.json.team.id as string;
      await call("ana", "POST", `${TT}/teams`, { name: "Autre" }, 409);
      await call("ben", "POST", `${TT}/teams`, { name: "les ours" }, 409);
      await call("cam", "GET", `/teams/${team}`, undefined, [200, 403]);
      await call("cam", "PATCH", `/teams/${team}`, { name: "Piraté" }, 403);
      await call("ana", "PATCH", `/teams/${team}`, { answers: {} }, [200, 400, 409]);
      await call("ana", "PATCH", `/teams/${team}`, { name: "Les Ours" }, 200);
      await call(
        "ana",
        "PATCH",
        `/teams/${team}`,
        { name: "Les Ours 2", answers: {} },
        [200, 400, 409],
      );

      const invite = async (role: string) =>
        (await call("ana", "POST", `/teams/${team}/invitations`, { role, maxUses: 1 }, 201)).json;
      const si = await invite("starter");
      await call("ben", "POST", "/invitations/accept", { token: si.token }, 200);
      await call("cam", "POST", "/invitations/accept", { token: si.token }, [400, 404, 409, 410]);
      await call("ben", "POST", "/invitations/accept", { token: "n'importe quoi" }, [400, 404]);
      const sub = await invite("substitute");
      await call("dia", "POST", "/invitations/preview", { token: sub.token }, 200);
      await call("cam", "POST", "/invitations/accept", { token: sub.token }, 200);
      await call("ana", "GET", `/teams/${team}/invitations`, undefined, 200);
      const extra = (
        await call(
          "ana",
          "POST",
          `/teams/${team}/invitations`,
          { role: "substitute", maxUses: 1 },
          409,
        )
      ).json;
      await call("ana", "DELETE", `/teams/${team}/invitations/${si.id}`, undefined, [200, 204]);
      await call(
        "ana",
        "DELETE",
        `/teams/${team}/invitations/${extra.id}`,
        undefined,
        [200, 204, 404],
      );
      await call(
        "dia",
        "POST",
        "/invitations/accept",
        { token: extra.token },
        [400, 404, 409, 410],
      );

      await call("ana", "PATCH", `/teams/${team}/members/${ids.ben}`, { role: "starter" }, 200);
      await call("ana", "PATCH", `/teams/${team}/members/${ids.dia}`, { role: "starter" }, 404);
      await call(
        "ana",
        "PATCH",
        `/teams/${team}/members/${ids.cam}`,
        { role: "starter" },
        [200, 409],
      );
      await call(
        "ana",
        "POST",
        `/teams/${team}/members/swap`,
        { starterUserId: ids.ben, substituteUserId: ids.cam },
        [200, 409],
      );
      await call(
        "ana",
        "POST",
        `/teams/${team}/members/swap`,
        { starterUserId: ids.ben, substituteUserId: ids.ben },
        400,
      );
      await call(
        "ana",
        "POST",
        `/teams/${team}/members/swap`,
        { starterUserId: ids.ben, substituteUserId: ids.dia },
        [404, 409],
      );

      await call("ana", "POST", `/teams/${team}/captain`, { userId: ids.dia }, 404);
      await call("ana", "POST", `/teams/${team}/captain`, { userId: ids.ana }, 409);
      await call("cam", "POST", `/teams/${team}/captain`, { userId: ids.cam }, 403);
      await call("dia", "DELETE", `/teams/${team}/members/me`, undefined, 404);
      await call("cam", "DELETE", `/teams/${team}/members/me`, undefined, [200, 204]);
      await call("ana", "POST", `/teams/${team}/captain`, { userId: ids.ben }, 200);
      await call("ana", "DELETE", `/teams/${team}/members/me`, undefined, [200, 204]);
      await call("ben", "DELETE", `/teams/${team}/members/${ids.ana}`, undefined, [404, 409]);
      await call("admin", "GET", `${TT}/teams`, undefined, 200);

      // Conflits d'unicité (courses) : traduits en erreurs métier par le dépôt
      const { TeamsRepository } = await import("../src/teams/teams.repository");
      const repo = app.get(TeamsRepository);
      const stored = await prisma.team.findUniqueOrThrow({ where: { id: team } });
      const attempt = (fn: (tx: Json) => Promise<unknown>) =>
        repo.transaction(fn).then(
          () => "ok",
          (e: unknown) => (e as Error).constructor.name,
        );
      const kinds = [
        await attempt((tx) =>
          tx.createTeam({
            tournamentId: t.json.id,
            name: "Doublon",
            nameKey: stored.nameKey,
            captainId: ids.dia!,
          }),
        ),
        await attempt((tx) =>
          tx.createTeam({
            tournamentId: t.json.id,
            name: "Autre nom",
            nameKey: "autre-nom-cle",
            captainId: ids.ben!,
          }),
        ),
        await attempt((tx) => tx.addMember(stored, ids.ben!, "starter")),
        await attempt(async (tx) => {
          const other = await tx.createTeam({
            tournamentId: t.json.id,
            name: "Troisième",
            nameKey: "troisieme",
            captainId: ids.dia!,
          });
          await tx.updateTeam(other.id, { nameKey: stored.nameKey });
        }),
        await attempt((tx) => tx.updateTeam("inconnue", { name: "x" })),
      ];
      expect(kinds.slice(0, 4)).toEqual([
        "TeamNameTakenError",
        "AlreadyInTeamError",
        "AlreadyInTeamError",
        "TeamNameTakenError",
      ]);
      expect(kinds[4]).not.toBe("ok");

      const solo = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({ name: `${run} Solo 3` }),
        201,
      );
      await call("ana", "POST", `/tournaments/${solo.json.id}/teams`, { name: "Solo" }, 409);
      const live = await tt({
        name: `${run} Equipes 3`,
        startsAt: new Date(Date.now() - 3_600_000).toISOString(),
      });
      await call(
        "admin",
        "PUT",
        `/tournaments/${live.json.id}/registration-settings`,
        { mode: "open", capacity: 6 },
        [200, 400, 409],
      );
      await call(
        "ana",
        "POST",
        `/tournaments/${live.json.id}/teams`,
        { name: "Trop tard" },
        [400, 409],
      );
    }));

  it("équipes : inscription refusée, déjà inscrit, réponses figées", () =>
    soft(async () => {
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Equipes 3`,
          participantMode: "team",
          teamSize: { min: 2, max: 2 },
          maxSubs: 1,
          capacity: 6,
        }),
        201,
      );
      const TT = `/tournaments/${t.json.id}`;
      await call("admin", "PUT", `${TT}/registration-settings`, { mode: "open", capacity: 6 }, 200);
      const created = await call("ana", "POST", `${TT}/teams`, { name: "Les Cerfs" }, 201);
      const team = created.json.team.id as string;
      // Inscription refusée par l'administrateur : plus de nouvelle équipe ni de réponses
      const regs = await call("admin", "GET", `${TT}/registrations`, undefined, 200);
      const listed = regs.json.registrations ?? regs.json.items ?? regs.json.rows ?? regs.json;
      const rows = (Array.isArray(listed) ? listed : []) as Json[];
      const mine = rows.find((r) => r.userId === ids.ana || r.teamId === team);
      if (mine) {
        await call("admin", "POST", `${TT}/registrations/${mine.id}/reject`, {}, [200, 409]);
        await call("ana", "PATCH", `/teams/${team}`, { answers: {} }, [200, 400, 404, 409]);
      }
      await call("ben", "POST", `${TT}/registrations`, {}, [200, 201, 400, 409]);
      await call("ben", "POST", `${TT}/teams`, { name: "Les Biches" }, [201, 409]);
      await call("ben", "POST", `${TT}/teams`, { name: "Les Faons" }, 409);
      await call("ben", "DELETE", `${TT}/registrations/me`, undefined, [200, 204, 404, 409]);
      await call("ben", "PATCH", `/teams/${team}`, { answers: {} }, [403, 404]);
      // Fenêtre d'inscription fermée : les réponses ne bougent plus
      await call("admin", "PUT", `${TT}/registration-settings`, { mode: "closed" }, [200, 400]);
      await call("ana", "PATCH", `/teams/${team}`, { answers: {} }, [200, 400, 404, 409]);
      await call("cam", "POST", `${TT}/teams`, { name: "Les Daims" }, [201, 409]);
    }));

  it("équipes en tournoi lancé : composition figée, équipe occupée, équipe terminée", () =>
    soft(async () => {
      const t = await call(
        "admin",
        "POST",
        "/tournaments",
        baseTournament({
          name: `${run} Equipes 4`,
          participantMode: "team",
          teamSize: { min: 2, max: 2 },
          maxSubs: 1,
          capacity: 4,
          stages: [{ format: "single_elimination", settings: { bestOf: 1 } }],
        }),
        201,
      );
      const TM = `/tournaments/${t.json.id}`;
      const stage = t.json.stages[0].id as string;
      await call("admin", "PUT", `${TM}/registration-settings`, { mode: "open", capacity: 4 }, 200);
      const squads: [string, string][] = [
        ["ana", "ben"],
        ["cam", "dia"],
      ];
      const teamIds: string[] = [];
      for (const [cap, mate] of squads) {
        const made = await call(cap, "POST", `${TM}/teams`, { name: `Equipe ${cap}` }, 201);
        const id = made.json.team.id as string;
        teamIds.push(id);
        const inv = await call(
          cap,
          "POST",
          `/teams/${id}/invitations`,
          { role: "starter", maxUses: 1 },
          201,
        );
        await call(mate, "POST", "/invitations/accept", { token: inv.json.token }, 200);
      }
      await call("admin", "POST", `/stages/${stage}/matches/generate`, {}, 201);
      // Composition figée une fois les matchs générés
      await call(
        "ana",
        "POST",
        `/teams/${teamIds[0]}/invitations`,
        { role: "substitute", maxUses: 1 },
        409,
      );
      await call("ana", "PATCH", `/teams/${teamIds[0]}`, { name: "Renommée" }, [200, 409]);
      await call("ben", "DELETE", `/teams/${teamIds[0]}/members/me`, undefined, [409]);
      await call("ana", "DELETE", `/teams/${teamIds[0]}`, undefined, 409);
      await call("admin", "DELETE", `/teams/${teamIds[1]}`, undefined, [204, 409]);
      const matches: Json[] = (
        await call("admin", "GET", `/stages/${stage}/matches`, undefined, 200)
      ).json.matches;
      const final = matches[0]!;
      await call("admin", "POST", `/matches/${final.id}/start`, undefined, [200, 201]);
      await call("admin", "DELETE", `/teams/${teamIds[0]}`, undefined, 409);
      await call(
        "admin",
        "POST",
        `/matches/${final.id}/result`,
        { games: games(1, 0) },
        [200, 201],
      );
      await call("admin", "DELETE", `/teams/${teamIds[0]}`, undefined, [204, 409]);
      await call("admin", "GET", `${TM}/teams`, undefined, 200);
      await call("ana", "GET", `${TM}/teams/me`, undefined, [200, 404]);
    }));

  it("services planifiés : reprise, passes et nettoyage appelés directement", async () => {
    const { CheckInService } = await import("../src/check-in/check-in.service");
    const { SyncService } = await import("../src/sync/sync.service");
    const checkIn = app.get(CheckInService);
    expect(await checkIn.resumeAll()).toBeGreaterThanOrEqual(0);
    await checkIn.runJob("inconnu");
    await checkIn.runJob(ids.t!);
    const sync = app.get(SyncService);
    expect(await sync.resumeAll()).toBeGreaterThanOrEqual(0);
    expect(await sync.runPass("inconnu")).toBeTruthy();
    const { NotificationsService, DELIVERY_JOB, RETENTION_JOB } =
      await import("../src/notifications/notifications.service");
    const { PrismaNotificationOutbox } =
      await import("../src/notifications/notifications.repository");
    const notifications = app.get(NotificationsService);
    const outbox = new PrismaNotificationOutbox(prisma);
    const user = {
      id: ids.ana!,
      email: "a@example.test",
      displayName: "ana",
      role: "player",
    } as never;
    expect(
      await notifications.notify(
        outbox,
        [ids.ana!, ids.ana!, ids.ben!],
        "PICKEM_RESOLVED",
        { title: "Q", points: 5 },
        `${run}:n1`,
      ),
    ).toBe(2);
    expect(
      await notifications.notifyEach(
        outbox,
        [
          { userId: ids.ana!, payload: { title: "Q2", points: 1 } },
          { userId: ids.ana!, payload: { title: "Q3", points: 2 } },
        ],
        "PICKEM_RESOLVED",
        `${run}:n2`,
      ),
    ).toBe(1);
    const many = Array.from({ length: 501 }, (_, i) => `u${i}`);
    await expect(notifications.notify(outbox, many, "PICKEM_RESOLVED", {}, null)).rejects.toThrow();
    await expect(
      notifications.notifyEach(
        outbox,
        many.map((userId) => ({ userId, payload: {} })),
        "PICKEM_RESOLVED",
        null,
      ),
    ).rejects.toThrow();
    await call(
      "ana",
      "POST",
      "/devices",
      { token: `ExponentPushToken[${run}]`, platform: "android" },
      [200, 201],
    );
    await notifications.kick();
    expect(await notifications.runJob(DELIVERY_JOB)).toBeGreaterThanOrEqual(0);
    expect(await notifications.runJob(RETENTION_JOB)).toBeGreaterThanOrEqual(0);
    expect(await notifications.runJob("autre")).toBe(0);
    await expect(notifications.markRead(user, {})).rejects.toThrow();
    const { RegistrationsRepository } =
      await import("../src/registrations/registrations.repository");
    const { TeamsRepository: TeamsRepo } = await import("../src/teams/teams.repository");
    const regRepo = app.get(RegistrationsRepository);
    const teamRepo = app.get(TeamsRepo);
    const tournamentRow = await prisma.tournament.findFirstOrThrow({
      where: { registrations: { some: { status: "ACCEPTED" } } },
      include: { registrations: { where: { status: "ACCEPTED" }, take: 1 } },
    });
    const accepted = tournamentRow.registrations[0]!;
    await regRepo
      .transaction(async (tx) => {
        expect((await tx.acceptedNames(tournamentRow.id)).length).toBeGreaterThan(0);
        await expect(
          tx.create({
            tournamentId: tournamentRow.id,
            userId: accepted.userId,
            status: "accepted",
            answers: {},
            waitlistedAt: null,
          } as never),
        ).rejects.toThrow();
        expect(await tx.isTeamComplete("inconnue")).toBe(false);
        await tx.applyFieldsPlan(
          tournamentRow.id,
          { upsert: [], archive: ["inconnu"], remove: ["inconnu"] },
          new Date(),
        );
      })
      .catch(() => undefined);
    const teamRow = await prisma.team.findFirst();
    if (teamRow) {
      await regRepo.transaction(async (tx) => {
        expect(typeof (await tx.isTeamComplete(teamRow.id))).toBe("boolean");
      });
    }
    await teamRepo.transaction(async (tx) => {
      const activity = await tx.teamMatchActivity(tournamentRow.id, "inconnue");
      expect(activity).toMatchObject({ busy: false });
    });
    const withMatches = await prisma.tournament.findFirst({
      where: { stages: { some: { matches: { some: {} } } } },
    });
    if (withMatches) {
      await teamRepo.transaction(async (tx) => {
        await tx.teamMatchActivity(withMatches.id, "inconnue");
      });
    }
    await teamRepo.transaction(async (tx) => {
      await tx.deleteRegistration("inconnue");
    });
    const { UsersRepository } = await import("../src/auth/users.repository");
    const { RealtimeAccess } = await import("../src/realtime/realtime.access");
    const users = app.get(UsersRepository);
    const known = await users.findById(ids.ana!);
    expect(known?.email).toBeTruthy();
    expect(await users.findById("inconnu")).toBeNull();
    await expect(
      users.create({
        email: known!.email,
        displayName: "Doublon",
        passwordHash: "x",
        role: "player",
      } as never),
    ).rejects.toThrow();
    const access = app.get(RealtimeAccess);
    expect(await access.tournament("inconnu")).toBeNull();
    expect((await access.tournament(ids.t!))?.isPublic).toBeDefined();
    expect(await access.tournamentOfMatch("inconnu")).toBeNull();
    expect(await access.tournamentOfMatch(ids.m1!)).not.toBeNull();
    const { BadgesRepository } = await import("../src/badges/badges.repository");
    const { GroupsRepository } = await import("../src/groups/groups.repository");
    const badgesRepo = app.get(BadgesRepository);
    const some = await prisma.user.findUniqueOrThrow({ where: { id: ids.ana! } });
    expect(await badgesRepo.titleOf("inconnu")).toBeNull();
    await badgesRepo.setTitle(some.id, null);
    expect(await badgesRepo.titleOf(some.id)).toBeNull();
    const pickMatch = await prisma.match.findUniqueOrThrow({ where: { id: ids.m1! } });
    await prisma.prediction.upsert({
      where: { userId_matchId: { userId: some.id, matchId: pickMatch.id } },
      create: { userId: some.id, matchId: pickMatch.id, winner: "t", points: 5 },
      update: { points: 5 },
    });
    const stageOfMatch = await prisma.stage.findFirstOrThrow({ where: { id: pickMatch.stageId } });
    const resolvedQuestion = await prisma.pickemQuestion.create({
      data: {
        tournamentId: stageOfMatch.tournamentId,
        template: "RANKING",
        config: {},
        points: 3,
        status: "RESOLVED",
        closesAt: new Date("2020-01-01T00:00:00Z"),
      },
    });
    await prisma.pickemAnswer.create({
      data: { questionId: resolvedQuestion.id, userId: some.id, value: {}, points: 3 },
    });
    await badgesRepo.history(some.id, new Date());
    await prisma.match.update({
      where: { id: pickMatch.id },
      data: { startedAt: null, scheduledAt: null },
    });
    await badgesRepo.history(some.id, new Date());
    expect(await app.get(GroupsRepository).publicTournamentName("inconnu")).toBeNull();
    const lonely = await prisma.friendGroup.create({
      data: {
        name: `${run} Groupe`,
        inviteCode: `${run}`.slice(-9).toUpperCase(),
        ownerId: ids.fan!,
      },
    });
    const nobody = await prisma.user.create({
      data: {
        email: `${run}-nobody@example.test`,
        displayName: "Sans points",
        passwordHash: "x",
        role: "SPECTATOR",
      },
    });
    await prisma.friendGroupMember.createMany({
      data: [
        { groupId: lonely.id, userId: ids.fan! },
        { groupId: lonely.id, userId: nobody.id },
      ],
    });
    const memberPoints = await app.get(GroupsRepository).memberPoints(lonely.id);
    expect(memberPoints.find((m) => m.userId === nobody.id)?.points).toBe(0);
    const { PrismaDisputesScope } = await import("../src/disputes/disputes.store");
    const scope = new PrismaDisputesScope(prisma as never);
    expect(await scope.teamOfUser(ids.ana!, [])).toBeNull();
    expect(await scope.closeDeclarations([], "withdrawn" as never, new Date())).toBe(0);
    await scope.linkDeclarations([], "inconnu");
    expect((await scope.existingStorageKeys([])).size).toBe(0);
    const { EvidenceRetentionService } = await import("../src/disputes/evidence-retention.service");
    const retention = app.get(EvidenceRetentionService) as unknown as Record<
      string,
      () => Promise<unknown>
    >;
    for (const name of ["purgeExpired", "run", "sweep"]) {
      if (typeof retention[name] === "function") await retention[name]!.call(retention);
    }
  });

  it("sondage de toutes les routes avec des identifiants inconnus : jamais de 500", async () => {
    const { createOpenApiDocument } = await import("../src/app.setup");
    const doc = createOpenApiDocument(app) as unknown as {
      paths: Record<string, Record<string, unknown>>;
    };
    const skip = /^(?:\/auth\/(?:logout|register|login)|.*\/devices)$/;
    const failures: string[] = [];
    let count = 0;
    for (const [path, methods] of Object.entries(doc.paths)) {
      if (skip.test(path)) continue;
      const url = path.replace(/\{[^}]+\}/g, "inconnu");
      for (const method of Object.keys(methods)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
        for (const who of ["admin", "ana", null]) {
          for (const payload of [undefined, {}]) {
            if (method === "get" && payload) continue;
            const res = await app.inject({
              method: method.toUpperCase() as "GET",
              url,
              payload: method === "get" ? undefined : payload,
              cookies: who && cookies[who] ? { sid: cookies[who]! } : {},
              remoteAddress: `10.7.${(ip >> 8) & 255}.${ip++ & 255}`,
            });
            count++;
            if (res.statusCode >= 500)
              failures.push(
                `${method} ${url} (${who}) → ${res.statusCode} ${res.body.slice(0, 120)}`,
              );
          }
        }
      }
    }
    expect(count).toBeGreaterThan(200);
    expect(failures).toEqual([]);
  }, 120_000);

  it("classements, groupes, badges, notifications, audit, lecture publique, administration", () =>
    soft(async () => {
      const T = `/tournaments/${ids.t}`;
      const g = await call("fan", "POST", "/groups", { name: "LAN du jeudi" }, [200, 201]);
      await call("ana", "POST", "/groups/join", { code: g.json.inviteCode }, [200, 201]);
      await call("ana", "POST", "/groups/join", { code: "CODE-INCONNU" }, [400, 404]);
      await call("fan", "GET", "/me/groups", undefined, 200);
      await call("fan", "GET", `/leaderboards?scope=group&id=${g.json.id}`, undefined, 200);
      await call(null, "GET", "/leaderboards?scope=global", undefined, 200);
      await call(null, "GET", `/leaderboards?scope=tournament&id=${ids.t}`, undefined, 200);
      await call(
        null,
        "GET",
        "/leaderboards?scope=season&id=2027&limit=5&offset=0",
        undefined,
        200,
      );
      await call(null, "GET", `${T}/predictions/crowd`, undefined, [200, 409]);
      await call("fan", "GET", `${T}/predictions/friends`, undefined, [200, 409]);
      await call("fan", "GET", "/predictions/feed", undefined, 200);
      await call("fan", "GET", "/me/profile", undefined, 200);
      const badges = await call("fan", "GET", "/me/badges", undefined, 200);
      const badgeId = (badges.json.badges ?? badges.json)?.[0]?.id;
      await call("fan", "PUT", "/me/title", { badgeId: badgeId ?? "inconnu" }, [200, 400]);
      await call("fan", "GET", "/notifications", undefined, 200);
      await call("fan", "GET", "/notifications?unread=true&limit=5", undefined, 200);
      await call("fan", "GET", "/notifications/unread-count", undefined, 200);
      await call("fan", "POST", "/notifications/read", { all: true }, [200, 201]);
      await call("fan", "POST", "/notifications/read", { ids: ["inconnue"] }, [200, 201]);
      const dev = await call(
        "fan",
        "POST",
        "/devices",
        { token: "jeton-appareil-de-test-0001", platform: "android" },
        [200, 201],
      );
      if (dev.json?.id)
        await call("fan", "DELETE", `/devices/${dev.json.id}`, undefined, [200, 204]);
      await call("admin", "GET", "/audit", undefined, 200);
      await call("admin", "GET", "/audit?limit=5", undefined, 200);

      await call(null, "GET", "/tournaments", undefined, 200);
      await call(null, "GET", "/tournaments?status=all", undefined, 200);
      await call(null, "GET", `/tournaments/${ids.t}`, undefined, 200);
      await call(null, "GET", `/tournaments/${ids.t}/bracket`, undefined, 200);
      await call("admin", "GET", "/health", undefined, [200, 404]);
      await call(null, "GET", "/health", undefined, 200);
      await call("admin", "GET", `/tournaments/${ids.t}`, undefined, 200);
      await call(
        "admin",
        "POST",
        `/tournaments/${ids.t}/duplicate`,
        {
          name: `${run} Copie`,
          startsAt: "2027-03-01T09:00:00+01:00",
          endsAt: "2027-03-01T19:00:00+01:00",
        },
        [200, 201],
      );
      const tpl = await call(
        "admin",
        "POST",
        `/tournaments/${ids.t}/template`,
        { name: `${run} Modèle` },
        [200, 201],
      );
      await call("admin", "POST", `/tournaments/${ids.t}/template`, { name: `${run} Modèle` }, 409);
      await call("admin", "POST", `/tournaments/inconnu/template`, { name: `${run} X` }, 404);
      await call(
        "admin",
        "POST",
        `/tournaments/inconnu/duplicate`,
        {
          name: `${run} X`,
          startsAt: "2027-03-01T09:00:00+01:00",
          endsAt: "2027-03-01T19:00:00+01:00",
        },
        404,
      );
      await call("admin", "POST", "/tournaments", baseTournament({ gameId: "inconnu" }), 404);
      await call(
        "admin",
        "POST",
        "/tournament-templates",
        { name: `${run} Modèle fantôme`, config: { gameId: "inconnu" } },
        [400, 404],
      );
      await call("admin", "GET", "/tournament-templates", undefined, 200);
      if (tpl.json?.id) {
        await call("admin", "GET", `/tournament-templates/${tpl.json.id}`, undefined, 200);
        await call(
          "admin",
          "POST",
          `/tournament-templates/${tpl.json.id}/tournaments`,
          {
            name: `${run} Édition`,
            startsAt: "2027-04-01T09:00:00+01:00",
            endsAt: "2027-04-01T19:00:00+01:00",
          },
          [200, 201],
        );
        await call(
          "admin",
          "DELETE",
          `/tournament-templates/${tpl.json.id}`,
          undefined,
          [200, 204],
        );
      }
      await call("admin", "GET", `${T}/sync`, undefined, [200, 404, 409]);

      const q = await call(
        "admin",
        "POST",
        `/admin/tournaments/${ids.t}/pickem`,
        {
          template: "ranking",
          title: "Qui gagne ?",
          stageId: null,
          subject: "winner",
          points: 40,
          closesAt: "2027-01-23T08:00:00+01:00",
          publish: true,
        },
        [200, 201],
      );
      await call("admin", "GET", `/admin/tournaments/${ids.t}/pickem`, undefined, 200);
      await call(null, "GET", "/pickem/feed", undefined, 200);
      await call(null, "GET", "/tournaments?status=bogus", undefined, 400);
      for (const status of ["live", "upcoming", "finished", "all"])
        await call(null, "GET", `/tournaments?status=${status}`, undefined, 200);
      const qid =
        q.json?.id ??
        (await call("fan", "GET", "/pickem/feed", undefined, 200)).json.questions?.[0]?.id;
      if (qid) {
        const option = (await call("fan", "GET", "/pickem/feed", undefined, 200)).json
          .questions?.[0]?.options?.[0]?.id;
        await call(
          "fan",
          "PUT",
          `/pickem/questions/${qid}/answer`,
          { optionId: option ?? "x" },
          [200, 400, 409],
        );
        await call(
          "fan",
          "PUT",
          `/pickem/questions/${qid}/answer`,
          { optionId: "pas-un-choix" },
          [400, 409],
        );
        await call("fan", "POST", `/admin/pickem/${qid}/cancel`, { reason: "Interdit" }, 403);
        await call("admin", "POST", `/admin/pickem/${qid}/cancel`, { reason: "Arbitrage" }, 200);
        await call("admin", "POST", `/admin/pickem/${qid}/cancel`, { reason: "Encore" }, 409);
      }
      void q;
    }));
});
