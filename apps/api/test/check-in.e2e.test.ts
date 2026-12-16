/**
 * Check-in (#32) de bout en bout : routes HTTP, permissions, limitation de débit, vie privée,
 * OpenAPI, et garde-fou des deux routes de génération (#35 et #43). Dépôts en mémoire (un état
 * partagé pour inscriptions, équipes et check-in ; un autre pour les matchs, recopié à la main),
 * horloge virtuelle. Données fictives (example.test).
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { CheckInRepository } from "../src/check-in/check-in.repository";
import { Clock } from "../src/common/clock";
import { MatchesRepository } from "../src/matches/matches.repository";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { RegistrationsRepository } from "../src/registrations/registrations.repository";
import { CHECK_IN_CANCELLED_HEADER } from "../src/teams/teams.controller";
import { TeamsRepository } from "../src/teams/teams.repository";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryCheckInRepository } from "./memory-check-in";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchesRepository } from "./memory-matches";
import { MemoryQualificationRepository } from "./memory-qualification";
import { createTestApp, type TestApp } from "./support";

const OPENS = new Date("2027-01-23T07:00:00.000Z");
const CLOSES = new Date("2027-01-23T08:30:00.000Z");
const STARTS = new Date("2027-01-23T09:00:00.000Z");
const at = (hhmm: string) => new Date(`2027-01-23T${hhmm}Z`);

class TestClock extends Clock {
  time = new Date("2027-01-10T12:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

const S = "tournoi-solo";
const T = "tournoi-equipes";
type Who = "admin" | "p1" | "p2" | "p3" | "p4" | "p5";
let t: TestApp;
let repo: MemoryCheckInRepository;
let matches: MemoryMatchesRepository;
let clock: TestClock;
let cookies: Record<Who, string>;
let ids: Record<Who, string>;

beforeEach(async () => {
  repo = new MemoryCheckInRepository();
  matches = new MemoryMatchesRepository();
  clock = new TestClock();
  t = await createTestApp([], {}, [
    [RegistrationsRepository, repo],
    [TeamsRepository, repo],
    [CheckInRepository, repo.checkIn],
    [MatchesRepository, matches],
    [QualificationRepository, new MemoryQualificationRepository(matches)],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(matches)],
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(matches)],
    [Clock, clock],
  ]);
  matches.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as typeof cookies;
  ids = {} as typeof ids;
  for (const name of ["admin", "p1", "p2", "p3", "p4", "p5"] as const) {
    const user = await t.users.create({
      email: `${name}@example.test`,
      displayName: `Pseudo ${name}`,
      passwordHash,
      role: (name === "admin" ? "admin" : "player") as Role,
    });
    repo.names.set(user.id, user.displayName);
    cookies[name] = await t.sessions.create(user.id);
    ids[name] = user.id;
  }
});

afterEach(async () => {
  await t.app.close();
});

const call = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  who?: Who,
  payload?: unknown,
) =>
  t.app.inject({
    method,
    url,
    ...(payload !== undefined
      ? { payload: JSON.stringify(payload), headers: { "content-type": "application/json" } }
      : {}),
    cookies: who ? { sid: cookies[who] } : {},
  });

const SETTINGS = { opensAt: OPENS.toISOString(), closesAt: CLOSES.toISOString(), graceMinutes: 10 };

/** Tournoi solo, 2 places, inscrits p1, p2, puis p3 en liste d'attente ; plage réglée par l'API. */
async function soloTournament() {
  repo.addTournament({ id: S, mode: "open", capacity: 2, startsAt: STARTS });
  for (const who of ["p1", "p2", "p3"] as const) {
    expect(
      (await call("POST", `/tournaments/${S}/registrations`, who, { answers: {} })).statusCode,
    ).toBe(201);
    clock.time = new Date(clock.time.getTime() + 1_000);
  }
  expect(
    (await call("PUT", `/tournaments/${S}/check-in-settings`, "admin", SETTINGS)).statusCode,
  ).toBe(200);
}

describe("réglage (administrateur)", () => {
  beforeEach(() => repo.addTournament({ id: S, mode: "open", capacity: 2, startsAt: STARTS }));

  it("401 sans session, 403 pour un joueur, 400 corps invalide, null supprime", async () => {
    expect(
      (await call("PUT", `/tournaments/${S}/check-in-settings`, undefined, SETTINGS)).statusCode,
    ).toBe(401);
    expect(
      (await call("PUT", `/tournaments/${S}/check-in-settings`, "p1", SETTINGS)).statusCode,
    ).toBe(403);
    const invalid = await call("PUT", `/tournaments/${S}/check-in-settings`, "admin", {
      ...SETTINGS,
      graceMinutes: 500,
      extra: true,
    });
    expect(invalid.statusCode).toBe(400);
    expect(
      invalid
        .json()
        .errors.map((e: { field: string }) => e.field)
        .sort(),
    ).toEqual(["extra", "graceMinutes"]);
    const ok = await call("PUT", `/tournaments/${S}/check-in-settings`, "admin", SETTINGS);
    expect(ok.json()).toMatchObject({ state: "not_yet_open", window: SETTINGS });
    const removed = await call("PUT", `/tournaments/${S}/check-in-settings`, "admin", null);
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ state: "not_configured", window: null });
    expect(
      (await call("PUT", `/tournaments/inconnu/check-in-settings`, "admin", SETTINGS)).statusCode,
    ).toBe(404);
  });
});

describe("check-in d'un joueur", () => {
  beforeEach(soloTournament);

  it("public sans nom ; moi ; check-in ; 401 sans session ; rapport réservé à l'administrateur", async () => {
    clock.time = at("07:30:00.000");
    const pub = await call("GET", `/tournaments/${S}/check-in`);
    expect(pub.json()).toMatchObject({ state: "open", expected: 2, checkedIn: 0 });
    expect(pub.body).not.toContain("Pseudo");
    expect((await call("POST", `/tournaments/${S}/check-in`)).statusCode).toBe(401);
    const done = await call("POST", `/tournaments/${S}/check-in`, "p1");
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ checkedIn: true, deadline: CLOSES.toISOString() });
    expect((await call("GET", `/tournaments/${S}/check-in/me`, "p3")).json()).toMatchObject({
      status: "waitlisted",
      canCheckIn: false,
    });
    expect((await call("GET", `/tournaments/${S}/check-in/me`, "p5")).statusCode).toBe(404);
    expect((await call("GET", `/tournaments/${S}/check-in/report`, "p1")).statusCode).toBe(403);
    const report = await call("GET", `/tournaments/${S}/check-in/report`, "admin");
    expect(
      report.json().rows.map((r: { members: string[]; state: string }) => [r.members, r.state]),
    ).toEqual([
      [["Pseudo p1"], "confirmed"],
      [["Pseudo p2"], "awaiting"],
    ]);
    expect((await call("DELETE", `/tournaments/${S}/check-in`, "p1")).statusCode).toBe(204);
  });

  it("traitement par l'administrateur, remplaçant visible dans « moi », audit sans pseudo", async () => {
    clock.time = at("07:30:00.000");
    await call("POST", `/tournaments/${S}/check-in`, "p1");
    clock.time = CLOSES;
    expect((await call("POST", `/tournaments/${S}/check-in/process`, "p1")).statusCode).toBe(403);
    const processed = await call("POST", `/tournaments/${S}/check-in/process`, "admin");
    expect(processed.json()).toMatchObject({ noShow: 1, promoted: 1 });
    expect((await call("GET", `/tournaments/${S}/check-in/me`, "p3")).json()).toMatchObject({
      status: "accepted",
      isReplacement: true,
      deadline: at("08:40:00.000").toISOString(),
      canCheckIn: true,
    });
    expect(JSON.stringify(repo.state.audit)).not.toContain("Pseudo");
  });

  it("limitation de débit : 429 au-delà de 10 check-in par minute", async () => {
    clock.time = at("07:30:00.000");
    const codes: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      codes.push((await call("POST", `/tournaments/${S}/check-in`, "p1")).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe("équipes", () => {
  it("simple membre : 403 ; un départ qui rend l'équipe incomplète annule son check-in (en-tête)", async () => {
    repo.addTeamTournament({
      id: T,
      mode: "open",
      capacity: 4,
      startsAt: STARTS,
      checkIn: { opensAt: OPENS, closesAt: CLOSES, graceMinutes: 10 },
    });
    const created = await call("POST", `/tournaments/${T}/teams`, "p1", { name: "Équipe Fictive" });
    const teamId = created.json().team.id as string;
    const link = await call("POST", `/teams/${teamId}/invitations`, "p1", {
      role: "starter",
      maxUses: 1,
    });
    await call("POST", "/invitations/accept", "p2", { token: link.json().token });
    clock.time = at("07:30:00.000");
    expect((await call("POST", `/tournaments/${T}/check-in`, "p2")).statusCode).toBe(403);
    expect((await call("POST", `/tournaments/${T}/check-in`, "p1")).statusCode).toBe(200);
    const left = await call("DELETE", `/teams/${teamId}/members/me`, "p2");
    expect(left.statusCode).toBe(204);
    expect(left.headers[CHECK_IN_CANCELLED_HEADER.toLowerCase()]).toBe("cancelled");
    expect((await call("POST", `/tournaments/${T}/check-in`, "p1")).json()).toMatchObject({
      code: "roster_incomplete",
      missingStarters: 1,
    });
    // L'administrateur agit au nom d'une équipe complète seulement
    expect(
      (await call("POST", `/tournaments/${T}/teams/${teamId}/check-in`, "p1")).statusCode,
    ).toBe(403);
    expect(
      (await call("POST", `/tournaments/${T}/teams/${teamId}/check-in`, "admin")).statusCode,
    ).toBe(409);
  });
});

describe("génération (#35 et #43) avec check-in", () => {
  const SETTINGS_STAGE = {
    bestOf: 1,
    seeding: "auto",
    stations: null,
    qualifiers: null,
    finalBestOf: null,
  };

  /** Copie dans le dépôt des matchs les équipes acceptées et leur check-in (autre faux). */
  function mirror(stageId: string) {
    matches.tournaments.set(S, {
      id: S,
      gameId: "jeu",
      source: "internal",
      readOnly: false,
      hasCheckIn: true,
    });
    matches.stages.set(stageId, {
      id: stageId,
      tournamentId: S,
      order: 1,
      format: "single_elimination",
      settings: SETTINGS_STAGE,
    });
    matches.teams.length = 0;
    for (const r of repo.state.registrations.filter((x) => x.status === "accepted")) {
      const team = repo.state.teams.find((x) => x.id === r.teamId)!;
      matches.teams.push({
        id: team.id,
        tournamentId: S,
        name: team.name,
        seed: null,
        checkedIn: team.checkedIn === true,
      });
    }
  }

  beforeEach(async () => {
    repo.addTournament({ id: S, mode: "open", capacity: 3, startsAt: STARTS });
    for (const who of ["p1", "p2", "p3", "p4"] as const) {
      await call("POST", `/tournaments/${S}/registrations`, who, { answers: {} });
      clock.time = new Date(clock.time.getTime() + 1_000);
    }
    await call("PUT", `/tournaments/${S}/check-in-settings`, "admin", SETTINGS);
    clock.time = at("07:30:00.000");
    await call("POST", `/tournaments/${S}/check-in`, "p1");
    await call("POST", `/tournaments/${S}/check-in`, "p2");
    clock.time = CLOSES; // p3 absent → p4 promu, échéance 08:40
  });

  it("#35 : 409 avec la liste tant qu'un remplaçant est en cours ; avec confirmation, seules les équipes confirmées", async () => {
    mirror("etape-1");
    const refused = await call("POST", "/stages/etape-1/matches/generate", "admin");
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: "check_in_pending",
      pending: [
        expect.objectContaining({
          isReplacement: true,
          deadline: at("08:40:00.000").toISOString(),
        }),
      ],
    });
    expect(refused.body).not.toContain("Pseudo");
    const generated = await call("POST", "/stages/etape-1/matches/generate", "admin", {
      confirmExcludeUnchecked: true,
    });
    expect(generated.statusCode).toBe(201);
    expect(repo.state.registrations.filter((r) => r.status === "no_show")).toHaveLength(2);
    // Les matchs ne contiennent que p1 et p2 (confirmés)
    mirror("etape-1");
    const participants = new Set(
      matches.state.matches.flatMap((m) => m.slots.map((s) => s.participantId).filter(Boolean)),
    );
    expect([...participants].sort()).toEqual(
      ["p1", "p2"]
        .map((w) => repo.state.registrations.find((r) => r.userId === ids[w as Who])!.teamId)
        .sort(),
    );
  });

  it("#43 : même garde-fou ; un remplaçant qui confirme débloque la génération", async () => {
    mirror("etape-2");
    expect((await call("POST", "/stages/etape-2/generate", "admin")).json().code).toBe(
      "check_in_pending",
    );
    clock.time = at("08:35:00.000");
    expect((await call("POST", `/tournaments/${S}/check-in`, "p4")).statusCode).toBe(200);
    mirror("etape-2");
    expect((await call("POST", "/stages/etape-2/generate", "admin")).statusCode).toBe(201);
  });

  it("corps invalide : 400", async () => {
    mirror("etape-3");
    const res = await call("POST", "/stages/etape-3/matches/generate", "admin", { inconnu: 1 });
    expect(res.statusCode).toBe(400);
  });
});

describe("OpenAPI", () => {
  it("documente toutes les routes du check-in, avec leurs codes", () => {
    const doc = createOpenApiDocument(t.app) as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, unknown>; tags: string[] }>>;
    };
    const expected: Array<[string, string, string[]]> = [
      [
        "/tournaments/{id}/check-in-settings",
        "put",
        ["200", "400", "401", "403", "404", "409", "429"],
      ],
      ["/tournaments/{id}/check-in", "get", ["200", "404", "429"]],
      ["/tournaments/{id}/check-in", "post", ["200", "401", "403", "404", "409", "429"]],
      ["/tournaments/{id}/check-in", "delete", ["204", "401", "403", "404", "409", "429"]],
      ["/tournaments/{id}/check-in/me", "get", ["200", "401", "404", "429"]],
      ["/tournaments/{id}/check-in/report", "get", ["200", "401", "403", "404", "429"]],
      ["/tournaments/{id}/check-in/process", "post", ["200", "401", "403", "404", "429"]],
      [
        "/tournaments/{id}/teams/{teamId}/check-in",
        "post",
        ["200", "401", "403", "404", "409", "429"],
      ],
    ];
    for (const [path, method, codes] of expected) {
      const operation = doc.paths[path]?.[method];
      expect(operation, `${method} ${path}`).toBeDefined();
      expect(Object.keys(operation!.responses).sort(), `${method} ${path}`).toEqual(codes);
      expect(operation!.tags).toEqual(["check-in"]);
    }
  });
});
