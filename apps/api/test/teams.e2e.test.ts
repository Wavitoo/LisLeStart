/**
 * Équipes et invitations (#31) de bout en bout : gardes (401/403), codes HTTP, validation des
 * corps, en-tête no-store, limitation de débit, absence du jeton dans les journaux et contrat
 * OpenAPI. Dépôt en mémoire, horloge fixée ; jetons générés à l'exécution.
 */
import { Logger } from "@nestjs/common";
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { RegistrationsRepository } from "../src/registrations/registrations.repository";
import { hashInvitationToken, newInvitationToken } from "../src/teams/invitation-token";
import { TEAM_LIMITS } from "../src/teams/teams.limits";
import { TeamsRepository } from "../src/teams/teams.repository";
import { MemoryTeamsRepository } from "./memory-teams";
import { createTestApp, type TestApp } from "./support";

class TestClock extends Clock {
  now(): Date {
    return new Date("2027-01-10T12:00:00.000Z");
  }
}

const T = "tournoi-equipes";
type Who = "admin" | "captain" | "mate" | "other" | "late";
let t: TestApp;
let repo: MemoryTeamsRepository;
let cookies: Record<Who, string>;
let ids: Record<Who, string>;

beforeEach(async () => {
  repo = new MemoryTeamsRepository();
  t = await createTestApp([], {}, [
    [RegistrationsRepository, repo],
    [TeamsRepository, repo],
    [Clock, new TestClock()],
  ]);
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as typeof cookies;
  ids = {} as typeof ids;
  for (const name of ["admin", "captain", "mate", "other", "late"] as const) {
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
  repo.addTeamTournament({ id: T, mode: "open", capacity: 4, name: "Coupe Fictive" });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t.app.close();
});

const call = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who?: Who,
  payload?: object,
) => t.app.inject({ method, url, payload, cookies: who ? { sid: cookies[who] } : {} });

async function createTeam(who: Who = "captain", name = "Équipe Fictive"): Promise<string> {
  const res = await call("POST", `/tournaments/${T}/teams`, who, { name });
  expect(res.statusCode).toBe(201);
  return res.json().team.id;
}

async function createLink(teamId: string, body: object = { role: "starter", maxUses: 1 }) {
  const res = await call("POST", `/teams/${teamId}/invitations`, "captain", body);
  expect(res.statusCode).toBe(201);
  return res;
}

describe("authentification et permissions", () => {
  it("401 sans session sur les routes connectées", async () => {
    for (const [method, url] of [
      ["POST", `/tournaments/${T}/teams`],
      ["GET", `/tournaments/${T}/teams/me`],
      ["GET", "/teams/x"],
      ["PATCH", "/teams/x"],
      ["DELETE", "/teams/x"],
      ["PATCH", "/teams/x/members/y"],
      ["DELETE", "/teams/x/members/me"],
      ["DELETE", "/teams/x/members/y"],
      ["POST", "/teams/x/captain"],
      ["POST", "/teams/x/invitations"],
      ["GET", "/teams/x/invitations"],
      ["DELETE", "/teams/x/invitations/y"],
      ["POST", "/invitations/accept"],
    ] as const) {
      expect((await call(method, url, undefined, {})).statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("routes publiques : liste des équipes et aperçu d'invitation", async () => {
    expect((await call("GET", `/tournaments/${T}/teams`)).statusCode).toBe(200);
    const preview = await call("POST", "/invitations/preview", undefined, {
      token: newInvitationToken(),
    });
    expect(preview.statusCode).toBe(404);
  });

  it("403 : un autre joueur ne lit ni ne gère l'équipe ; un membre ne gère pas les liens", async () => {
    const teamId = await createTeam();
    const link = (await createLink(teamId)).json();
    expect(
      (await call("POST", "/invitations/accept", "mate", { token: link.token })).statusCode,
    ).toBe(200);
    expect((await call("GET", `/teams/${teamId}`, "other")).statusCode).toBe(403);
    expect((await call("PATCH", `/teams/${teamId}`, "other", { name: "Volée" })).statusCode).toBe(
      403,
    );
    expect((await call("DELETE", `/teams/${teamId}`, "mate")).statusCode).toBe(403);
    expect((await call("GET", `/teams/${teamId}/invitations`, "mate")).statusCode).toBe(403);
    expect((await call("GET", `/teams/${teamId}/invitations`, "admin")).statusCode).toBe(403);
    expect((await call("GET", `/teams/${teamId}`, "mate")).statusCode).toBe(200);
    expect((await call("GET", `/teams/${teamId}`, "admin")).statusCode).toBe(200);
  });
});

describe("codes HTTP et corps", () => {
  it("création : 201, puis mon équipe ; nom invalide : 400 en français", async () => {
    const res = await call("POST", `/tournaments/${T}/teams`, "captain", { name: " A " });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([
      { field: "name", message: "Le nom de l'équipe fait au moins 2 caractères." },
    ]);
    const teamId = await createTeam();
    const mine = await call("GET", `/tournaments/${T}/teams/me`, "captain");
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toMatchObject({ team: { id: teamId }, invitations: [] });
    expect((await call("GET", `/tournaments/${T}/teams/me`, "other")).statusCode).toBe(404);
  });

  it("#30 : POST …/registrations d'un tournoi par équipes garde son 409, avec l'alternative", async () => {
    const res = await call("POST", `/tournaments/${T}/registrations`, "other", {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      code: "team_tournament",
      alternative: { method: "POST", path: `/tournaments/${T}/teams` },
    });
  });

  it("invitation : 201 no-store avec le jeton, une seule fois ; bornes validées (400)", async () => {
    const teamId = await createTeam();
    for (const body of [
      { role: "capitaine" },
      { role: "starter", maxUses: 0 },
      { role: "starter", maxUses: TEAM_LIMITS.maxInviteUses + 1 },
      { role: "starter", expiresInHours: TEAM_LIMITS.maxInviteHours + 1 },
      { role: "starter", expiresInHours: 0 },
    ]) {
      expect((await call("POST", `/teams/${teamId}/invitations`, "captain", body)).statusCode).toBe(
        400,
      );
    }
    const res = await createLink(teamId, { role: "starter", maxUses: 2 });
    expect(res.headers["cache-control"]).toBe("no-store");
    const { token, expiresAt } = res.json();
    expect(expiresAt).toBe("2027-01-13T12:00:00.000Z"); // 72 h par défaut
    const list = await call("GET", `/teams/${teamId}/invitations`, "captain");
    expect(list.body).not.toContain(token);
    expect(list.json()[0]).not.toHaveProperty("token");
  });

  it("aperçu (200), acceptation (200), puis 410 et 409", async () => {
    const teamId = await createTeam();
    const { token, id } = (await createLink(teamId)).json();
    const preview = await call("POST", "/invitations/preview", undefined, { token });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["cache-control"]).toBe("no-store");
    expect(preview.json()).toMatchObject({
      teamName: "Équipe Fictive",
      tournamentName: "Coupe Fictive",
    });
    expect(preview.body).not.toContain("Pseudo");
    expect((await call("POST", "/invitations/accept", "mate", { token })).statusCode).toBe(200);
    const gone = await call("POST", "/invitations/accept", "other", { token });
    expect(gone.statusCode).toBe(410);
    expect(gone.json()).toMatchObject({ statusCode: 410, code: "invitation_exhausted" });
    const second = (await createLink(teamId)).json();
    expect(
      (await call("POST", "/invitations/accept", "mate", { token: second.token })).statusCode,
    ).toBe(409);
    expect((await call("DELETE", `/teams/${teamId}/invitations/${id}`, "captain")).statusCode).toBe(
      204,
    );
  });

  it("gestion : rôle (200), retrait et départ (204), capitanat (200), dissolution (204)", async () => {
    const teamId = await createTeam();
    const { token } = (await createLink(teamId, { role: "starter", maxUses: 2 })).json();
    await call("POST", "/invitations/accept", "mate", { token });
    await call("POST", "/invitations/accept", "other", { token });
    const role = await call("PATCH", `/teams/${teamId}/members/${ids.mate}`, "captain", {
      role: "substitute",
    });
    expect(role.statusCode).toBe(200);
    expect(
      (
        await call("PATCH", `/teams/${teamId}/members/${ids.other}`, "captain", {
          role: "substitute",
        })
      ).json(),
    ).toMatchObject({ code: "roster_full" });
    expect(
      (await call("DELETE", `/teams/${teamId}/members/${ids.other}`, "captain")).statusCode,
    ).toBe(204);
    expect((await call("DELETE", `/teams/${teamId}/members/me`, "captain")).json()).toMatchObject({
      code: "captain_must_transfer",
    });
    expect(
      (await call("POST", `/teams/${teamId}/captain`, "captain", { userId: ids.mate })).statusCode,
    ).toBe(200);
    expect((await call("DELETE", `/teams/${teamId}/members/me`, "captain")).statusCode).toBe(204);
    expect((await call("DELETE", `/teams/${teamId}`, "mate")).statusCode).toBe(204);
    expect((await call("GET", `/teams/${teamId}`, "admin")).statusCode).toBe(404);
  });

  it("liste : publique sans session (pseudos), complète pour l'administrateur", async () => {
    await createTeam();
    const pub = await call("GET", `/tournaments/${T}/teams`);
    expect(pub.json()).toMatchObject({
      scope: "public",
      teams: [{ members: [{ displayName: "Pseudo captain" }] }],
    });
    expect(pub.body).not.toContain(ids.captain);
    const all = await call("GET", `/tournaments/${T}/teams`, "admin");
    expect(all.json()).toMatchObject({
      scope: "admin",
      teams: [{ status: "accepted", complete: false }],
    });
  });
});

describe("limitation de débit", () => {
  it("aperçu et acceptation : 429 au-delà de 10 requêtes par minute", async () => {
    const token = newInvitationToken();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await call("POST", "/invitations/preview", undefined, { token })).statusCode);
    }
    expect(statuses.slice(0, 10).every((s) => s === 404)).toBe(true);
    expect(statuses[10]).toBe(429);
    const accepts: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      accepts.push((await call("POST", "/invitations/accept", "late", { token })).statusCode);
    }
    expect(accepts[10]).toBe(429);
  });
});

describe("secrets : le jeton n'apparaît dans aucun journal", () => {
  it("espion des journaux (Logger, console, stdout, stderr) et de l'audit", async () => {
    const captured: string[] = [];
    const keep = (...args: unknown[]) => {
      captured.push(
        args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(" "),
      );
    };
    for (const method of ["log", "error", "warn", "debug", "verbose", "fatal"] as const) {
      vi.spyOn(Logger.prototype, method).mockImplementation(keep as never);
      vi.spyOn(Logger, method).mockImplementation(keep as never);
    }
    for (const method of ["log", "error", "warn", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation(keep);
    }
    const stdout = process.stdout.write.bind(process.stdout);
    const stderr = process.stderr.write.bind(process.stderr);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      keep(chunk);
      return stdout(chunk as string, ...(rest as []));
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      keep(chunk);
      return stderr(chunk as string, ...(rest as []));
    });

    const teamId = await createTeam();
    const { token } = (await createLink(teamId)).json();
    const responses: string[] = [];
    const record = async (res: Awaited<ReturnType<typeof call>>) => responses.push(res.body);
    await record(await call("POST", "/invitations/preview", undefined, { token }));
    // Panne interne au milieu de l'acceptation : 500 journalisé par Nest, sans le jeton
    repo.beforeWrite = (operation) => {
      if (operation === "addMember") throw new Error("panne simulée");
    };
    const failed = await call("POST", "/invitations/accept", "mate", { token });
    expect(failed.statusCode).toBe(500);
    await record(failed);
    repo.beforeWrite = null;
    await record(await call("POST", "/invitations/accept", "mate", { token }));
    await record(await call("POST", "/invitations/accept", "other", { token })); // 410
    await record(await call("POST", "/invitations/accept", "mate", { token: `${token}!` })); // 404
    await record(await call("POST", "/invitations/accept", "mate", { token: 42 })); // 400

    expect(captured.join("\n")).toContain("panne simulée"); // l'espion capte bien les journaux
    const hash = hashInvitationToken(token);
    for (const text of [...captured, ...responses, JSON.stringify(repo.state.audit)]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(hash);
    }
  });
});

describe("contrat OpenAPI", () => {
  it("toutes les routes des équipes et des invitations, avec leurs réponses", () => {
    const doc = createOpenApiDocument(t.app);
    const expected: Array<[string, string, string[]]> = [
      ["/tournaments/{id}/teams", "post", ["201", "400", "401", "404", "409", "429"]],
      ["/tournaments/{id}/teams", "get", ["200", "404", "429"]],
      ["/tournaments/{id}/teams/me", "get", ["200", "401", "404", "429"]],
      ["/teams/{id}", "get", ["200", "401", "403", "404", "429"]],
      ["/teams/{id}", "patch", ["200", "400", "401", "403", "404", "409", "429"]],
      ["/teams/{id}", "delete", ["204", "401", "403", "404", "409", "429"]],
      ["/teams/{id}/members/me", "delete", ["204", "401", "404", "409", "429"]],
      ["/teams/{id}/members/{userId}", "patch", ["200", "400", "401", "403", "404", "409", "429"]],
      ["/teams/{id}/members/{userId}", "delete", ["204", "401", "403", "404", "409", "429"]],
      ["/teams/{id}/captain", "post", ["200", "400", "401", "403", "404", "409", "429"]],
      ["/teams/{id}/invitations", "post", ["201", "400", "401", "403", "404", "409", "429"]],
      ["/teams/{id}/invitations", "get", ["200", "401", "403", "404", "429"]],
      [
        "/teams/{id}/invitations/{invitationId}",
        "delete",
        ["204", "401", "403", "404", "409", "429"],
      ],
      ["/invitations/preview", "post", ["200", "400", "404", "410", "429"]],
      ["/invitations/accept", "post", ["200", "400", "401", "404", "409", "410", "429"]],
    ];
    for (const [path, method, codes] of expected) {
      const operation = (
        doc.paths[path] as Record<string, { responses: object; tags: string[] }>
      )?.[method];
      expect(operation, `${method} ${path}`).toBeDefined();
      expect(Object.keys(operation!.responses).sort(), `${method} ${path}`).toEqual(
        [...codes].sort(),
      );
      expect(operation!.tags).toEqual(["équipes"]);
    }
    const created = JSON.stringify(doc.components?.schemas?.CreatedInvitationDto);
    expect(created).toContain("UNE SEULE FOIS");
  });
});
