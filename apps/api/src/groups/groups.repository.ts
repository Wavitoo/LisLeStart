import { Injectable } from "@nestjs/common";
import type { FriendGroup } from "@lislestart/shared";
import { PrismaService } from "../prisma/prisma.service";

export interface MemberPoints {
  userId: string;
  displayName: string;
  /** Points des pronostics et des Pick'em résolus, tous tournois confondus. */
  points: number;
}

/** Groupes d'amis ; remplacé par un faux en mémoire dans les tests. */
export abstract class GroupsRepository {
  /** Crée le groupe avec son créateur comme premier membre. */
  abstract create(ownerId: string, name: string, inviteCode: string): Promise<FriendGroup>;
  abstract findByCode(inviteCode: string): Promise<FriendGroup | null>;
  abstract findById(id: string): Promise<FriendGroup | null>;
  /** Sans effet si l'utilisateur est déjà membre. */
  abstract addMember(groupId: string, userId: string): Promise<void>;
  abstract isMember(groupId: string, userId: string): Promise<boolean>;
  /** Groupes de l'utilisateur, triés par nom. */
  abstract groupsOf(userId: string): Promise<FriendGroup[]>;
  abstract memberPoints(groupId: string): Promise<MemberPoints[]>;
  /**
   * Classement général (filtre vide), d'un tournoi ou d'une saison (année du début des tournois) :
   * tous ceux qui ont marqué des points.
   */
  abstract rankingPoints(filter: { tournamentId?: string; year?: number }): Promise<MemberPoints[]>;
  /** Nom du tournoi, ou null s'il n'existe pas ou n'est pas public. */
  abstract publicTournamentName(tournamentId: string): Promise<string | null>;
}

const groupSelect = {
  id: true,
  name: true,
  inviteCode: true,
  _count: { select: { members: true } },
} as const;

function toGroup(row: {
  id: string;
  name: string;
  inviteCode: string;
  _count: { members: number };
}): FriendGroup {
  return {
    id: row.id,
    name: row.name,
    inviteCode: row.inviteCode,
    memberCount: row._count.members,
  };
}

@Injectable()
export class PrismaGroupsRepository extends GroupsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(ownerId: string, name: string, inviteCode: string): Promise<FriendGroup> {
    const row = await this.prisma.friendGroup.create({
      data: { name, inviteCode, ownerId, members: { create: { userId: ownerId } } },
      select: groupSelect,
    });
    return toGroup(row);
  }

  async findByCode(inviteCode: string): Promise<FriendGroup | null> {
    const row = await this.prisma.friendGroup.findUnique({
      where: { inviteCode },
      select: groupSelect,
    });
    return row && toGroup(row);
  }

  async findById(id: string): Promise<FriendGroup | null> {
    const row = await this.prisma.friendGroup.findUnique({ where: { id }, select: groupSelect });
    return row && toGroup(row);
  }

  async addMember(groupId: string, userId: string): Promise<void> {
    await this.prisma.friendGroupMember.upsert({
      where: { groupId_userId: { groupId, userId } },
      create: { groupId, userId },
      update: {},
    });
  }

  async isMember(groupId: string, userId: string): Promise<boolean> {
    const row = await this.prisma.friendGroupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
      select: { userId: true },
    });
    return row !== null;
  }

  async groupsOf(userId: string): Promise<FriendGroup[]> {
    const rows = await this.prisma.friendGroup.findMany({
      where: { members: { some: { userId } } },
      select: groupSelect,
      orderBy: { name: "asc" },
    });
    return rows.map(toGroup);
  }

  // Sommes calculées par PostgreSQL : trois requêtes quel que soit le nombre de pronostics
  private async pointsOf(where: {
    userIds?: string[];
    tournamentId?: string;
    year?: number;
  }): Promise<Map<string, number>> {
    const users = where.userIds ? { userId: { in: where.userIds } } : {};
    const t = where.tournamentId;
    const y = where.year;
    const season = y
      ? { startsAt: { gte: new Date(Date.UTC(y, 0, 1)), lt: new Date(Date.UTC(y + 1, 0, 1)) } }
      : null;
    const [predictions, brackets, pickems] = await Promise.all([
      this.prisma.prediction.groupBy({
        by: ["userId"],
        where: {
          ...users,
          ...(t ? { match: { stage: { tournamentId: t } } } : {}),
          ...(season ? { match: { stage: { tournament: season } } } : {}),
        },
        _sum: { points: true },
      }),
      this.prisma.bracketPrediction.groupBy({
        by: ["userId"],
        where: {
          ...users,
          ...(t ? { stage: { tournamentId: t } } : {}),
          ...(season ? { stage: { tournament: season } } : {}),
        },
        _sum: { points: true },
      }),
      this.prisma.pickemAnswer.groupBy({
        by: ["userId"],
        where: {
          ...users,
          ...(t ? { question: { tournamentId: t } } : {}),
          ...(season ? { question: { tournament: season } } : {}),
        },
        _sum: { points: true },
      }),
    ]);
    const total = new Map<string, number>();
    for (const row of [...predictions, ...brackets, ...pickems]) {
      total.set(row.userId, (total.get(row.userId) ?? 0) + (row._sum.points ?? 0));
    }
    return total;
  }

  async memberPoints(groupId: string): Promise<MemberPoints[]> {
    const members = await this.prisma.friendGroupMember.findMany({
      where: { groupId },
      select: { user: { select: { id: true, displayName: true } } },
    });
    const total = await this.pointsOf({ userIds: members.map((m) => m.user.id) });
    return members.map(({ user }) => ({
      userId: user.id,
      displayName: user.displayName,
      points: total.get(user.id) ?? 0,
    }));
  }

  async rankingPoints(filter: { tournamentId?: string; year?: number }): Promise<MemberPoints[]> {
    const total = await this.pointsOf(filter);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...total.keys()] } },
      select: { id: true, displayName: true },
    });
    return users.map((u) => ({
      userId: u.id,
      displayName: u.displayName,
      points: total.get(u.id) ?? 0,
    }));
  }

  async publicTournamentName(tournamentId: string): Promise<string | null> {
    const row = await this.prisma.tournament.findFirst({
      where: { id: tournamentId, isPublic: true },
      select: { name: true },
    });
    return row?.name ?? null;
  }
}
