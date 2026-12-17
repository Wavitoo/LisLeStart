/**
 * Forfaits et disqualifications (#45) sur un vrai PostgreSQL : écriture atomique de l'événement
 * d'équipe avec le recalcul, et protection d'ajout seul de `CompetitionEvent` (extension du
 * client et trigger `competition_event_no_update`).
 *
 * Sauté sans TEST_DATABASE_URL. Base LOCALE migrée uniquement (jamais Neon : le test refuse
 * tout hôte distant) ; voir matches.postgres.test.ts pour les commandes.
 */
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { SystemClock } from "../src/common/clock";
import { PrismaForfeitsRepository } from "../src/forfeits/forfeits.repository";
import { ForfeitsService } from "../src/forfeits/forfeits.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { AppendOnlyError, createPrismaService, PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

describe.skipIf(!url)("forfaits et disqualifications sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let forfeits: ForfeitsService;
  let admin: AuthUser;
  const run = `pg45-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    const audit = new AuditService(prisma);
    const clock = new SystemClock();
    const recompute = new StageRecomputeService(audit, clock);
    matches = new MatchesService(new PrismaMatchesRepository(prisma), audit, recompute);
    forfeits = new ForfeitsService(new PrismaForfeitsRepository(prisma), recompute, audit, clock);
    const user = await prisma.user.create({
      data: {
        email: `${run}@example.test`,
        displayName: "Admin de test",
        passwordHash: "pas-un-vrai-hash",
        role: "ADMIN",
      },
    });
    admin = { id: user.id, email: user.email, displayName: user.displayName, role: "admin" };
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  async function stage(): Promise<{ tournamentId: string; stageId: string }> {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const tournament = await prisma.tournament.create({
      data: {
        name: "Coupe de test",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity: 4,
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } } },
        teams: {
          create: Array.from({ length: 4 }, (_, i) => ({ name: `Équipe ${i + 1}`, seed: i + 1 })),
        },
      },
      include: { stages: true },
    });
    tournamentIds.push(tournament.id);
    return { tournamentId: tournament.id, stageId: tournament.stages[0]!.id };
  }

  it("forfait puis disqualification : l'arbre avance, l'événement d'équipe est en ajout seul", async () => {
    const { tournamentId, stageId } = await stage();
    const { matches: generated } = await matches.generate(stageId);
    const [first, second] = generated;
    const [a] = first!.slots.map((s) => s.participantId!);
    const forfeit = await forfeits.forfeit(
      first!.id,
      { forfeitingTeamId: a!, reason: undefined, confirmInvalidation: false },
      admin,
    );
    expect(forfeit.match).toMatchObject({ status: "forfeit", outcome: "forfeit" });

    const [c] = second!.slots.map((s) => s.participantId!);
    const dq = await forfeits.disqualify(
      tournamentId,
      c!,
      { scope: "tournament", policy: "keep", reason: "Test", confirmInvalidation: false },
      admin,
    );
    expect(dq.stages[0]!.walkovers).toContain(second!.id);
    const final = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    expect(final.slots.every((s) => s.participantId !== null)).toBe(true);

    const event = await prisma.competitionEvent.findFirstOrThrow({ where: { tournamentId } });
    const app = createPrismaService({ datasourceUrl: url });
    try {
      await expect(
        app.competitionEvent.update({ where: { id: event.id }, data: { payload: {} } }),
      ).rejects.toBeInstanceOf(AppendOnlyError);
      // Le trigger refuse aussi un UPDATE en SQL brut, hors du client de l'application
      await expect(
        prisma.$executeRaw`UPDATE "CompetitionEvent" SET "payload" = '{}' WHERE id = ${event.id}`,
      ).rejects.toThrow();
      expect(await app.competitionEvent.count({ where: { id: event.id } })).toBe(1);
    } finally {
      await app.$disconnect();
    }
  });
});
