/**
 * Check-in (#32) sur un vrai PostgreSQL : verrou du tournoi entre deux traitements simultanés,
 * check-in contre traitement à l'échéance, index unique du remplacement, filtre de génération
 * (Team.checkedIn) et requête de reprise — ce que les dépôts en mémoire ne font que simuler.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/check-in.postgres.test.ts
 *
 * Le journal d'audit étant en ajout seul, le test ne supprime que ses tournois et ses jeux ; ses
 * utilisateurs (fictifs, @example.test) restent, avec des identifiants uniques à chaque lancement.
 */
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { PrismaCheckInRepository } from "../src/check-in/check-in.repository";
import { CheckInService } from "../src/check-in/check-in.service";
import { Clock } from "../src/common/clock";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { PrismaService } from "../src/prisma/prisma.service";
import { PrismaRegistrationsRepository } from "../src/registrations/registrations.repository";
import { RegistrationsService } from "../src/registrations/registrations.service";
import { RedisConnections } from "../src/sync/redis.adapters";
import { MemorySyncScheduler } from "../src/sync/sync.ports";

const url = process.env.TEST_DATABASE_URL;
const CLOSES = new Date("2027-01-23T08:30:00.000Z");
const STARTS = new Date("2027-01-23T09:00:00.000Z");

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

class TestClock extends Clock {
  time = new Date("2027-01-10T12:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

describe.skipIf(!url)("check-in sur PostgreSQL", () => {
  let prisma: PrismaService;
  let clock: TestClock;
  let registrations: RegistrationsService;
  let service: CheckInService;
  const run = `pg-checkin-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];
  const players: AuthUser[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    clock = new TestClock();
    const audit = new AuditService(prisma);
    registrations = new RegistrationsService(
      new PrismaRegistrationsRepository(prisma),
      audit,
      clock,
    );
    service = new CheckInService(
      new PrismaCheckInRepository(prisma),
      registrations,
      clock,
      new MemorySyncScheduler({ now: () => clock.now().getTime() }),
      new RedisConnections("redis://test.invalid:6379"),
    );
    for (let i = 1; i <= 6; i += 1) {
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

  /** Tournoi solo à `capacity` places, check-in 07:00 → 08:30, inscrits dans l'ordre. */
  async function tournament(capacity: number, registered: number): Promise<string> {
    clock.time = new Date("2027-01-10T12:00:00.000Z");
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const created = await prisma.tournament.create({
      data: {
        name: "Coupe de test",
        gameId: game.id,
        startsAt: STARTS,
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity,
        registrationMode: "OPEN",
        checkInOpensAt: new Date("2027-01-23T07:00:00.000Z"),
        checkInClosesAt: CLOSES,
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } } },
      },
    });
    tournamentIds.push(created.id);
    for (const p of players.slice(0, registered)) {
      await registrations.register(created.id, {}, p);
      clock.time = new Date(clock.time.getTime() + 1_000);
    }
    return created.id;
  }

  const byUser = async (tournamentId: string) =>
    Object.fromEntries(
      (await prisma.registration.findMany({ where: { tournamentId } })).map((r) => [
        players.findIndex((p) => p.id === r.userId) + 1,
        r.status,
      ]),
    );

  it("deux traitements simultanés : un seul absent, une seule promotion", async () => {
    const id = await tournament(1, 3);
    clock.time = CLOSES;
    const [a, b] = await Promise.all([service.process(id), service.process(id)]);
    expect(a.promoted + b.promoted).toBe(1);
    expect(await byUser(id)).toEqual({ 1: "NO_SHOW", 2: "ACCEPTED", 3: "WAITLISTED" });
    const replacement = await prisma.registration.findFirstOrThrow({
      where: { tournamentId: id, status: "ACCEPTED" },
    });
    expect(replacement.checkInDeadlineAt).toEqual(new Date("2027-01-23T08:40:00.000Z"));
  });

  it("check-in et traitement simultanés à l'échéance : fin exclue", async () => {
    const id = await tournament(1, 2);
    clock.time = CLOSES;
    const results = await Promise.allSettled([
      service.checkIn(id, players[0]!),
      service.process(id),
    ]);
    expect(results[0].status).toBe("rejected");
    expect(await byUser(id)).toEqual({ 1: "NO_SHOW", 2: "ACCEPTED" });
  });

  it("une absence n'est remplacée qu'une fois (index unique)", async () => {
    const id = await tournament(1, 3);
    clock.time = CLOSES;
    await service.process(id);
    const absent = await prisma.registration.findFirstOrThrow({
      where: { tournamentId: id, status: "NO_SHOW" },
    });
    const other = await prisma.registration.findFirstOrThrow({
      where: { tournamentId: id, status: "WAITLISTED" },
    });
    await expect(
      prisma.registration.update({
        where: { id: other.id },
        data: { replacesRegistrationId: absent.id },
      }),
    ).rejects.toThrow();
  });

  it("génération : seules les équipes confirmées ; la reprise retrouve le tournoi", async () => {
    const id = await tournament(3, 3);
    clock.time = new Date("2027-01-23T07:30:00.000Z");
    await service.checkIn(id, players[0]!);
    await service.checkIn(id, players[1]!);
    const repository = new PrismaCheckInRepository(prisma);
    expect(await repository.resumable(clock.now())).toContain(id);
    const teams = await new PrismaMatchesRepository(prisma).transaction((tx) => tx.teams(id));
    expect(teams).toHaveLength(2);
    expect(await prisma.team.count({ where: { tournamentId: id, checkedIn: true } })).toBe(2);
  });
});
