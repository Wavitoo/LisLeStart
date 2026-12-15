/**
 * Qualifications et génération d'une phase (#43) sur un vrai PostgreSQL : ROLLBACK de la
 * transaction (matchs, réglages de phase et audit) et regénération en place.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/qualification.postgres.test.ts
 */
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { Clock } from "../src/common/clock";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PrismaService } from "../src/prisma/prisma.service";
import { PrismaQualificationRepository } from "../src/qualification/qualification.repository";
import { QualificationService } from "../src/qualification/qualification.service";

const url = process.env.TEST_DATABASE_URL;

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

class FixedClock extends Clock {
  now(): Date {
    return new Date("2026-12-14T18:00:00.000Z");
  }
}

describe.skipIf(!url)("qualifications sur PostgreSQL", () => {
  let prisma: PrismaService;
  let audit: AuditService;
  let matches: MatchesService;
  let qualification: QualificationService;
  let admin: AuthUser;
  const run = `pg-q-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    audit = new AuditService(prisma);
    const recompute = new StageRecomputeService(audit);
    matches = new MatchesService(new PrismaMatchesRepository(prisma), audit, recompute);
    qualification = new QualificationService(
      new PrismaQualificationRepository(prisma),
      audit,
      recompute,
      new FixedClock(),
    );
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

  /** 8 équipes : élimination simple (top 4 qualifiés) puis élimination simple. */
  async function tournament(): Promise<{ source: string; target: string }> {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const created = await prisma.tournament.create({
      data: {
        name: "Coupe de test",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity: 8,
        stages: {
          create: [
            { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1, qualifiers: 4 } },
            { order: 2, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } },
          ],
        },
        teams: {
          create: Array.from({ length: 8 }, (_, i) => ({ name: `Équipe ${i + 1}`, seed: i + 1 })),
        },
      },
      include: { stages: { orderBy: { order: "asc" } } },
    });
    tournamentIds.push(created.id);
    const [source, target] = created.stages;
    // Phase source jouée : la meilleure tête de série gagne toujours.
    await matches.generate(source!.id);
    for (;;) {
      const ready = (await matches.listStage(source!.id)).matches.find((m) => m.state === "ready");
      if (!ready) break;
      const winner = (ready.slots[0]!.seed ?? 99) < (ready.slots[1]!.seed ?? 99) ? 0 : 1;
      const scores: [number, number] = winner === 0 ? [1, 0] : [0, 1];
      await matches.enterResult(ready.id, { games: [{ scores, stats: {} }] }, admin);
    }
    await qualification.setQualification(
      target!.id,
      {
        sourceStageId: source!.id,
        rule: { kind: "top_overall", count: 4 },
        placement: { kind: "seeded" },
        tiebreaks: [],
      },
      admin,
    );
    return { source: source!.id, target: target!.id };
  }

  it("si l'audit échoue, PostgreSQL annule tout : aucun match, réglages inchangés", async () => {
    const { target } = await tournament();
    const before = await prisma.stage.findUniqueOrThrow({ where: { id: target } });
    vi.spyOn(audit, "record").mockRejectedValueOnce(new Error("panne simulée"));
    await expect(qualification.generate(target, false, admin)).rejects.toThrow("panne simulée");
    expect(await prisma.match.count({ where: { stageId: target } })).toBe(0);
    const after = await prisma.stage.findUniqueOrThrow({ where: { id: target } });
    expect(after.settings).toEqual(before.settings);
    expect(
      await prisma.auditLog.count({
        where: { target: `stage:${target}`, action: "stage.generated" },
      }),
    ).toBe(0);
  });

  it("génération puis regénération : mêmes identifiants de match, nouveau placement", async () => {
    const { target } = await tournament();
    const first = await qualification.generate(target, false, admin);
    expect(first).toMatchObject({ regenerated: false, matchCount: 3 });
    const ids = (
      await prisma.match.findMany({ where: { stageId: target }, orderBy: { id: "asc" } })
    ).map((m) => m.id);
    await qualification.setSeeding(
      target,
      {
        mode: "MANUAL",
        order: first.seeds.map((s) => s.teamId).reverse(),
        confirmInvalidation: false,
      },
      admin,
    );
    const after = await prisma.match.findMany({
      where: { stageId: target },
      orderBy: { id: "asc" },
    });
    expect(after.map((m) => m.id)).toEqual(ids);
    const audit = await prisma.auditLog.findMany({ where: { target: `stage:${target}` } });
    expect(audit.map((a) => a.action).sort()).toEqual([
      "stage.generated",
      "stage.generated",
      "stage.qualification.changed",
      "stage.seeding.changed",
    ]);
  });
});
