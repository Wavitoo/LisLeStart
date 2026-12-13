/**
 * Saisie des résultats sur un vrai PostgreSQL : ROLLBACK de la transaction et verrou
 * `SELECT … FOR UPDATE`, que le dépôt en mémoire ne peut que simuler.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/matches.postgres.test.ts
 *
 * Le journal d'audit étant en ajout seul (trigger), le test ne supprime que ses tournois ;
 * ses utilisateurs et entrées d'audit restent, avec des identifiants uniques à chaque lancement.
 */
import { ConflictException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

describe.skipIf(!url)("saisie des résultats sur PostgreSQL", () => {
  let prisma: PrismaService;
  let audit: AuditService;
  let service: MatchesService;
  let admin: AuthUser;
  const run = `pg-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    audit = new AuditService(prisma);
    service = new MatchesService(new PrismaMatchesRepository(prisma), audit);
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

  /** Tournoi interne à 4 équipes, une étape d'élimination simple ; renvoie l'étape. */
  async function stage(): Promise<string> {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const tournament = await prisma.tournament.create({
      data: {
        name: "Coupe de test",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity: 4,
        stages: {
          create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } },
        },
        teams: { create: [1, 2, 3, 4].map((seed) => ({ name: `Équipe ${seed}`, seed })) },
      },
      include: { stages: true },
    });
    tournamentIds.push(tournament.id);
    return tournament.stages[0]!.id;
  }

  const win = [{ scores: [1, 0] as [number, number], stats: {} }];

  it("deux demies saisies en même temps : la finale reçoit les deux vainqueurs", async () => {
    const stageId = await stage();
    const { matches } = await service.generate(stageId);
    const [a, b] = matches;
    await Promise.all([
      service.enterResult(a!.id, { games: win }, admin),
      service.enterResult(b!.id, { games: win }, admin),
    ]);
    const final = (await service.listStage(stageId)).matches.find((m) => m.round === 2)!;
    expect(final.slots.map((s) => s.seed)).toEqual([1, 2]);
    expect(final.state).toBe("ready");
  });

  it("le même match saisi deux fois en même temps : une saisie passe, l'autre 409", async () => {
    const stageId = await stage();
    const [match] = (await service.generate(stageId)).matches;
    const results = await Promise.allSettled([
      service.enterResult(match!.id, { games: win }, admin),
      service.enterResult(match!.id, { games: win }, admin),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    expect(await prisma.resultEvent.count({ where: { matchId: match!.id } })).toBe(1);
  });

  it("si l'audit échoue, PostgreSQL annule tout", async () => {
    const stageId = await stage();
    const [match] = (await service.generate(stageId)).matches;
    vi.spyOn(audit, "record").mockRejectedValueOnce(new Error("panne simulée"));

    await expect(service.enterResult(match!.id, { games: win }, admin)).rejects.toThrow(
      "panne simulée",
    );

    expect(await prisma.matchGame.count({ where: { matchId: match!.id } })).toBe(0);
    expect(await prisma.resultEvent.count({ where: { matchId: match!.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { target: `match:${match!.id}` } })).toBe(0);
    const row = await prisma.match.findUniqueOrThrow({ where: { id: match!.id } });
    expect(row.status).toBe("SCHEDULED");
    const final = await prisma.match.findFirstOrThrow({ where: { stageId, round: 2 } });
    expect(final.slots).toEqual([
      expect.objectContaining({ participantId: null }),
      expect.objectContaining({ participantId: null }),
    ]);
  });
});
