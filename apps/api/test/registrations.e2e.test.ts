/**
 * Inscriptions (#30) de bout en bout : gardes (401/403), vie privée des réponses, codes HTTP
 * (201/200/204), validation des corps et contrat OpenAPI. Dépôt en mémoire, horloge fixée.
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { RegistrationsRepository } from "../src/registrations/registrations.repository";
import { MemoryRegistrationsRepository } from "./memory-registrations";
import { createTestApp, type TestApp } from "./support";

class TestClock extends Clock {
  now(): Date {
    return new Date("2027-01-10T12:00:00.000Z");
  }
}

const T = "tournoi-1";
let t: TestApp;
let repo: MemoryRegistrationsRepository;
let cookies: Record<Role | "other", string>;
let ids: Record<Role | "other", string>;

beforeEach(async () => {
  repo = new MemoryRegistrationsRepository();
  t = await createTestApp([], {}, [
    [RegistrationsRepository, repo],
    [Clock, new TestClock()],
  ]);
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as typeof cookies;
  ids = {} as typeof ids;
  for (const name of ["admin", "player", "spectator", "other"] as const) {
    const user = await t.users.create({
      email: `${name}@example.test`,
      displayName: `Pseudo ${name}`,
      passwordHash,
      role: name === "other" ? "player" : name,
    });
    repo.names.set(user.id, user.displayName);
    cookies[name] = await t.sessions.create(user.id);
    ids[name] = user.id;
  }
  repo.addTournament({ id: T, mode: "open", capacity: 2 });
  repo.state.fields.push({
    id: "f-1",
    tournamentId: T,
    key: "poste",
    label: "Poste",
    helpText: null,
    type: "short_text",
    required: true,
    choices: null,
    min: null,
    max: null,
    order: 1,
    archivedAt: null,
  });
});

afterEach(async () => {
  await t.app.close();
});

type Who = keyof typeof cookies | undefined;
const call = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  who?: Who,
  payload?: object,
) => t.app.inject({ method, url, payload, cookies: who ? { sid: cookies[who] } : {} });

describe("authentification et rôles", () => {
  it("401 sans session sur les routes connectées", async () => {
    for (const [method, url] of [
      ["POST", `/tournaments/${T}/registrations`],
      ["GET", `/tournaments/${T}/registrations/me`],
      ["PUT", `/tournaments/${T}/registrations/me`],
      ["DELETE", `/tournaments/${T}/registrations/me`],
      ["GET", `/tournaments/${T}/registrations`],
      ["PUT", `/tournaments/${T}/registration-settings`],
      ["PUT", `/tournaments/${T}/registration-fields`],
      ["POST", `/tournaments/${T}/registrations/x/accept`],
      ["POST", `/tournaments/${T}/registrations/x/reject`],
      ["DELETE", `/tournaments/${T}/registrations/x`],
    ] as const) {
      expect((await call(method, url, undefined, {})).statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("403 pour un non-administrateur sur les routes d'administration", async () => {
    for (const [method, url, body] of [
      ["GET", `/tournaments/${T}/registrations`, undefined],
      ["PUT", `/tournaments/${T}/registration-settings`, { mode: "closed" }],
      ["PUT", `/tournaments/${T}/registration-fields`, { fields: [] }],
      ["POST", `/tournaments/${T}/registrations/x/accept`, undefined],
      ["POST", `/tournaments/${T}/registrations/x/reject`, {}],
      ["DELETE", `/tournaments/${T}/registrations/x`, undefined],
    ] as const) {
      expect((await call(method, url, "player", body)).statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("routes publiques sans session : formulaire et synthèse", async () => {
    expect((await call("GET", `/tournaments/${T}/registration-fields`)).statusCode).toBe(200);
    expect((await call("GET", `/tournaments/${T}/registrations/summary`)).statusCode).toBe(200);
    expect((await call("GET", "/tournaments/absent/registrations/summary")).statusCode).toBe(404);
  });
});

describe("inscription", () => {
  it("201 à la création, 200 ensuite (idempotent), 400 sur réponse invalide", async () => {
    const bad = await call("POST", `/tournaments/${T}/registrations`, "player", { answers: {} });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors).toEqual([
      { field: "answers.poste", message: "« Poste » est obligatoire." },
    ]);

    const unknown = await call("POST", `/tournaments/${T}/registrations`, "player", {
      reponses: {},
    });
    expect(unknown.statusCode).toBe(400);

    const created = await call("POST", `/tournaments/${T}/registrations`, "player", {
      answers: { poste: "Gardien" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: "accepted", answers: { poste: "Gardien" } });

    const again = await call("POST", `/tournaments/${T}/registrations`, "player", {
      answers: { poste: "Autre" },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: created.json().id, answers: { poste: "Gardien" } });
  });

  it("409 avec un code et un message en français", async () => {
    repo.state.tournaments[T]!.mode = "closed";
    const response = await call("POST", `/tournaments/${T}/registrations`, "player", {
      answers: { poste: "Gardien" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      statusCode: 409,
      code: "closed",
      message: "Les inscriptions à ce tournoi sont fermées.",
    });
  });

  it("annulation : 204, puis idempotente", async () => {
    await call("POST", `/tournaments/${T}/registrations`, "player", { answers: { poste: "A" } });
    expect((await call("DELETE", `/tournaments/${T}/registrations/me`, "player")).statusCode).toBe(
      204,
    );
    expect((await call("DELETE", `/tournaments/${T}/registrations/me`, "player")).statusCode).toBe(
      204,
    );
    expect(
      (await call("GET", `/tournaments/${T}/registrations/me`, "player")).json(),
    ).toMatchObject({
      status: "cancelled",
      answers: {},
    });
  });
});

describe("vie privée", () => {
  beforeEach(async () => {
    await call("POST", `/tournaments/${T}/registrations`, "player", {
      answers: { poste: "ReponsePrivee" },
    });
  });

  it("je ne vois et ne modifie que ma propre inscription", async () => {
    expect((await call("GET", `/tournaments/${T}/registrations/me`, "other")).statusCode).toBe(404);
    const update = await call("PUT", `/tournaments/${T}/registrations/me`, "other", {
      answers: { poste: "Pirate" },
    });
    expect(update.statusCode).toBe(404);
    expect((await call("DELETE", `/tournaments/${T}/registrations/me`, "other")).statusCode).toBe(
      404,
    );
    expect(repo.state.registrations[0]!.answers).toEqual({ poste: "ReponsePrivee" });
  });

  it("l'administrateur voit les réponses dans la liste", async () => {
    const list = await call(
      "GET",
      `/tournaments/${T}/registrations?status=accepted&limit=10`,
      "admin",
    );
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      items: [
        { userId: ids.player, displayName: "Pseudo player", answers: { poste: "ReponsePrivee" } },
      ],
      nextCursor: null,
    });
    expect((await call("GET", `/tournaments/${T}/registrations?limit=0`, "admin")).statusCode).toBe(
      400,
    );
  });

  it("synthèse publique : des nombres, aucun nom ni réponse", async () => {
    const summary = await call("GET", `/tournaments/${T}/registrations/summary`);
    expect(summary.json()).toMatchObject({ state: "open", capacity: 2, accepted: 1, available: 1 });
    expect(summary.body).not.toContain("Pseudo");
    expect(summary.body).not.toContain("ReponsePrivee");
    expect(summary.body).not.toContain(ids.player);
  });

  it("liste publique des acceptés : pseudo seul, tournoi public uniquement", async () => {
    const accepted = await call("GET", `/tournaments/${T}/registrations/accepted`);
    expect(accepted.json()).toEqual({
      tournamentId: T,
      participants: [{ displayName: "Pseudo player" }],
    });
    expect(accepted.body).not.toContain("ReponsePrivee");

    repo.state.tournaments[T]!.isPublic = false;
    expect((await call("GET", `/tournaments/${T}/registrations/accepted`)).statusCode).toBe(404);
  });
});

describe("administration", () => {
  it("réglages, champs, décision et retrait", async () => {
    const settings = await call("PUT", `/tournaments/${T}/registration-settings`, "admin", {
      mode: "validation",
      closesAt: "2027-01-20T18:00:00+01:00",
      capacity: 8,
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({
      mode: "validation",
      capacity: 8,
      closesAt: "2027-01-20T17:00:00.000Z",
    });

    const badSettings = await call("PUT", `/tournaments/${T}/registration-settings`, "admin", {
      mode: "ouvert",
      capacity: 1,
    });
    expect(badSettings.statusCode).toBe(400);
    expect(badSettings.json().errors.map((e: { field: string }) => e.field)).toEqual([
      "mode",
      "capacity",
    ]);

    const fields = await call("PUT", `/tournaments/${T}/registration-fields`, "admin", {
      fields: [{ key: "poste", label: "Poste préféré", type: "short_text", required: true }],
    });
    expect(fields.statusCode).toBe(200);
    expect(fields.json()).toEqual([
      {
        key: "poste",
        label: "Poste préféré",
        helpText: null,
        type: "short_text",
        required: true,
        choices: null,
        min: null,
        max: null,
        order: 1,
      },
    ]);

    const pending = await call("POST", `/tournaments/${T}/registrations`, "player", {
      answers: { poste: "A" },
    });
    expect(pending.json().status).toBe("pending");
    const id = pending.json().id as string;
    const accepted = await call("POST", `/tournaments/${T}/registrations/${id}/accept`, "admin");
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ status: "accepted", teamId: expect.any(String) });
    expect(
      (await call("DELETE", `/tournaments/${T}/registrations/${id}`, "admin")).statusCode,
    ).toBe(204);
    expect(
      (await call("POST", `/tournaments/${T}/registrations`, "player", { answers: { poste: "A" } }))
        .statusCode,
    ).toBe(409);

    const reason = await call("POST", `/tournaments/${T}/registrations/${id}/reject`, "admin", {
      reason: "x".repeat(501),
    });
    expect(reason.statusCode).toBe(400);
  });
});

describe("liste d'attente par l'administrateur (#175)", () => {
  it("PENDING → WAITLISTED quand c'est complet ; 409 s'il reste des places ou si déjà acceptée", async () => {
    await call("PUT", `/tournaments/${T}/registration-settings`, "admin", { mode: "validation" });
    repo.addTournament({ id: T, mode: "validation", capacity: 1 }); // l'API impose 2 places minimum
    const id = (
      await call("POST", `/tournaments/${T}/registrations`, "player", { answers: { poste: "A" } })
    ).json().id as string;
    const otherId = (
      await call("POST", `/tournaments/${T}/registrations`, "other", { answers: { poste: "B" } })
    ).json().id as string;
    const url = `/tournaments/${T}/registrations/${id}/waitlist`;
    expect((await call("POST", url, "player")).statusCode).toBe(403);

    // Place libre : la file ne l'aurait jamais promue (aucune place ne se libère)
    const free = await call("POST", url, "admin");
    expect(free.statusCode).toBe(409);
    expect(free.json()).toMatchObject({ code: "places_available" });

    await call("POST", `/tournaments/${T}/registrations/${otherId}/accept`, "admin");
    const waiting = await call("POST", url, "admin");
    expect(waiting.statusCode).toBe(200);
    expect(waiting.json()).toMatchObject({ status: "waitlisted" });
    expect((await call("POST", url, "admin")).json().status).toBe("waitlisted");
    expect(
      (await call("POST", `/tournaments/${T}/registrations/inconnue/waitlist`, "admin")).statusCode,
    ).toBe(404);

    const refused = await call(
      "POST",
      `/tournaments/${T}/registrations/${otherId}/waitlist`,
      "admin",
    );
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "not_pending" });
  });
});

describe("sortir de la liste d'attente ou d'un refus", () => {
  const reg = (id: string, action: string) => `/tournaments/${T}/registrations/${id}/${action}`;

  it("Accepter depuis la liste d'attente : place libre → ACCEPTED, complet → 409 full", async () => {
    await call("PUT", `/tournaments/${T}/registration-settings`, "admin", { mode: "validation" });
    repo.addTournament({ id: T, mode: "validation", capacity: 1 }); // l'API impose 2 places minimum
    const id = (
      await call("POST", `/tournaments/${T}/registrations`, "player", { answers: { poste: "A" } })
    ).json().id as string;
    const otherId = (
      await call("POST", `/tournaments/${T}/registrations`, "other", { answers: { poste: "B" } })
    ).json().id as string;
    expect((await call("POST", reg(otherId, "accept"), "admin")).json().status).toBe("accepted");
    await call("POST", reg(id, "waitlist"), "admin");

    const full = await call("POST", reg(id, "accept"), "admin");
    expect(full.statusCode).toBe(409);
    expect(full.json()).toMatchObject({ code: "full" });

    await call("POST", reg(otherId, "reject"), "admin", {});
    // La place libérée est déjà allée à la file ; sinon, Accepter la donne
    const after = await call("POST", reg(id, "accept"), "admin");
    expect(after.statusCode).toBe(200);
    expect(after.json()).toMatchObject({ status: "accepted" });
  });

  it("Rouvrir : refusée ou en attente → PENDING, idempotent, 409 sur une acceptée", async () => {
    await call("PUT", `/tournaments/${T}/registration-settings`, "admin", { mode: "validation" });
    repo.addTournament({ id: T, mode: "validation", capacity: 1 });
    const id = (
      await call("POST", `/tournaments/${T}/registrations`, "player", { answers: { poste: "A" } })
    ).json().id as string;
    expect((await call("POST", reg(id, "reopen"), "player")).statusCode).toBe(403);
    await call("POST", reg(id, "reject"), "admin", {});
    expect((await call("POST", reg(id, "reopen"), "admin")).json()).toMatchObject({
      status: "pending",
    });
    expect((await call("POST", reg(id, "reopen"), "admin")).json().status).toBe("pending");
    const otherId = (
      await call("POST", `/tournaments/${T}/registrations`, "other", { answers: { poste: "B" } })
    ).json().id as string;
    await call("POST", reg(otherId, "accept"), "admin"); // complet : la liste d'attente a un sens
    expect((await call("POST", reg(id, "waitlist"), "admin")).json().status).toBe("waitlisted");
    expect((await call("POST", reg(id, "reopen"), "admin")).json().status).toBe("pending");
    await call("POST", reg(otherId, "reject"), "admin", {});
    await call("POST", reg(id, "accept"), "admin");
    const refused = await call("POST", reg(id, "reopen"), "admin");
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "not_reopenable" });
  });
});

describe("OpenAPI", () => {
  it("documente toutes les routes des inscriptions, avec leurs codes", () => {
    const doc = createOpenApiDocument(t.app) as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, unknown>; tags: string[] }>>;
    };
    const expected: Array<[string, string, string[]]> = [
      [
        "/tournaments/{id}/registration-settings",
        "put",
        ["200", "400", "401", "403", "404", "409", "429"],
      ],
      [
        "/tournaments/{id}/registration-fields",
        "put",
        ["200", "400", "401", "403", "404", "409", "429"],
      ],
      ["/tournaments/{id}/registration-fields", "get", ["200", "404", "429"]],
      [
        "/tournaments/{id}/registrations",
        "post",
        ["200", "201", "400", "401", "404", "409", "429"],
      ],
      ["/tournaments/{id}/registrations", "get", ["200", "400", "401", "403", "404", "429"]],
      ["/tournaments/{id}/registrations/me", "get", ["200", "401", "404", "429"]],
      ["/tournaments/{id}/registrations/me", "put", ["200", "400", "401", "404", "409", "429"]],
      ["/tournaments/{id}/registrations/me", "delete", ["204", "401", "404", "409", "429"]],
      ["/tournaments/{id}/registrations/summary", "get", ["200", "404", "429"]],
      ["/tournaments/{id}/registrations/accepted", "get", ["200", "404", "429"]],
      [
        "/tournaments/{id}/registrations/{registrationId}/accept",
        "post",
        ["200", "401", "403", "404", "409", "429"],
      ],
      [
        "/tournaments/{id}/registrations/{registrationId}/waitlist",
        "post",
        ["200", "401", "403", "404", "409", "429"],
      ],
      [
        "/tournaments/{id}/registrations/{registrationId}/reopen",
        "post",
        ["200", "401", "403", "404", "409", "429"],
      ],
      [
        "/tournaments/{id}/registrations/{registrationId}/reject",
        "post",
        ["200", "400", "401", "403", "404", "409", "429"],
      ],
      [
        "/tournaments/{id}/registrations/{registrationId}",
        "delete",
        ["204", "401", "403", "404", "409", "429"],
      ],
    ];
    for (const [path, method, codes] of expected) {
      const operation = doc.paths[path]?.[method];
      expect(operation, `${method} ${path}`).toBeDefined();
      expect(Object.keys(operation!.responses).sort(), `${method} ${path}`).toEqual(codes.sort());
      expect(operation!.tags).toContain("inscriptions");
    }
  });
});
