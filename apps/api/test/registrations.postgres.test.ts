/**
 * Inscriptions (#30) sur un vrai PostgreSQL : verrou SELECT … FOR UPDATE du tournoi, ROLLBACK,
 * contrainte unique et trigger de capacité, que le dépôt en mémoire ne peut que simuler.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/registrations.postgres.test.ts
 *
 * Le journal d'audit étant en ajout seul, le test ne supprime que ses tournois et ses jeux ; ses
 * utilisateurs (fictifs, @example.test) restent, avec des identifiants uniques à chaque lancement.
 */
import { ConflictException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { Clock } from "../src/common/clock";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PrismaService } from "../src/prisma/prisma.service";
import { PrismaRegistrationsRepository } from "../src/registrations/registrations.repository";
import { RegistrationsService } from "../src/registrations/registrations.service";

const url = process.env.TEST_DATABASE_URL;

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

class FixedClock extends Clock {
  now(): Date {
    return new Date("2027-01-10T12:00:00.000Z");
  }
}

describe.skipIf(!url)("inscriptions sur PostgreSQL", () => {
  let prisma: PrismaService;
  let audit: AuditService;
  let service: RegistrationsService;
  let matches: MatchesService;
  const run = `pg-reg-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];
  const players: AuthUser[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    audit = new AuditService(prisma);
    service = new RegistrationsService(
      new PrismaRegistrationsRepository(prisma),
      audit,
      new FixedClock(),
    );
    matches = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit),
    );
    for (let i = 1; i <= 10; i += 1) {
      const user = await prisma.user.create({
        data: {
          email: `${run}-${i}@example.test`,
          displayName: `Joueur Fictif ${i}`,
          passwordHash: "pas-un-vrai-hash",
          role: "PLAYER",
        },
      });
      players.push({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: "player",
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  /** Tournoi interne solo, inscriptions ouvertes, une étape d'élimination simple. */
  async function tournament(capacity: number): Promise<{ id: string; stageId: string }> {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const created = await prisma.tournament.create({
      data: {
        name: "Coupe de test",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity,
        registrationMode: "OPEN",
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } } },
      },
      include: { stages: true },
    });
    tournamentIds.push(created.id);
    return { id: created.id, stageId: created.stages[0]!.id };
  }

  const statuses = async (tournamentId: string) =>
    (await prisma.registration.findMany({ where: { tournamentId } })).map((r) => r.status);

  it("un tournoi créé sans réglage a des inscriptions fermées (valeur par défaut)", async () => {
    const game = await prisma.game.create({ data: { name: `${run}-defaut` } });
    const created = await prisma.tournament.create({
      data: {
        name: "Sans réglage",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONLINE",
        capacity: 4,
      },
    });
    tournamentIds.push(created.id);
    expect(created.registrationMode).toBe("CLOSED");
  });

  it("8 demandes simultanées pour la dernière place : une seule acceptée", async () => {
    const { id } = await tournament(3);
    await service.register(id, {}, players[0]!);
    await service.register(id, {}, players[1]!);
    await Promise.all(players.slice(2, 10).map((p) => service.register(id, {}, p)));
    const all = await statuses(id);
    expect(all.filter((s) => s === "ACCEPTED")).toHaveLength(3);
    expect(all.filter((s) => s === "WAITLISTED")).toHaveLength(7);
    expect(await prisma.team.count({ where: { tournamentId: id } })).toBe(3);
  });

  it("le même compte deux fois en même temps : une seule ligne", async () => {
    const { id } = await tournament(4);
    const [a, b] = await Promise.all([
      service.register(id, {}, players[0]!),
      service.register(id, {}, players[0]!),
    ]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(await prisma.registration.count({ where: { tournamentId: id } })).toBe(1);
  });

  it("annulations et inscriptions simultanées : jamais plus d'acceptés que de places", async () => {
    const { id } = await tournament(2);
    for (const p of players.slice(0, 5)) await service.register(id, {}, p);
    await Promise.all([
      service.cancelMine(id, players[0]!),
      service.cancelMine(id, players[1]!),
      service.cancelMine(id, players[2]!),
      service.register(id, {}, players[5]!),
      service.register(id, {}, players[6]!),
    ]);
    const all = await statuses(id);
    expect(all.filter((s) => s === "ACCEPTED")).toHaveLength(2);
    const accepted = await prisma.registration.findMany({
      where: { tournamentId: id, status: "ACCEPTED" },
    });
    // Une équipe par accepté, et aucune autre
    expect(await prisma.team.count({ where: { tournamentId: id } })).toBe(2);
    expect(accepted.every((r) => r.teamId !== null)).toBe(true);
  });

  it("si l'audit échoue pendant une promotion, PostgreSQL annule tout", async () => {
    const { id } = await tournament(1);
    await service.register(id, {}, players[0]!);
    await service.register(id, {}, players[1]!);
    vi.spyOn(audit, "record").mockRejectedValueOnce(new Error("panne simulée"));
    await expect(service.cancelMine(id, players[0]!)).rejects.toThrow("panne simulée");
    expect((await statuses(id)).sort()).toEqual(["ACCEPTED", "WAITLISTED"]);
    expect(await prisma.team.count({ where: { tournamentId: id } })).toBe(1);
  });

  it("le trigger refuse un accepté de trop, même sans passer par l'API", async () => {
    const { id } = await tournament(1);
    await service.register(id, {}, players[0]!);
    await service.register(id, {}, players[1]!);
    await expect(
      prisma.registration.updateMany({
        where: { tournamentId: id, status: "WAITLISTED" },
        data: { status: "ACCEPTED" },
      }),
    ).rejects.toThrow();
  });

  it("génération et inscription simultanées : l'équipe est dans l'arbre, ou la demande est refusée", async () => {
    const { id, stageId } = await tournament(8);
    for (const p of players.slice(0, 3)) await service.register(id, {}, p);
    const [registration, generation] = await Promise.allSettled([
      service.register(id, {}, players[3]!),
      matches.generate(stageId),
    ]);
    expect(generation.status).toBe("fulfilled");
    const slots = JSON.stringify(
      (await prisma.match.findMany({ where: { stageId } })).map((m) => m.slots),
    );
    if (registration.status === "fulfilled") {
      const row = await prisma.registration.findFirstOrThrow({
        where: { tournamentId: id, userId: players[3]!.id },
      });
      expect(slots).toContain(row.teamId!);
    } else {
      expect(registration.reason).toBeInstanceOf(ConflictException);
    }
    // Après génération : figé
    await expect(service.cancelMine(id, players[0]!)).rejects.toBeInstanceOf(ConflictException);
  });
});
