import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { BadgeHistory, TournamentWin } from "./badges.rules";

/** Historique résolu et titre choisi ; remplacé par un faux en mémoire dans les tests. */
export abstract class BadgesRepository {
  /** Pronostics et Pick'em résolus, tournois terminés gagnés au classement des pronostiqueurs. */
  abstract history(userId: string, now: Date): Promise<BadgeHistory>;
  abstract titleOf(userId: string): Promise<string | null>;
  abstract setTitle(userId: string, badgeId: string | null): Promise<void>;
}

@Injectable()
export class PrismaBadgesRepository extends BadgesRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async history(userId: string, now: Date): Promise<BadgeHistory> {
    const [predictions, answers, wins] = await Promise.all([
      this.prisma.prediction.findMany({
        where: { userId, points: { not: null } },
        select: {
          points: true,
          updatedAt: true,
          match: {
            select: {
              startedAt: true,
              scheduledAt: true,
              stage: { select: { tournamentId: true } },
            },
          },
        },
      }),
      this.prisma.pickemAnswer.findMany({
        where: { userId, points: { not: null }, question: { status: "RESOLVED" } },
        select: { points: true, question: { select: { tournamentId: true, closesAt: true } } },
      }),
      // Total par utilisateur et par tournoi terminé (pronostics + Pick'em), puis les premiers
      this.prisma.$queryRaw<TournamentWin[]>`
        WITH picks AS (
          SELECT p."userId", s."tournamentId", p.points
          FROM "Prediction" p
          JOIN "Match" m ON m.id = p."matchId"
          JOIN "Stage" s ON s.id = m."stageId"
          WHERE p.points IS NOT NULL
          UNION ALL
          SELECT a."userId", q."tournamentId", a.points
          FROM "PickemAnswer" a
          JOIN "PickemQuestion" q ON q.id = a."questionId"
          WHERE a.points IS NOT NULL AND q.status = 'RESOLVED'
        ),
        totals AS (
          SELECT t.id, t.name, t."endsAt", picks."userId", SUM(picks.points) AS total
          FROM picks JOIN "Tournament" t ON t.id = picks."tournamentId"
          WHERE t."endsAt" <= ${now}
          GROUP BY t.id, picks."userId"
        )
        SELECT x.id AS "tournamentId", x.name AS "tournamentName", x."endsAt" AS "at"
        FROM totals x
        WHERE x."userId" = ${userId} AND x.total > 0
          AND x.total = (SELECT MAX(y.total) FROM totals y WHERE y.id = x.id)`,
    ]);

    return {
      predictions: predictions.map((p) => ({
        tournamentId: p.match.stage.tournamentId,
        at: p.match.startedAt ?? p.match.scheduledAt ?? p.updatedAt,
        points: p.points ?? 0,
      })),
      pickems: answers.map((a) => ({
        tournamentId: a.question.tournamentId,
        at: a.question.closesAt,
        points: a.points ?? 0,
      })),
      wins,
    };
  }

  async titleOf(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { titleBadgeId: true },
    });
    return user?.titleBadgeId ?? null;
  }

  async setTitle(userId: string, badgeId: string | null): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { titleBadgeId: badgeId } });
  }
}
