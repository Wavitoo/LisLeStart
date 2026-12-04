import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password";
import { GamesRepository, type StoredGame } from "../src/games/games.repository";
import {
  TournamentsRepository,
  type AfterCreate,
  type NewTournament,
  type StoredTournament,
} from "../src/tournaments/tournaments.repository";
import { createTestApp, type TestApp } from "./support";

const game: StoredGame = { id: "game-1", name: "Baby-foot", statistics: [] };

/** Juste ce que la création utilise : le jeu existe, le tournoi est gardé en mémoire. */
const games = { findById: async (id: string) => (id === game.id ? game : null) };
const created: NewTournament[] = [];
const tournaments = {
  create: async (
    { gameId, stages, ...rest }: NewTournament,
    afterCreate: AfterCreate,
  ): Promise<StoredTournament> => {
    created.push({ gameId, stages, ...rest });
    const stored: StoredTournament = {
      ...rest,
      id: "t1",
      game,
      source: "internal",
      readOnly: false,
      stages: stages.map((stage, index) => ({ ...stage, id: `s${index}`, order: index + 1 })),
      createdAt: new Date("2026-12-04T10:00:00Z"),
    };
    // Pas de vraie transaction ici : le faux Prisma de createTestApp tient le journal
    await afterCreate(stored, t.prisma as never);
    return stored;
  },
};

const body = {
  name: "Coupe d'hiver",
  gameId: game.id,
  startsAt: "2027-01-23T09:00:00+01:00",
  endsAt: "2027-01-23T19:00:00+01:00",
  location: "onsite",
  visibility: "public",
  participantMode: "solo",
  capacity: 16,
  stages: [{ format: "double_elimination", settings: { bestOf: 3 } }],
};

let t: TestApp;
let cookies: Record<Role, string>;

beforeEach(async () => {
  created.length = 0;
  t = await createTestApp([], {}, [
    [GamesRepository, games],
    [TournamentsRepository, tournaments],
  ]);
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as Record<Role, string>;
  for (const role of ["admin", "spectator"] as const) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: role,
      passwordHash,
      role,
    });
    cookies[role] = await t.sessions.create(user.id);
  }
});

afterEach(async () => {
  await t.app.close();
});

const post = (payload: unknown, role?: "admin" | "spectator") =>
  t.app.inject({
    method: "POST",
    url: "/tournaments",
    payload: payload as object,
    cookies: role ? { sid: cookies[role] } : {},
  });

describe("POST /tournaments", () => {
  it("exige une session (401) et le rôle administrateur (403)", async () => {
    expect((await post(body)).statusCode).toBe(401);
    expect((await post(body, "spectator")).statusCode).toBe(403);
    expect(created).toHaveLength(0);
  });

  it("renvoie une erreur par champ, sans rien créer", async () => {
    const response = await post({ ...body, capacity: 1, endsAt: body.startsAt }, "admin");
    expect(response.statusCode).toBe(400);
    expect(response.json().errors.map((e: { field: string }) => e.field)).toEqual([
      "capacity",
      "endsAt",
    ]);
    expect(created).toHaveLength(0);
  });

  it("crée le tournoi et renvoie ses réglages normalisés (201)", async () => {
    const response = await post(body, "admin");
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      id: "t1",
      game: { id: game.id },
      startsAt: "2027-01-23T08:00:00.000Z",
      teamSize: { min: 1, max: 1 },
      maxSubs: 0,
      stages: [
        { order: 1, format: "double_elimination", settings: { bestOf: 3, seeding: "auto" } },
      ],
    });
    expect(t.prisma.auditRows).toMatchObject([
      {
        actorId: t.users.users.find((user) => user.role === "admin")!.id,
        action: "tournament.created",
        target: "tournament:t1",
        after: { from: "scratch", name: "Coupe d'hiver" },
      },
    ]);
  });

  it("répond 404 si le jeu n'existe pas", async () => {
    expect((await post({ ...body, gameId: "inconnu" }, "admin")).statusCode).toBe(404);
  });
});
