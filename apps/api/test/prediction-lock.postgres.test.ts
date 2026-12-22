/**
 * Issue #54 sur un vrai PostgreSQL : lancement d'un match (`FOR UPDATE`) et pronostic
 * (`FOR SHARE`) en parallèle, deux lancements simultanés. Le dépôt en mémoire ne peut que
 * simuler ces verrous.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/prediction-lock.postgres.test.ts
 */
import { ConflictException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { SystemClock } from "../src/common/clock";
import { PrismaMatchStartRepository } from "../src/matches/match-start.repository";
import { MatchStartService } from "../src/matches/match-start.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PrismaMatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { MatchPredictionsService } from "../src/predictions/match-predictions.service";
import { PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

const ATTEMPTS = 30;

describe.skipIf(!url)("verrouillage des pronostics sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let starter: MatchStartService;
  let predictions: MatchPredictionsService;
  let admin: AuthUser;
  let spectatorIds: string[];
  const run = `pg-lock-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    const audit = new AuditService(prisma);
    const clock = new SystemClock();
    matches = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit),
    );
    starter = new MatchStartService(new PrismaMatchStartRepository(prisma), audit, clock);
    predictions = new MatchPredictionsService(new PrismaMatchPredictionsRepository(prisma), clock);
    const user = await prisma.user.create({
      data: {
        email: `${run}-admin@example.test`,
        displayName: "Admin de test",
        passwordHash: "pas-un-vrai-hash",
        role: "ADMIN",
      },
    });
    admin = { id: user.id, email: user.email, displayName: user.displayName, role: "admin" };
    spectatorIds = [];
    for (let i = 0; i < 3; i++) {
      const spectator = await prisma.user.create({
        data: {
          email: `${run}-spectateur-${i}@example.test`,
          displayName: `Spectateur de test ${i}`,
          passwordHash: "pas-un-vrai-hash",
          role: "SPECTATOR",
        },
      });
      spectatorIds.push(spectator.id);
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  async function firstMatch() {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const tournament = await prisma.tournament.create({
      data: {
        name: "Coupe de test",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity: 4,
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 3 } } },
        teams: {
          create: Array.from({ length: 4 }, (_, i) => ({ name: `Équipe ${i + 1}`, seed: i + 1 })),
        },
      },
      include: { stages: true },
    });
    tournamentIds.push(tournament.id);
    const { matches: generated } = await matches.generate(tournament.stages[0]!.id);
    const match = generated.find((m) => m.round === 1)!;
    return { match, winnerId: match.slots[0]!.participantId! };
  }

  const onlyConflicts = (results: PromiseSettledResult<unknown>[]) =>
    results.flatMap((r) =>
      r.status === "rejected" && !(r.reason instanceof ConflictException) ? [r.reason] : [],
    );

  it(`lancement et pronostics en parallèle (${ATTEMPTS} tentatives) : updatedAt < startedAt`, async () => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { match, winnerId } = await firstMatch();
      const results = await Promise.allSettled([
        ...spectatorIds.map((id) => predictions.save(id, match.id, { winnerId, score: null })),
        starter.start(match.id, admin),
        ...spectatorIds.map((id) => predictions.save(id, match.id, { winnerId, score: [2, 1] })),
      ]);
      // Aucune erreur autre qu'un 409 (pas de 500, pas d'interblocage)
      expect(onlyConflicts(results)).toEqual([]);
      const row = await prisma.match.findUniqueOrThrow({ where: { id: match.id } });
      expect(row.status).toBe("LIVE");
      expect(row.startedAt).not.toBeNull();
      const late = await prisma.prediction.count({
        where: { matchId: match.id, updatedAt: { gte: row.startedAt! } },
      });
      expect(late, `tentative ${attempt}`).toBe(0);
    }
  }, 60_000);

  it("deux lancements simultanés : un seul réussit, un 409, une seule entrée d'audit", async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const { match } = await firstMatch();
      const results = await Promise.allSettled([
        starter.start(match.id, admin),
        starter.start(match.id, admin),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(ConflictException);
      expect(
        await prisma.auditLog.count({
          where: { action: "match.started", target: `match:${match.id}` },
        }),
      ).toBe(1);
    }
  });
});
