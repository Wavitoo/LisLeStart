/**
 * Pick'em sur un vrai PostgreSQL, côté lecture et erreurs : brouillon, publication, réponses
 * refusées, flux public, répartition après clôture, annulation. Sauté sans TEST_DATABASE_URL.
 */
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PickemService } from "../src/pickem/pickem.service";
import { PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Pick'em : lecture, réponses et chemins d'erreur sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let pickem: PickemService;
  let admin: AuthUser;
  let fan: AuthUser;
  let other: AuthUser;
  let clock = new Date("2027-01-01T00:00:00Z");
  const run = `pk-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(async () => {
    if (!["localhost", "127.0.0.1", "::1", "db"].includes(new URL(url!).hostname)) {
      throw new Error("TEST_DATABASE_URL doit viser une base locale.");
    }
    prisma = new PrismaService({ datasourceUrl: url });
    const audit = new AuditService(prisma);
    matches = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit),
    );
    pickem = new PickemService(prisma, audit, { now: () => clock });
    const mk = async (suffix: string, role: "ADMIN" | "SPECTATOR") => {
      const u = await prisma.user.create({
        data: {
          email: `${run}-${suffix}@example.test`,
          displayName: `${suffix} de test`,
          passwordHash: "pas-un-vrai-hash",
          role,
        },
      });
      return {
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        role: role.toLowerCase(),
      } as AuthUser;
    };
    admin = await mk("admin", "ADMIN");
    fan = await mk("fan", "SPECTATOR");
    other = await mk("other", "SPECTATOR");
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    const games = { game: { name: { startsWith: run } } };
    await prisma.statDefinition.deleteMany({ where: games });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  async function setup(isPublic = true) {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const tournament = await prisma.tournament.create({
      data: {
        name: "Coupe lecture",
        gameId: game.id,
        isPublic,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity: 4,
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 3 } } },
        teams: { create: [1, 2, 3, 4].map((i) => ({ name: `Équipe ${i}`, seed: i })) },
      },
      include: { stages: true },
    });
    tournamentIds.push(tournament.id);
    await matches.generate(tournament.stages[0]!.id);
    return { tournamentId: tournament.id, stageId: tournament.stages[0]!.id };
  }

  const input = (over: Record<string, unknown> = {}) =>
    ({
      template: "ranking",
      title: "Qui va gagner ?",
      stageId: null,
      subject: "winner",
      points: 50,
      closesAt: "2027-01-10T09:00:00Z",
      publish: true,
      ...over,
    }) as never;

  const firstOf = (tournamentId: string) =>
    prisma.pickemQuestion.findFirstOrThrow({ where: { tournamentId } });

  it("brouillon : invisible du public, publié ensuite une seule fois", async () => {
    const { tournamentId } = await setup();
    await pickem.create(tournamentId, input({ publish: false }), admin);
    const q = await firstOf(tournamentId);
    const hidden = (await pickem.feed(undefined)).questions.filter((x) => x.id === q.id);
    expect(hidden).toEqual([]);
    const team = await prisma.team.findFirstOrThrow({ where: { tournamentId } });
    await expect(pickem.answer(fan, q.id, team.id)).rejects.toBeInstanceOf(NotFoundException);

    expect((await pickem.publish(q.id, admin)).message).toMatch(/publiée/);
    await expect(pickem.publish(q.id, admin)).rejects.toBeInstanceOf(ConflictException);
    await expect(pickem.publish("inconnue", admin)).rejects.toBeInstanceOf(NotFoundException);
    expect((await pickem.feed(undefined)).questions.some((x) => x.id === q.id)).toBe(true);
  });

  it("réponses : choix invalide, question inconnue, tournoi privé, remplacement, clôture", async () => {
    const { tournamentId } = await setup();
    await pickem.create(tournamentId, input(), admin);
    const q = await firstOf(tournamentId);
    const teams = await prisma.team.findMany({ where: { tournamentId }, orderBy: { seed: "asc" } });

    await expect(pickem.answer(fan, q.id, "nimporte")).rejects.toBeInstanceOf(BadRequestException);
    await expect(pickem.answer(fan, "inconnue", teams[0]!.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await pickem.answer(fan, q.id, teams[0]!.id);
    await pickem.answer(fan, q.id, teams[1]!.id);
    expect(await prisma.pickemAnswer.count({ where: { questionId: q.id } })).toBe(1);

    const mine = (await pickem.feed(fan)).questions.find((x) => x.id === q.id)!;
    expect(mine.myAnswer).toBe(teams[1]!.id);
    expect(mine.distribution).toBeNull();
    expect(
      (await pickem.feed(undefined)).questions.find((x) => x.id === q.id)!.myAnswer,
    ).toBeNull();

    clock = new Date("2027-01-11T00:00:00Z");
    await expect(pickem.answer(fan, q.id, teams[0]!.id)).rejects.toBeInstanceOf(ConflictException);
    const closed = (await pickem.feed(other)).questions.find((x) => x.id === q.id)!;
    expect(closed.status).toBe("locked");
    expect(closed.myAnswer).toBeNull();
    expect(closed.distribution?.reduce((n, d) => n + d.percent, 0)).toBe(100);
    clock = new Date("2027-01-01T00:00:00Z");

    const priv = await setup(false);
    await pickem.create(priv.tournamentId, input(), admin);
    const pq = await firstOf(priv.tournamentId);
    await expect(pickem.answer(fan, pq.id, teams[0]!.id)).rejects.toBeInstanceOf(NotFoundException);
    expect((await pickem.feed(fan)).questions.some((x) => x.id === pq.id)).toBe(false);
  });

  it("vue admin et création : tournoi inconnu, phase étrangère, vue avec réponses", async () => {
    const { tournamentId } = await setup();
    await expect(pickem.overview("inconnu")).rejects.toBeInstanceOf(NotFoundException);
    await expect(pickem.create("inconnu", input(), admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      pickem.create(tournamentId, input({ stageId: "autre-phase" }), admin),
    ).rejects.toBeInstanceOf(BadRequestException);

    await pickem.create(tournamentId, input(), admin);
    const q = await firstOf(tournamentId);
    const team = await prisma.team.findFirstOrThrow({ where: { tournamentId } });
    await pickem.answer(fan, q.id, team.id);
    const view = await pickem.overview(tournamentId);
    expect(view.questions).toHaveLength(1);
    expect(view.questions[0]).toMatchObject({ answerCount: 1 });
    expect(view.stages).toHaveLength(1);
  });

  it("annulation : inconnue, puis une seule fois", async () => {
    const { tournamentId } = await setup();
    await pickem.create(tournamentId, input(), admin);
    const q = await firstOf(tournamentId);
    await expect(pickem.cancel("inconnue", { reason: "Test" }, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await pickem.cancel(q.id, { reason: "Erreur de saisie." }, admin);
    await expect(pickem.cancel(q.id, { reason: "Encore" }, admin)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const view = (await pickem.feed(undefined)).questions.find((x) => x.id === q.id)!;
    expect(view).toMatchObject({ status: "cancelled", cancelReason: "Erreur de saisie." });
  });
});
