import { Injectable } from "@nestjs/common";
import type { MatchStatus } from "@lislestart/shared";
import { PrismaService } from "../prisma/prisma.service";

export interface StoredMatch {
  id: string;
  status: MatchStatus;
  /** Verrouillage des pronostics (horloge du serveur). */
  startedAt: Date | null;
  /** Participants connus du match, dans l'ordre des emplacements. */
  participantIds: string[];
}

export interface PredictionCount {
  matchId: string;
  /** Participant choisi, ou score exact « 2-1 ». */
  value: string;
  count: number;
}

export interface StoredFriendPrediction {
  matchId: string;
  userId: string;
  displayName: string;
  winner: string;
  score: string | null;
}

/** Lecture des pronostics agrégés ; remplacé par un faux en mémoire dans les tests. */
export abstract class PredictionsRepository {
  /** null si le tournoi n'existe pas. */
  abstract tournament(id: string): Promise<{ isPublic: boolean } | null>;
  abstract matches(tournamentId: string): Promise<StoredMatch[]>;
  abstract winnerCounts(matchIds: string[]): Promise<PredictionCount[]>;
  /** Pronostics avec un score exact seulement. */
  abstract scoreCounts(matchIds: string[]): Promise<PredictionCount[]>;
  /** Noms des groupes d'amis de l'utilisateur, triés. */
  abstract groupNames(userId: string): Promise<string[]>;
  /** Pronostics de l'utilisateur et des membres de ses groupes d'amis. */
  abstract friendPredictions(userId: string, matchIds: string[]): Promise<StoredFriendPrediction[]>;
}

/** Les emplacements sont du JSON : on ne garde que les identifiants de participant valides. */
function participantIdsOf(slots: unknown): string[] {
  if (!Array.isArray(slots)) return [];
  return slots.flatMap((slot: unknown) => {
    const id = (slot as { participantId?: unknown } | null)?.participantId;
    return typeof id === "string" ? [id] : [];
  });
}

@Injectable()
export class PrismaPredictionsRepository extends PredictionsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  tournament(id: string): Promise<{ isPublic: boolean } | null> {
    return this.prisma.tournament.findUnique({ where: { id }, select: { isPublic: true } });
  }

  async matches(tournamentId: string): Promise<StoredMatch[]> {
    const rows = await this.prisma.match.findMany({
      where: { stage: { tournamentId } },
      select: { id: true, status: true, startedAt: true, slots: true },
    });
    return rows.map((row) => ({
      id: row.id,
      status: row.status.toLowerCase() as MatchStatus,
      startedAt: row.startedAt,
      participantIds: participantIdsOf(row.slots),
    }));
  }

  // groupBy agrège dans PostgreSQL : des milliers de pronostics reviennent en quelques lignes
  async winnerCounts(matchIds: string[]): Promise<PredictionCount[]> {
    const rows = await this.prisma.prediction.groupBy({
      by: ["matchId", "winner"],
      where: { matchId: { in: matchIds } },
      _count: { _all: true },
    });
    return rows.map((r) => ({ matchId: r.matchId, value: r.winner, count: r._count._all }));
  }

  async scoreCounts(matchIds: string[]): Promise<PredictionCount[]> {
    const rows = await this.prisma.prediction.groupBy({
      by: ["matchId", "score"],
      where: { matchId: { in: matchIds }, score: { not: null } },
      _count: { _all: true },
    });
    return rows.flatMap((r) =>
      r.score === null ? [] : [{ matchId: r.matchId, value: r.score, count: r._count._all }],
    );
  }

  async groupNames(userId: string): Promise<string[]> {
    const groups = await this.prisma.friendGroup.findMany({
      where: { members: { some: { userId } } },
      select: { name: true },
      orderBy: { name: "asc" },
    });
    return groups.map((g) => g.name);
  }

  async friendPredictions(userId: string, matchIds: string[]): Promise<StoredFriendPrediction[]> {
    const rows = await this.prisma.prediction.findMany({
      where: {
        matchId: { in: matchIds },
        OR: [
          { userId },
          { user: { friendGroups: { some: { group: { members: { some: { userId } } } } } } },
        ],
      },
      select: {
        matchId: true,
        winner: true,
        score: true,
        user: { select: { id: true, displayName: true } },
      },
      orderBy: { user: { displayName: "asc" } },
    });
    return rows.map((r) => ({
      matchId: r.matchId,
      userId: r.user.id,
      displayName: r.user.displayName,
      winner: r.winner,
      score: r.score,
    }));
  }
}
