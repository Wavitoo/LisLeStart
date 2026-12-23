import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { BadgeHistory, TournamentWin } from "./badges.rules";

/** Pronostic résolu, brut : le service compose les libellés du profil. */
export interface RecentPredictionRow {
  matchId: string;
  /** Noms des deux camps, dans l'ordre des emplacements (null si inconnu). */
  teams: [string | null, string | null];
  /** Indice du camp choisi (0 ou 1), -1 si l'équipe n'est plus dans le match. */
  winnerIndex: number;
  /** Score exact choisi « 2-1 » dans l'ordre des emplacements, ou null. */
  score: string | null;
  points: number;
}

interface SlotJson {
  participantId?: string | null;
  score?: number | null;
}
const slotsOf = (json: unknown): SlotJson[] => (Array.isArray(json) ? (json as SlotJson[]) : []);

/** Score exact juste : même nombre de manches que le résultat, dans l'ordre des emplacements. */
export function isExactScore(score: string | null, slots: unknown, done: boolean): boolean {
  const [a, b] = slotsOf(slots);
  if (!done || !score || a?.score == null || b?.score == null) return false;
  return score === `${a.score}-${b.score}`;
}

/** Arbre parfait : au moins un choix juste, aucun faux ni en attente (les annulés ne comptent pas). */
export function isPerfectBracket(breakdown: unknown): boolean {
  if (!Array.isArray(breakdown)) return false;
  const statuses = breakdown.map((pick) => (pick as { status?: string }).status);
  return statuses.includes("correct") && statuses.every((s) => s === "correct" || s === "void");
}

/** Historique résolu et titre choisi ; remplacé par un faux en mémoire dans les tests. */
export abstract class BadgesRepository {
  /** Pronostics et Pick'em résolus, tournois terminés gagnés au classement des pronostiqueurs. */
  abstract history(userId: string, now: Date): Promise<BadgeHistory>;
  abstract titleOf(userId: string): Promise<string | null>;
  /** Derniers pronostics de match résolus, du plus récent au plus ancien. */
  abstract recentPredictions(userId: string, limit: number): Promise<RecentPredictionRow[]>;
  abstract setTitle(userId: string, badgeId: string | null): Promise<void>;
}

@Injectable()
export class PrismaBadgesRepository extends BadgesRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async history(userId: string, now: Date): Promise<BadgeHistory> {
    const [predictions, answers, wins, brackets, groups] = await Promise.all([
      this.prisma.prediction.findMany({
        where: { userId, points: { not: null } },
        select: {
          points: true,
          score: true,
          updatedAt: true,
          match: {
            select: {
              status: true,
              slots: true,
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
      this.prisma.bracketPrediction.findMany({
        where: { userId, points: { not: null } },
        select: { pointsBreakdown: true, updatedAt: true },
      }),
      this.prisma.friendGroupMember.findMany({
        where: { userId },
        select: { group: { select: { members: { select: { joinedAt: true } } } } },
      }),
    ]);

    return {
      predictions: predictions.map((p) => ({
        tournamentId: p.match.stage.tournamentId,
        at: p.match.startedAt ?? p.match.scheduledAt ?? p.updatedAt,
        points: p.points!,
        exact: isExactScore(p.score, p.match.slots, p.match.status === "DONE"),
      })),
      pickems: answers.map((a) => ({
        tournamentId: a.question.tournamentId,
        at: a.question.closesAt,
        points: a.points!,
      })),
      wins,
      perfectBrackets: brackets
        .filter((b) => isPerfectBracket(b.pointsBreakdown))
        .map((b) => b.updatedAt),
      groups: groups.map((m) => m.group.members.map((x) => x.joinedAt)),
    };
  }

  async recentPredictions(userId: string, limit: number): Promise<RecentPredictionRow[]> {
    const rows = await this.prisma.prediction.findMany({
      where: { userId, points: { not: null } },
      orderBy: [{ match: { startedAt: "desc" } }, { updatedAt: "desc" }],
      take: limit,
      select: {
        matchId: true,
        winner: true,
        score: true,
        points: true,
        match: { select: { slots: true } },
      },
    });
    const ids = rows.flatMap((r) => slotsOf(r.match.slots).map((s) => s.participantId ?? ""));
    const teams = await this.prisma.team.findMany({
      where: { id: { in: [...new Set(ids)].filter(Boolean) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(teams.map((t) => [t.id, t.name]));
    return rows.map((r) => {
      const [a, b] = slotsOf(r.match.slots).map((s) => s.participantId ?? null);
      return {
        matchId: r.matchId,
        teams: [a ? (nameOf.get(a) ?? null) : null, b ? (nameOf.get(b) ?? null) : null],
        winnerIndex: [a, b].indexOf(r.winner),
        score: r.score,
        points: r.points!,
      };
    });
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
