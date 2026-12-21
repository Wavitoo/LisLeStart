import { Injectable, Optional } from "@nestjs/common";
import { getPredictionLock, sharePercents } from "@lislestart/engine";
import type {
  AuthUser,
  MatchStatus,
  PredictionFeedResponse,
  PredictionMatch,
} from "@lislestart/shared";
import { Clock } from "../common/clock";
import { toStoredSlots } from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";
import { roundLabel } from "../tournaments/round-labels";
import { parseScore } from "./predictions.service";

const FEED_LIMIT = 50;

/**
 * Flux des matchs à pronostiquer (`GET /predictions/feed`) : matchs à venir et en cours des
 * tournois publics en cours. La répartition du public n'apparaît qu'une fois le match verrouillé.
 */
@Injectable()
export class PredictionFeedService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly clock?: Clock,
  ) {}

  async feed(user: AuthUser | undefined): Promise<PredictionFeedResponse> {
    const now = this.clock?.now() ?? new Date();
    const rows = await this.prisma.match.findMany({
      where: {
        status: { in: ["SCHEDULED", "CALLED", "LIVE"] },
        sourceRemovedAt: null,
        stage: { tournament: { isPublic: true, startsAt: { lte: now }, endsAt: { gte: now } } },
      },
      include: {
        stage: {
          select: {
            format: true,
            tournament: {
              select: { id: true, name: true, teams: { select: { id: true, name: true } } },
            },
            matches: { select: { round: true } },
          },
        },
      },
      orderBy: [
        { scheduledAt: { sort: "asc", nulls: "last" } },
        { round: "asc" },
        { number: "asc" },
      ],
      take: FEED_LIMIT * 3,
    });

    // Seuls les duels aux deux participants connus se pronostiquent (ni exempt, ni à déterminer)
    const playable = rows
      .map((row) => ({ row, slots: toStoredSlots(row.slots) }))
      .filter(({ slots }) => slots.length === 2 && slots.every((s) => s.participantId && !s.isBye))
      .slice(0, FEED_LIMIT);
    const ids = playable.map(({ row }) => row.id);

    const [mine, counts] = await Promise.all([
      user && ids.length
        ? this.prisma.prediction.findMany({
            where: { userId: user.id, matchId: { in: ids } },
            select: { matchId: true, winner: true, score: true },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.prediction.groupBy({
            by: ["matchId", "winner"],
            where: { matchId: { in: ids } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);

    const matches = playable.map(({ row, slots }): PredictionMatch => {
      const names = new Map(row.stage.tournament.teams.map((t) => [t.id, t.name]));
      const lock = getPredictionLock({
        scope: "match",
        now,
        match: {
          status: row.status.toLowerCase() as MatchStatus,
          startedAt: row.startedAt,
          scheduledAt: row.scheduledAt,
          lockedAt: row.lockedAt,
          slots,
        },
      });
      const picked = counts.filter((c) => c.matchId === row.id);
      const perSlot = slots.map(
        (s) => picked.find((c) => c.winner === s.participantId)?._count._all ?? 0,
      );
      const percents = sharePercents(perSlot);
      const prediction = mine.find((p) => p.matchId === row.id);
      const format = row.stage.format.toLowerCase() as never;
      return {
        id: row.id,
        tournamentId: row.stage.tournament.id,
        tournamentName: row.stage.tournament.name,
        roundLabel: roundLabel(
          format,
          row.round,
          Math.max(...row.stage.matches.map((m) => m.round)),
        ),
        bestOf: row.bestOf,
        status: row.status.toLowerCase() as MatchStatus,
        locksAt: lock.lockAt?.toISOString() ?? null,
        slots: slots.map((s) => ({
          participantId: s.participantId,
          name: s.participantId ? (names.get(s.participantId) ?? null) : null,
          score: s.score,
        })),
        myPrediction: prediction
          ? {
              winnerId: prediction.winner,
              score: parseScore(prediction.score),
            }
          : null,
        distribution: lock.open
          ? null
          : slots.map((s, i) => ({ participantId: s.participantId!, percent: percents[i] ?? 0 })),
        predictionCount: perSlot.reduce((a, b) => a + b, 0),
      };
    });
    return { serverTime: now.toISOString(), matches };
  }
}
