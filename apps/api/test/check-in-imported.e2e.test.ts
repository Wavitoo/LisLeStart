/**
 * Check-in (#32) des équipes importées par fichier (#47) : sans inscription, l'administrateur
 * confirme et annule leur check-in ; le rapport et le garde-fou de la génération les listent.
 * Dépôts en mémoire, horloge virtuelle, données fictives (example.test).
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password";
import { CheckInRepository } from "../src/check-in/check-in.repository";
import { Clock } from "../src/common/clock";
import { MatchesRepository } from "../src/matches/matches.repository";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { RegistrationsRepository } from "../src/registrations/registrations.repository";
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

class TestClock extends Clock {
  time = new Date("2027-01-23T07:30:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

const T = "tournoi-importe";
let t: TestApp;
let repo: MemoryCheckInRepository;
let matches: MemoryMatchesRepository;
let cookies: Record<"admin" | "player", string>;

beforeEach(async () => {
  repo = new MemoryCheckInRepository();
  matches = new MemoryMatchesRepository();
  t = await createTestApp([], {}, [
    [RegistrationsRepository, repo],
    [TeamsRepository, repo],
    [CheckInRepository, repo.checkIn],
    [MatchesRepository, matches],
    [QualificationRepository, new MemoryQualificationRepository(matches)],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(matches)],
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(matches)],
    [Clock, new TestClock()],
  ]);
  matches.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as typeof cookies;
  for (const role of ["admin", "player"] as const) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: `Compte ${role}`,
      passwordHash,
      role: role as Role,
    });
    cookies[role] = await t.sessions.create(user.id);
  }
  repo.addTournament({ id: T, mode: "open", capacity: 4, startsAt: STARTS });
  for (const [id, name] of [
    ["imp-1", "Exemple Alpha"],
    ["imp-2", "Exemple Bravo"],
  ] as const) {
    repo.state.teams.push({
      id,
      tournamentId: T,
      name,
      seed: null,
      members: [],
      origin: "import",
    });
  }
  const settings = { opensAt: OPENS.toISOString(), closesAt: CLOSES.toISOString() };
  const res = await call("PUT", `/tournaments/${T}/check-in-settings`, "admin", settings);
  expect(res.statusCode, res.body).toBe(200);
});

afterEach(async () => {
  await t.app.close();
});

function call(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  who?: "admin" | "player",
  payload?: unknown,
) {
  return t.app.inject({
    method,
    url,
    ...(payload !== undefined
      ? { payload: JSON.stringify(payload), headers: { "content-type": "application/json" } }
      : {}),
    cookies: who ? { sid: cookies[who] } : {},
  });
}

const url = (team: string) => `/tournaments/${T}/teams/${team}/check-in`;

describe("check-in d'une équipe importée (#47)", () => {
  it("l'administrateur confirme puis annule ; idempotent ; journal sans nom d'équipe", async () => {
    expect((await call("POST", url("imp-1"), "player")).statusCode).toBe(403);
    const confirmed = await call("POST", url("imp-1"), "admin");
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json()).toMatchObject({
      registrationId: null,
      teamId: "imp-1",
      state: "confirmed",
      origin: "import",
    });
    expect((await call("POST", url("imp-1"), "admin")).statusCode).toBe(200);
    expect(repo.state.teams.find((x) => x.id === "imp-1")!.checkedIn).toBe(true);

    const cancelled = await call("DELETE", url("imp-1"), "admin");
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ state: "awaiting" });
    expect(repo.state.teams.find((x) => x.id === "imp-1")!.checkedIn).toBe(false);

    const actions = repo.state.audit.map((a) => a.action);
    expect(actions.filter((a) => a === "team.checkedIn")).toHaveLength(1); // idempotent
    expect(actions).toContain("team.checkInCancelled");
    expect(JSON.stringify(repo.state.audit)).not.toContain("Exemple");
  });

  it("DELETE refuse une équipe inscrite (409 not_imported_team) et une équipe inconnue (404)", async () => {
    expect(
      (await call("POST", `/tournaments/${T}/registrations`, "player", { answers: {} })).statusCode,
    ).toBe(201);
    const registered = repo.state.teams.find((x) => x.origin === undefined)!;
    const res = await call("DELETE", url(registered.id), "admin");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "not_imported_team" });
    expect((await call("DELETE", url("absente"), "admin")).statusCode).toBe(404);
  });

  it("le rapport liste les équipes importées, et la génération attend leur check-in", async () => {
    await call("POST", url("imp-1"), "admin");
    const report = await call("GET", `/tournaments/${T}/check-in/report`, "admin");
    expect(report.statusCode, report.body).toBe(200);
    const rows = report.json<{ rows: { teamId: string; state: string; origin?: string }[] }>().rows;
    expect(rows.filter((r) => r.origin === "import").map((r) => [r.teamId, r.state])).toEqual([
      ["imp-1", "confirmed"],
      ["imp-2", "awaiting"],
    ]);

    matches.tournaments.set(T, {
      id: T,
      gameId: "jeu",
      source: "internal",
      readOnly: false,
      hasCheckIn: true,
    });
    matches.stages.set("etape", {
      id: "etape",
      tournamentId: T,
      order: 1,
      format: "single_elimination",
      settings: { bestOf: 1, seeding: "auto", stations: null, finalBestOf: null },
    });
    const refused = await call("POST", "/stages/etape/matches/generate", "admin");
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({
      code: "check_in_pending",
      pending: [{ registrationId: null, teamId: "imp-2", deadline: null }],
    });
  });
});

describe("capacité (#30) avec des équipes importées", () => {
  it("une équipe importée occupe une place : au-delà, l'inscription part en liste d'attente", async () => {
    // Capacité 4, deux équipes importées : deux places restent
    const statuses: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const user = await t.users.create({
        email: `joueur${i}@example.test`,
        displayName: `Joueur fictif ${i}`,
        passwordHash: "x",
        role: "player",
      });
      const sid = await t.sessions.create(user.id);
      const res = await t.app.inject({
        method: "POST",
        url: `/tournaments/${T}/registrations`,
        payload: { answers: {} },
        cookies: { sid },
      });
      expect(res.statusCode, res.body).toBe(201);
      statuses.push(res.json<{ status: string }>().status);
    }
    expect(statuses).toEqual(["accepted", "accepted", "waitlisted"]);
  });
});
