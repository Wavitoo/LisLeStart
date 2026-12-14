/**
 * Pronostics match par match sur un vrai PostgreSQL : upsert concurrent sur la clé unique
 * (utilisateur, match) et verrou `FOR SHARE` contre une saisie de résultat simultanée, que le
 * dépôt en mémoire ne peut que simuler.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/predictions.postgres.test.ts
 */
import { ConflictException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { SystemClock } from "../src/common/clock";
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

describe.skipIf(!url)("pronostics match par match sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let predictions: MatchPredictionsService;
  let admin: AuthUser;
  let spectatorId: string;
  const run = `pg-prono-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    const audit = new AuditService(prisma);
    matches = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit),
    );
    predictions = new MatchPredictionsService(
      new PrismaMatchPredictionsRepository(prisma),
      new SystemClock(),
    );
    const user = await prisma.user.create({
      data: {
        email: `${run}-admin@example.test`,
        displayName: "Admin de test",
        passwordHash: "pas-un-vrai-hash",
        role: "ADMIN",
      },
    });
    admin = { id: user.id, email: user.email, displayName: user.displayName, role: "admin" };
    const spectator = await prisma.user.create({
      data: {
        email: `${run}-spectateur@example.test`,
        displayName: "Spectateur de test",
        passwordHash: "pas-un-vrai-hash",
        role: "SPECTATOR",
      },
    });
    spectatorId = spectator.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    // Les pronostics partent avec les matchs (suppression en cascade)
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  /** Tournoi interne à 4 équipes, BO3, matchs générés ; renvoie le premier match. */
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

  it("dix pronostics simultanés du même utilisateur : une seule ligne, aucune erreur", async () => {
    const { match, winnerId } = await firstMatch();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        predictions.save(spectatorId, match.id, {
          winnerId,
          score: i % 2 === 0 ? [2, 0] : [2, 1],
        }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    expect(await prisma.prediction.count({ where: { matchId: match.id } })).toBe(1);
  });

  it("createdAt ne change jamais, updatedAt avance", async () => {
    const { match, winnerId } = await firstMatch();
    const first = await predictions.save(spectatorId, match.id, { winnerId, score: null });
    const second = await predictions.save(spectatorId, match.id, { winnerId, score: [2, 1] });
    expect(second.createdAt).toBe(first.createdAt);
    expect(Date.parse(second.updatedAt)).toBeGreaterThanOrEqual(Date.parse(first.updatedAt));
  });

  it("un pronostic et une saisie simultanés : jamais de pronostic sans points après le résultat", async () => {
    const { match, winnerId } = await firstMatch();
    const games = [
      { scores: [13, 7] as [number, number], stats: {} },
      { scores: [13, 7] as [number, number], stats: {} },
    ];
    const [saved, entered] = await Promise.allSettled([
      predictions.save(spectatorId, match.id, { winnerId, score: [2, 0] }),
      matches.enterResult(match.id, { games }, admin),
    ]);
    expect(entered.status).toBe("fulfilled");
    if (saved.status === "rejected") {
      // Arrivé après la saisie : refusé, rien d'écrit
      expect(saved.reason).toBeInstanceOf(ConflictException);
      expect(await prisma.prediction.count({ where: { matchId: match.id } })).toBe(0);
    } else {
      // Arrivé avant : compté par le recalcul (tour 1, score exact : 15 points)
      const row = await prisma.prediction.findFirstOrThrow({ where: { matchId: match.id } });
      expect(row.points).toBe(15);
    }
  });
});
