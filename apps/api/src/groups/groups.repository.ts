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

  // Sommes calculées par PostgreSQL : deux requêtes quel que soit le nombre de pronostics
  async memberPoints(groupId: string): Promise<MemberPoints[]> {
    const members = await this.prisma.friendGroupMember.findMany({
      where: { groupId },
      select: { user: { select: { id: true, displayName: true } } },
    });
    const userIds = members.map((m) => m.user.id);
    const [predictions, pickems] = await Promise.all([
      this.prisma.prediction.groupBy({
        by: ["userId"],
        where: { userId: { in: userIds } },
        _sum: { points: true },
      }),
      this.prisma.pickemAnswer.groupBy({
        by: ["userId"],
        where: { userId: { in: userIds } },
        _sum: { points: true },
      }),
    ]);
    const sumOf = (rows: { userId: string; _sum: { points: number | null } }[], id: string) =>
      rows.find((r) => r.userId === id)?._sum.points ?? 0;
    return members.map(({ user }) => ({
      userId: user.id,
      displayName: user.displayName,
      points: sumOf(predictions, user.id) + sumOf(pickems, user.id),
    }));
  }
}
