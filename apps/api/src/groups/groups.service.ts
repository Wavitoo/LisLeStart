import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { FriendGroup, LeaderboardEntry, LeaderboardResponse } from "@lislestart/shared";
import { GroupsRepository, type MemberPoints } from "./groups.repository";
import { newInviteCode } from "./groups.schemas";

/** Haut du classement renvoyé ; la ligne de l'utilisateur est ajoutée à part (`me`). */
export const LEADERBOARD_SIZE = 10;

/** Points décroissants puis nom ; ex æquo au même rang (1, 2, 2, 4). */
export function rankEntries(rows: MemberPoints[]): LeaderboardEntry[] {
  const sorted = [...rows].sort(
    (a, b) => b.points - a.points || a.displayName.localeCompare(b.displayName, "fr"),
  );
  let rank = 0;
  return sorted.map((row, i) => {
    if (i === 0 || row.points !== sorted[i - 1]!.points) rank = i + 1;
    return { rank, userId: row.userId, displayName: row.displayName, points: row.points };
  });
}

@Injectable()
export class GroupsService {
  constructor(private readonly groups: GroupsRepository) {}

  mine(userId: string): Promise<FriendGroup[]> {
    return this.groups.groupsOf(userId);
  }

  // shortcut: une collision de code (1 chance sur 10¹¹) remonte en 500 ; réessayer si les groupes se comptent en millions
  create(userId: string, name: string): Promise<FriendGroup> {
    return this.groups.create(userId, name, newInviteCode());
  }

  /** Rejoindre deux fois le même groupe n'est pas une erreur : on renvoie le groupe. */
  async join(userId: string, inviteCode: string): Promise<FriendGroup> {
    const group = await this.groups.findByCode(inviteCode);
    if (!group) {
      throw new NotFoundException(
        "Aucun groupe ne correspond à ce code : vérifie-le auprès de la personne qui t'a invité.",
      );
    }
    await this.groups.addMember(group.id, userId);
    return (await this.groups.findById(group.id)) ?? group;
  }

  /** Classement privé : réservé aux membres du groupe. */
  async leaderboard(groupId: string, userId: string): Promise<LeaderboardResponse> {
    const group = await this.groups.findById(groupId);
    if (!group) throw new NotFoundException("Groupe introuvable.");
    if (!(await this.groups.isMember(groupId, userId))) {
      throw new ForbiddenException("Ce classement est réservé aux membres du groupe.");
    }
    const entries = rankEntries(await this.groups.memberPoints(groupId));
    return {
      scope: "group",
      title: group.name,
      entries: entries.slice(0, LEADERBOARD_SIZE),
      me: entries.find((e) => e.userId === userId) ?? null,
      participantCount: entries.length,
    };
  }
}
