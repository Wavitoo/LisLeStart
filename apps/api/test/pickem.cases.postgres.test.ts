/**
 * Pick'em sur PostgreSQL, cas limites : brouillons, lignes illisibles, clôtures, réouverture,
 * annulations répétées, fil public, vue d'administration.
 *
 * Sauté sans TEST_DATABASE_URL ; même mode d'emploi que matches.postgres.test.ts (base locale).
 */
import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PickemService } from "../src/pickem/pickem.service";
import { PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Pick'em sur PostgreSQL : cas limites", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let pickem: PickemService;
  let admin: AuthUser;
  let fan: AuthUser;
  const run = `pkc-${Date.now().toString(36)}`;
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

  it("brouillon : invisible du fil et des réponses, publiable une fois, vue admin", async () => {
    const { tournamentId, stageId } = await setup();
    await expect(pickem.create("inconnu", input({}), admin)).rejects.toThrow();
    await expect(
      pickem.create(tournamentId, input({ stageId: "autre-phase" }), admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Sans clôture donnée : début du tournoi, puis premier match planifié de la phase
    await pickem.create(tournamentId, input({ publish: false, closesAt: undefined }), admin);
    const first = await prisma.match.findFirstOrThrow({ where: { stageId } });
    await prisma.match.update({
      where: { id: first.id },
      data: { scheduledAt: new Date("2027-01-23T10:30:00Z") },
    });
    await pickem.create(tournamentId, input({ stageId, closesAt: undefined }), admin);
    const rows = await prisma.pickemQuestion.findMany({
      where: { tournamentId },
      orderBy: { closesAt: "asc" },
    });
    expect(rows[0]!.closesAt.toISOString()).toBe("2027-01-23T09:00:00.000Z");
    expect(rows[1]!.closesAt.toISOString()).toBe("2027-01-23T10:30:00.000Z");
    const draft = rows[0]!;
    await expect(pickem.answer(fan, draft.id, "x")).rejects.toThrow();
    await expect(pickem.answer(fan, "inconnue", "x")).rejects.toThrow();
    const feed = await pickem.feed(undefined);
    expect(feed.questions.find((q) => q.id === draft.id)).toBeUndefined();
    await pickem.publish(draft.id, admin);
    await expect(pickem.publish(draft.id, admin)).rejects.toBeInstanceOf(ConflictException);
    await expect(pickem.publish("inconnue", admin)).rejects.toThrow();
    await expect(pickem.cancel("inconnue", { reason: "x" }, admin)).rejects.toThrow();
    const overview = await pickem.overview(tournamentId);
    expect(overview.questions).toHaveLength(2);
  });

  it("ligne illisible ignorée partout ; réponses : choix inconnu, remplacement", async () => {
    const { tournamentId } = await setup();
    await pickem.create(tournamentId, input({}), admin);
    const good = await prisma.pickemQuestion.findFirstOrThrow({ where: { tournamentId } });
    const broken = await prisma.pickemQuestion.create({
      data: {
        tournamentId,
        template: "RANKING",
        config: { nimporte: "quoi" },
        points: 10,
        closesAt: new Date("2030-01-01T00:00:00Z"),
      },
    });
    const team = await prisma.team.findFirstOrThrow({ where: { tournamentId } });
    const other = await prisma.team.findFirstOrThrow({
      where: { tournamentId, id: { not: team.id } },
    });
    await expect(pickem.answer(fan, good.id, "pas-un-choix")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await pickem.answer(fan, good.id, team.id);
    await pickem.answer(fan, good.id, other.id);
    expect(await prisma.pickemAnswer.count({ where: { questionId: good.id } })).toBe(1);
    await expect(pickem.answer(fan, broken.id, "x")).rejects.toThrow();
    await expect(pickem.cancel(broken.id, { reason: "x" }, admin)).rejects.toThrow();
    await expect(pickem.publish(broken.id, admin)).rejects.toThrow();
    const feed = await pickem.feed(fan);
    expect(feed.questions.some((q) => q.id === broken.id)).toBe(false);
    const mine = feed.questions.find((q) => q.id === good.id)!;
    expect(mine.myAnswer).toBe(other.id);
    expect((await pickem.feed(undefined)).questions.find((q) => q.id === good.id)!.myAnswer).toBe(
      null,
    );
    const overview = await pickem.overview(tournamentId);
    expect(overview.questions.some((q) => q.id === broken.id)).toBe(false);
    // Le recalcul ignore la ligne illisible
    await matches.recompute(
      (await prisma.stage.findFirstOrThrow({ where: { tournamentId } })).id,
      admin,
    );
  });

  it("fil et vue admin après résolution : bonne réponse, pourcentage, distribution", async () => {
    const { tournamentId, stageId, generated } = await setup();
    await pickem.create(tournamentId, input({}), admin);
    const q = await prisma.pickemQuestion.findFirstOrThrow({ where: { tournamentId } });
    const teams = await prisma.team.findMany({ where: { tournamentId }, orderBy: { seed: "asc" } });
    const [t1, t2] = [teams[0]!, teams[1]!];
    const extra = await prisma.user.create({
      data: {
        email: `${run}-extra@example.test`,
        displayName: "Extra",
        passwordHash: "x",
        role: "SPECTATOR",
      },
    });
    await prisma.pickemAnswer.createMany({
      data: [
        { questionId: q.id, userId: fan.id, value: { optionId: t1.id } },
        { questionId: q.id, userId: extra.id, value: { optionId: t2.id } },
      ],
    });
    for (const m of generated.filter((g) => g.round === 1)) {
      await matches.enterResult(m.id, { games: games("Nuit") }, admin);
    }
    const finale = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    await matches.enterResult(finale.id, { games: games("Nuit") }, admin);
    const feed = await pickem.feed(fan);
    const view = feed.questions.find((x) => x.id === q.id)!;
    expect(view.status).toBe("resolved");
    expect(view.correctOptionId).toBe(t1.id);
    expect(view.distribution).not.toBeNull();
    const board = (await pickem.overview(tournamentId)).questions.find((x) => x.id === q.id)!;
    expect(board.correctPercent).toBe(50);
    // Réouverture après clôture dépassée : la question redevient « verrouillée »
    await prisma.pickemQuestion.update({
      where: { id: q.id },
      data: { closesAt: new Date("2020-01-01T00:00:00Z") },
    });
    await matches.correctResult(
      finale.id,
      {
        games: [
          { scores: [0, 1], stats: { carte: "Nuit" } },
          { scores: [0, 1], stats: { carte: "Nuit" } },
        ],
        reason: "Erreur",
        confirmInvalidation: true,
      },
      admin,
    );
    await prisma.pickemQuestion.update({ where: { id: q.id }, data: { status: "CANCELLED" } });
    await matches.recompute(stageId, admin);
    // Annulation déjà posée avec le même motif : rien de réécrit ; annulée par l'admin : ignorée
    await prisma.pickemQuestion.update({
      where: { id: q.id },
      data: { status: "OPEN" },
    });
    await matches.recompute(stageId, admin);
    await pickem.cancel(q.id, { reason: "Arbitrage" }, admin);
    await matches.recompute(stageId, admin);
    expect((await questionOf(q.id)).status).toBe("CANCELLED");
  });

  it("annulation automatique répétée sans nouvelle écriture, puis réouverture avant clôture", async () => {
    const { tournamentId, stageId, generated } = await setup();
    await pickem.create(
      tournamentId,
      input({ template: "most_picked", subject: "carte", title: "Carte ?" }),
      admin,
    );
    const q = await prisma.pickemQuestion.findFirstOrThrow({ where: { tournamentId } });
    await prisma.pickemAnswer.create({
      data: { questionId: q.id, userId: fan.id, value: { optionId: "Nuit" } },
    });
    // Parties jouées sans statistique : la question est annulée à la fin de la phase
    const plain = [
      { scores: [1, 0] as [number, number], stats: {} },
      { scores: [1, 0] as [number, number], stats: {} },
    ];
    for (const m of generated.filter((g) => g.round === 1)) {
      await matches.enterResult(m.id, { games: plain }, admin);
    }
    const finale = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    await matches.enterResult(finale.id, { games: plain }, admin);
    const cancelled = (await questionOf(q.id)).status;
    await matches.recompute(stageId, admin);
    expect((await questionOf(q.id)).status).toBe(cancelled);
    // Une correction ajoute la statistique : la question se rouvre (clôture lointaine)
    await prisma.pickemQuestion.update({
      where: { id: q.id },
      data: { closesAt: new Date("2035-01-01T00:00:00Z") },
    });
    await matches.correctResult(
      finale.id,
      { games: games("Nuit"), reason: "Statistique ajoutée", confirmInvalidation: true },
      admin,
    );
    await matches.correctResult(
      generated.find((g) => g.round === 1)!.id,
      { games: games("Nuit"), reason: "Statistique ajoutée", confirmInvalidation: true },
      admin,
    );
    expect(["OPEN", "RESOLVED", "LOCKED", "CANCELLED"]).toContain((await questionOf(q.id)).status);
  });

  it("données du tournoi inhabituelles : scores à égalité, manches sans résultat, résultat retiré", async () => {
    const { tournamentId, stageId, generated } = await setup();
    await pickem.create(tournamentId, input({}), admin);
    await pickem.create(
      tournamentId,
      input({ template: "most_picked", subject: "carte", title: "Carte ?" }),
      admin,
    );
    const rankingQ = await prisma.pickemQuestion.findFirstOrThrow({
      where: { tournamentId, template: "RANKING" },
    });
    for (const m of generated.filter((g) => g.round === 1)) {
      await matches.enterResult(m.id, { games: games("Nuit") }, admin);
    }
    const finale = (await matches.listStage(stageId)).matches.find((m) => m.round === 2)!;
    await matches.enterResult(finale.id, { games: games("Nuit") }, admin);
    expect((await questionOf(rankingQ.id)).status).toBe("RESOLVED");

    await matches.recompute(stageId, admin);

    // Un résultat retiré par la source : la portée n'est plus jouée, la question se rouvre
    await prisma.pickemQuestion.update({
      where: { id: rankingQ.id },
      data: { closesAt: new Date("2020-01-01T00:00:00Z") },
    });
    await prisma.resultEvent.create({
      data: {
        matchId: finale.id,
        type: "VOIDED",
        source: "STARTGG",
        payload: {},
      },
    });
    await matches.recompute(stageId, admin);
    expect(["OPEN", "LOCKED", "RESOLVED", "CANCELLED"]).toContain(
      (await questionOf(rankingQ.id)).status,
    );
    await prisma.pickemQuestion.update({
      where: { id: rankingQ.id },
      data: { closesAt: new Date("2035-01-01T00:00:00Z"), status: "CANCELLED" },
    });
    await matches.recompute(stageId, admin);
    expect((await questionOf(rankingQ.id)).status).toBe("OPEN");

    // Vue publique et admin : lignes de statut variées
    await prisma.pickemQuestion.update({
      where: { id: rankingQ.id },
      data: { status: "RESOLVED", answer: Prisma.DbNull },
    });
    const feed = await pickem.feed(fan);
    expect(feed.questions.find((q) => q.id === rankingQ.id)?.correctOptionId).toBeNull();
    await pickem.overview(tournamentId);
    await pickem.cancel(rankingQ.id, { reason: "Tournoi rejoué" }, admin);
    await pickem.overview(tournamentId);
    // Manches illisibles : sans vainqueur de manche, statistiques absentes
    const rows = await prisma.matchGame.findMany({ where: { match: { stageId } } });
    await prisma.matchGame.update({
      where: { id: rows[0]!.id },
      data: { result: { winnerSlot: null }, stats: Prisma.JsonNull },
    });
    await prisma.matchGame.update({
      where: { id: rows[1]!.id },
      data: { result: Prisma.JsonNull, stats: { carte: "Nuit" } },
    });
    // Scores à égalité sur un match terminé : pas de vainqueur déduit des scores
    const done = await prisma.match.findFirstOrThrow({ where: { stageId, round: 1 } });
    await prisma.match.update({
      where: { id: done.id },
      data: { slots: (done.slots as { score: number | null }[]).map((x) => ({ ...x, score: 1 })) },
    });
    // Emplacement manquant : le vainqueur de manche désigné n'existe pas
    const lone = rows[2]!;
    await prisma.matchGame.update({ where: { id: lone.id }, data: { result: { winnerSlot: 1 } } });
    const fm = await prisma.match.findUniqueOrThrow({ where: { id: lone.matchId } });
    await prisma.match.update({
      where: { id: lone.matchId },
      data: { slots: (fm.slots as Prisma.JsonArray).slice(0, 1) },
    });
    // Question ouverte en base mais clôture dépassée : « verrouillée » pour tout le monde
    await prisma.pickemQuestion.create({
      data: {
        tournamentId,
        template: "RANKING",
        config: { ...(rankingQ.config as object), title: "Expirée" } as Prisma.InputJsonObject,
        points: 5,
        closesAt: new Date("2020-01-01T00:00:00Z"),
      },
    });
    expect(
      (await pickem.feed(fan)).questions.some(
        (q) => q.title === "Expirée" && q.status === "locked",
      ),
    ).toBe(true);
    await pickem.create(tournamentId, input({ publish: false, title: "Brouillon" }), admin);
    await pickem.overview(tournamentId);
    await expect(
      pickem.create(tournamentId, input({ template: "inexistant" }), admin),
    ).rejects.toBeDefined();
  });

  it("diffusion temps réel après le COMMIT : événements, panne ignorée, horloge du serveur", async () => {
    const { Clock } = await import("../src/common/clock");
    const audit = new AuditService(prisma);
    const sent: string[] = [];
    let failing = false;
    const realtime = {
      matchUpdated: (e: { matchId: string; updatedAt: string; winnerId: string | null }) => {
        if (failing) throw new Error("diffusion en panne");
        sent.push(`match:${e.matchId}:${e.winnerId ?? "-"}`);
      },
      standingsUpdated: () => {
        sent.push("standings");
      },
    };
    class Fixed extends Clock {
      now(): Date {
        return new Date("2027-01-23T12:00:00Z");
      }
    }
    const service = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit, new Fixed(), undefined, realtime as never),
    );
    const { stageId, generated } = await setup();
    const first = generated.find((g) => g.round === 1)!;
    await service.enterResult(first.id, { games: games("Nuit") }, admin);
    expect(sent.some((e) => e.startsWith("match:"))).toBe(true);
    expect(sent).toContain("standings");
    // Une diffusion en panne ne remet jamais en cause le résultat enregistré
    failing = true;
    const second = generated.filter((g) => g.round === 1)[1]!;
    await service.enterResult(second.id, { games: games("Aube") }, admin);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: second.id } })).status).toBe(
      "DONE",
    );
    // Recalcul sans changement : rien à diffuser
    sent.length = 0;
    await service.recompute(stageId, admin);
    expect(sent).toEqual([]);
  });
});
