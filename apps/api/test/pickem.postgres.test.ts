/**
 * Pick'em sur un vrai PostgreSQL : création refusée sans les données, réponses, résolution et
 * annulation automatiques dans le recalcul en cascade, réouverture après une correction.
 *
 * Sauté sans TEST_DATABASE_URL ; même mode d'emploi que matches.postgres.test.ts (base locale).
 */
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PickemService } from "../src/pickem/pickem.service";
import { PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Pick'em sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let pickem: PickemService;
  let admin: AuthUser;
  let fan: AuthUser;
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
    pickem = new PickemService(prisma, audit);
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
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    const games = { game: { name: { startsWith: run } } };
    await prisma.statDefinition.deleteMany({ where: games });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  /** Tournoi à 4 équipes en BO3, avec une statistique « carte » ; renvoie ses identifiants. */
  async function setup() {
    const game = await prisma.game.create({
      data: {
        name: `${run}-${tournamentIds.length}`,
        statistics: {
          create: [{ key: "carte", label: "Carte", kind: "CHOICE", choices: ["Nuit", "Aube"] }],
        },
      },
    });
    const tournament = await prisma.tournament.create({
      data: {
        name: "Coupe Pick'em",
        gameId: game.id,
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
    const stageId = tournament.stages[0]!.id;
    const generated = (await matches.generate(stageId)).matches;
    return { tournamentId: tournament.id, stageId, generated };
  }

  const games = (map: string) => [
    { scores: [1, 0] as [number, number], stats: { carte: map } },
    { scores: [1, 0] as [number, number], stats: { carte: map } },
  ];

  const input = (over: Record<string, unknown>) =>
    ({
      template: "ranking",
      title: "Qui va gagner ?",
      stageId: null,
      subject: "winner",
      points: 50,
      closesAt: "2027-01-23T09:00:00Z",
      publish: true,
      ...over,
    }) as never;

  const questionOf = async (id: string) =>
    prisma.pickemQuestion.findUniqueOrThrow({ where: { id } });

  it("refuse une question que le tournoi ne permet pas de résoudre", async () => {
    const { tournamentId } = await setup();
    await expect(
      pickem.create(tournamentId, input({ template: "most_picked", subject: "personnage" }), admin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("résout, attribue les points puis rouvre la question après une correction", async () => {
    const { tournamentId, stageId, generated } = await setup();
    await pickem.create(tournamentId, input({}), admin);
    await pickem.create(
      tournamentId,
      input({ template: "most_picked", subject: "carte", title: "Carte la plus jouée ?" }),
      admin,
    );
    const questions = await prisma.pickemQuestion.findMany({ where: { tournamentId } });
    const winnerQ = questions.find((q) => q.template === "RANKING")!;
    const mapQ = questions.find((q) => q.template === "MOST_PICKED")!;

    const teams = await prisma.team.findMany({ where: { tournamentId }, orderBy: { seed: "asc" } });
    const first = teams[0]!;
    const second = teams[1]!;
    await prisma.pickemAnswer.createMany({
      data: [
        { questionId: winnerQ.id, userId: fan.id, value: { optionId: first.id } },
        { questionId: mapQ.id, userId: fan.id, value: { optionId: "Aube" } },
      ],
    });

    // Les demies puis la finale : l'équipe 1 gagne tout, sur la carte « Nuit »
    for (const m of generated.filter((g) => g.round === 1)) {
      await matches.enterResult(m.id, { games: games("Nuit") }, admin);
    }
    expect((await questionOf(winnerQ.id)).status).toBe("OPEN");
    const finale = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    await matches.enterResult(finale.id, { games: games("Nuit") }, admin);

    const won = await questionOf(winnerQ.id);
    expect(won.status).toBe("RESOLVED");
    expect(won.answer).toEqual({ correctOptionIds: [first.id] });
    expect(
      (await prisma.pickemAnswer.findFirstOrThrow({ where: { questionId: winnerQ.id } })).points,
    ).toBe(50);
    // « Aube » n'a jamais été jouée : réponse fausse, 0 point
    expect((await questionOf(mapQ.id)).status).toBe("RESOLVED");
    expect(
      (await prisma.pickemAnswer.findFirstOrThrow({ where: { questionId: mapQ.id } })).points,
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { target: `pickem:${winnerQ.id}`, action: "pickem.resolved" },
      }),
    ).toBe(1);

    // Les réponses sont closes une fois la portée jouée
    await expect(pickem.answer(fan, winnerQ.id, second.id)).rejects.toBeInstanceOf(
      ConflictException,
    );

    // Correction de la finale : l'équipe 2 l'emporte, la question change de bonne réponse
    await matches.correctResult(
      finale.id,
      {
        games: [
          { scores: [0, 1], stats: { carte: "Nuit" } },
          { scores: [0, 1], stats: { carte: "Nuit" } },
        ],
        reason: "Erreur de saisie",
        confirmInvalidation: true,
      },
      admin,
    );
    const corrected = await questionOf(winnerQ.id);
    expect(corrected.status).toBe("RESOLVED");
    expect(
      (await prisma.pickemAnswer.findFirstOrThrow({ where: { questionId: winnerQ.id } })).points,
    ).toBe(0);
  });

  it("annule une question dont la statistique n'a jamais été relevée", async () => {
    const { tournamentId, stageId, generated } = await setup();
    await pickem.create(
      tournamentId,
      input({ template: "most_picked", subject: "carte", title: "Carte la plus jouée ?" }),
      admin,
    );
    for (const m of generated.filter((g) => g.round === 1)) {
      await matches.enterResult(
        m.id,
        {
          games: [
            { scores: [1, 0], stats: {} },
            { scores: [1, 0], stats: {} },
          ],
        },
        admin,
      );
    }
    const finale = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    await matches.enterResult(
      finale.id,
      {
        games: [
          { scores: [1, 0], stats: {} },
          { scores: [1, 0], stats: {} },
        ],
      },
      admin,
    );
    const q = await prisma.pickemQuestion.findFirstOrThrow({ where: { tournamentId } });
    expect(q.status).toBe("CANCELLED");
    const feed = await pickem.feed(undefined);
    expect(feed.questions.find((x) => x.id === q.id)).toMatchObject({
      status: "cancelled",
      cancelReason: expect.stringContaining("relevée"),
    });
  });

  it("ne propose rien sur les statistiques d'un tournoi importé", async () => {
    const { tournamentId } = await setup();
    await prisma.tournament.update({ where: { id: tournamentId }, data: { source: "STARTGG" } });
    await expect(
      pickem.create(tournamentId, input({ template: "most_picked", subject: "carte" }), admin),
    ).rejects.toThrow(/relevée/);
    const overview = await pickem.overview(tournamentId);
    expect(overview.statistics).toEqual([]);
  });

  it("prévient les participants : points gagnés, puis annulation", async () => {
    const { tournamentId, stageId, generated } = await setup();
    await pickem.create(tournamentId, input({ points: 40 }), admin);
    await pickem.create(
      tournamentId,
      input({ template: "yes_no", subject: "top_seed_wins", title: "Le favori gagne ?" }),
      admin,
    );
    const [winnerQ, yesNoQ] = await Promise.all(
      ["RANKING", "YES_NO"].map((template) =>
        prisma.pickemQuestion.findFirstOrThrow({
          where: { tournamentId, template: template as never },
        }),
      ),
    );
    const team = await prisma.team.findFirstOrThrow({ where: { tournamentId, seed: 1 } });
    await pickem.answer(fan, winnerQ!.id, team.id);
    await pickem.answer(fan, yesNoQ!.id, "yes");
    for (const m of generated.filter((g) => g.round === 1)) {
      await matches.enterResult(m.id, { games: games("Nuit") }, admin);
    }
    const finale = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    await matches.enterResult(finale.id, { games: games("Nuit") }, admin);

    const inbox = await prisma.notification.findMany({ where: { userId: fan.id } });
    const resolved = inbox.filter(
      (n) =>
        n.type === "PICKEM_RESOLVED" &&
        (n.payload as { tournamentId: string }).tournamentId === tournamentId,
    );
    expect(resolved).toHaveLength(2);
    expect(resolved.map((n) => (n.payload as { points: number }).points).sort()).toEqual([40, 50]);

    const extra = await setup();
    await pickem.create(extra.tournamentId, input({}), admin);
    const q = await prisma.pickemQuestion.findFirstOrThrow({
      where: { tournamentId: extra.tournamentId },
    });
    const t = await prisma.team.findFirstOrThrow({ where: { tournamentId: extra.tournamentId } });
    await pickem.answer(fan, q.id, t.id);
    await pickem.cancel(q.id, { reason: "Match rejoué." }, admin);
    const cancelled = (
      await prisma.notification.findMany({ where: { userId: fan.id, type: "PICKEM_CANCELLED" } })
    ).find((n) => (n.payload as { questionId: string }).questionId === q.id)!;
    expect(cancelled.payload).toMatchObject({ questionId: q.id, reason: "Match rejoué." });
  });

  it("annulation par un administrateur : motif, points effacés, journal", async () => {
    const { tournamentId } = await setup();
    await pickem.create(tournamentId, input({}), admin);
    const q = await prisma.pickemQuestion.findFirstOrThrow({ where: { tournamentId } });
    const team = await prisma.team.findFirstOrThrow({ where: { tournamentId } });
    await pickem.answer(fan, q.id, team.id);
    const res = await pickem.cancel(q.id, { reason: "Match rejoué" }, admin);
    expect(res.message).toContain("1 participants");
    expect((await questionOf(q.id)).status).toBe("CANCELLED");
    await expect(pickem.cancel(q.id, { reason: "Encore" }, admin)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(
      await prisma.auditLog.count({
        where: { target: `pickem:${q.id}`, action: "pickem.cancelled" },
      }),
    ).toBe(1);
  });
});
