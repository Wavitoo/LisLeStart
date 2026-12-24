/**
 * Lectures ajoutées par l'issue #175 sur PostgreSQL : participants et classement publics, vues du
 * back-office. Sauté sans TEST_DATABASE_URL (voir matches.postgres.test.ts).
 */
import { NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminService } from "../src/admin/admin.service";
import { AuditService } from "../src/audit/audit.service";
import type { Clock } from "../src/common/clock";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PrismaService } from "../src/prisma/prisma.service";
import { PublicTournamentsService } from "../src/tournaments/public-tournaments.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("lectures publiques et back-office (#175) sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let tournaments: PublicTournamentsService;
  let admin: AdminService;
  let actor: AuthUser;
  const run = `ar-${Date.now().toString(36)}`;
  const clock: Clock = { now: () => new Date("2027-01-23T12:00:00Z") };
  const ids: string[] = [];

  beforeAll(async () => {
    if (!["localhost", "127.0.0.1", "::1", "db"].includes(new URL(url!).hostname)) {
      throw new Error("TEST_DATABASE_URL doit viser une base locale.");
    }
    prisma = new PrismaService({ datasourceUrl: url });
    const audit = new AuditService(prisma);
    const repository = new PrismaMatchesRepository(prisma);
    matches = new MatchesService(repository, audit, new StageRecomputeService(audit));
    tournaments = new PublicTournamentsService(prisma, clock, repository);
    admin = new AdminService(prisma, tournaments, undefined, clock);
    const u = await prisma.user.create({
      data: {
        email: `${run}@example.test`,
        displayName: "Admin de test",
        passwordHash: "pas-un-vrai-hash",
        role: "ADMIN",
      },
    });
    actor = { id: u.id, email: u.email, displayName: u.displayName, role: "admin" };
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: ids } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  async function tournament(isPublic = true) {
    const game = await prisma.game.create({ data: { name: `${run}-${ids.length}` } });
    const t = await prisma.tournament.create({
      data: {
        name: `Coupe ${run}`,
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONLINE",
        isPublic,
        capacity: 4,
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } } },
        teams: { create: [1, 2, 3, 4].map((i) => ({ name: `Équipe ${i}`, seed: i })) },
      },
      include: { stages: true },
    });
    ids.push(t.id);
    await matches.generate(t.stages[0]!.id);
    return t;
  }

  /** Joue tous les matchs jouables : le premier emplacement gagne. */
  async function playAll(stageId: string) {
    for (;;) {
      const ready = (await matches.listStage(stageId)).matches.find(
        (m) => m.state === "ready" && m.status !== "done",
      );
      if (!ready) return;
      await matches.enterResult(ready.id, { games: [{ scores: [1, 0], stats: {} }] }, actor);
    }
  }

  it("participants : têtes de série dans l'ordre, check-in en attente, privé introuvable", async () => {
    const t = await tournament();
    const { participantMode, participants } = await tournaments.participants(t.id);
    expect(participantMode).toBe("solo");
    expect(participants.map((p) => [p.name, p.seed, p.checkIn])).toEqual([
      ["Équipe 1", 1, "pending"],
      ["Équipe 2", 2, "pending"],
      ["Équipe 3", 3, "pending"],
      ["Équipe 4", 4, "pending"],
    ]);
    const hidden = await tournament(false);
    await expect(tournaments.participants(hidden.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("classement : vide tant que l'élimination n'est pas finie, puis le vainqueur premier", async () => {
    const t = await tournament();
    expect((await tournaments.standings(t.id)).stages[0]?.groups).toEqual([]);
    await playAll(t.stages[0]!.id);
    const [stage] = (await tournaments.standings(t.id)).stages;
    expect(stage).toMatchObject({ stageName: "Phase 1", format: "single_elimination" });
    const top = stage!.groups[0]!.rows[0]!;
    expect(top).toMatchObject({ rank: 1, name: "Équipe 1", wins: 2, losses: 0, points: null });
  });

  it("back-office : tournoi privé listé et détaillé, réglages des pronostics, synchro", async () => {
    const t = await tournament(false);
    expect((await admin.tournaments()).map((x) => x.id)).toContain(t.id);
    const detail = await admin.tournament(t.id);
    expect(detail.tournament).toMatchObject({ id: t.id, readOnly: false, sourceUrl: null });
    expect(detail.matches.map((m) => m.roundLabel)).toEqual([
      "Demi-finales",
      "Demi-finales",
      "Finale",
    ]);
    expect(detail.checkIn).toBeNull();
    expect(detail.seeding).toBe("auto");
    const [settings] = await admin.predictionSettings(t.id);
    expect(settings).toMatchObject({ stageName: "Phase 1", matchMode: true, bracketMode: false });
    expect(typeof settings!.points).toBe("number");
    await expect(admin.predictionSettings("inconnu")).rejects.toBeInstanceOf(NotFoundException);
    const overview = await admin.overview();
    expect(overview.tournaments.map((x) => x.id)).toContain(t.id);
    expect(Array.isArray(await admin.disputes())).toBe(true);
    expect((await admin.startgg()).rateLimit).toBeNull();
  });
});
