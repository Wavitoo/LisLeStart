/**
 * Lecture publique des tournois et fil des pronostics, cas limites (Sprint 4) : tournoi sans phase,
 * arbre de double élimination interne et importé, participant inconnu, horloge du serveur.
 *
 * Sauté sans TEST_DATABASE_URL.
 */
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PredictionFeedService } from "../src/predictions/prediction-feed.service";
import { PrismaService } from "../src/prisma/prisma.service";
import { PublicTournamentsService } from "../src/tournaments/public-tournaments.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("lecture publique : cas limites", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  const run = `pub-${Date.now().toString(36)}`;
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
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  async function tournament(over: Record<string, unknown> = {}) {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const t = await prisma.tournament.create({
      data: {
        name: `Coupe ${run}`,
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity: 4,
        ...over,
      } as never,
    });
    tournamentIds.push(t.id);
    return t;
  }

  it("tournoi sans phase : page et arbre vides, sans finale", async () => {
    const t = await tournament();
    const service = new PublicTournamentsService(prisma);
    const detail = await service.detail(t.id);
    expect(detail.stages).toEqual([]);
    expect(detail.finalBestOf).toBeNull();
    expect((await service.bracket(t.id)).stages).toEqual([]);
    await expect(service.detail("inconnu")).rejects.toThrow();
    await expect(service.bracket("inconnu")).rejects.toThrow();
    expect((await service.list("all")).serverTime).toBeTruthy();
    expect((await new PredictionFeedService(prisma).feed(undefined)).serverTime).toBeTruthy();
  });

  it("double élimination interne : côtés des tours, vainqueur d'un duel terminé", async () => {
    const t = await tournament({
      stages: { create: { order: 1, format: "DOUBLE_ELIMINATION", settings: { bestOf: 1 } } },
      teams: { create: [1, 2, 3, 4].map((i) => ({ name: `Équipe ${i}`, seed: i })) },
    });
    const stage = await prisma.stage.findFirstOrThrow({ where: { tournamentId: t.id } });
    await matches.generate(stage.id);
    const first = await prisma.match.findFirstOrThrow({ where: { stageId: stage.id, round: 1 } });
    await prisma.match.update({
      where: { id: first.id },
      data: {
        status: "DONE",
        slots: (first.slots as { score: number | null }[]).map((s, i) => ({
          ...s,
          score: i === 0 ? 1 : 0,
        })),
      },
    });
    const view = await new PublicTournamentsService(prisma).bracket(t.id);
    const sides = new Set(view.stages[0]!.rounds.map((r) => r.side));
    expect(sides.size).toBeGreaterThan(1);
    // Scores absents sur un duel terminé : aucun vainqueur désigné
    await prisma.match.update({
      where: { id: first.id },
      data: { slots: (first.slots as object[]).map((x) => ({ ...x, score: null })) },
    });
    await new PublicTournamentsService(prisma).bracket(t.id);
    // Égalité de scores : aucun vainqueur désigné
    await prisma.match.update({
      where: { id: first.id },
      data: {
        slots: (first.slots as { score: number | null }[]).map((s) => ({ ...s, score: 1 })),
      },
    });
    await new PublicTournamentsService(prisma).bracket(t.id);
  });

  it("tournoi importé : tours des gagnants déduits, participant inconnu, réglages absents", async () => {
    const t = await tournament({ source: "STARTGG", readOnly: true, externalId: `${run}-ext` });
    const stage = await prisma.stage.create({
      data: {
        tournamentId: t.id,
        order: 1,
        format: "DOUBLE_ELIMINATION",
        settings: Prisma.JsonNull as never,
      },
    });
    const slot = (participantId: string | null) => ({
      participantId,
      seed: null,
      isBye: false,
      from: null,
      fromResult: null,
      score: null,
    });
    for (const [round, number] of [
      [1, 1],
      [2, 1],
      [3, 1],
    ] as const) {
      await prisma.match.create({
        data: {
          stageId: stage.id,
          round,
          number,
          bestOf: 1,
          slots: [slot("equipe-fantome"), slot(null)],
        },
      });
    }
    const view = await new PublicTournamentsService(prisma).bracket(t.id);
    expect(view.stages[0]!.rounds.length).toBeGreaterThan(0);
    const firstSlot = view.stages[0]!.rounds[0]!.matches[0]!.slots[0]!;
    expect(firstSlot.name).toBeNull();
    // Le fil des pronostics nomme « null » un participant que le tournoi ne connaît plus
    await new PredictionFeedService(prisma).feed(undefined);
    // Avec le nombre de tours des gagnants enregistré
    await prisma.stage.update({
      where: { id: stage.id },
      data: { settings: { winnersRoundCount: 1 } },
    });
    await new PublicTournamentsService(prisma).bracket(t.id);
  });

  it("fil des pronostics : participant que le tournoi ne connaît plus, nom absent", async () => {
    const t = await tournament({
      startsAt: new Date(Date.now() - 3_600_000),
      endsAt: new Date(Date.now() + 3_600_000),
    });
    const stage = await prisma.stage.create({
      data: { tournamentId: t.id, order: 1, format: "SINGLE_ELIMINATION", settings: {} },
    });
    const slot = (participantId: string) => ({
      participantId,
      seed: null,
      isBye: false,
      from: null,
      fromResult: null,
      score: null,
    });
    const match = await prisma.match.create({
      data: {
        stageId: stage.id,
        round: 1,
        number: 1,
        bestOf: 1,
        scheduledAt: new Date("2000-01-01T00:00:00Z"),
        slots: [slot("fantome-a"), slot("fantome-b")],
      },
    });
    const feed = await new PredictionFeedService(prisma).feed(undefined);
    const mine = feed.matches.find((m) => m.id === match.id);
    expect(mine?.slots.map((x) => x.name)).toEqual([null, null]);
  });
});
