import type { TeamMemberRole } from "@lislestart/shared";
import type { StoredInvite } from "./teams.repository";

/** Lien vu par le capitaine : jamais le jeton (renvoyé une seule fois, à la création). */
export interface InvitationView {
  id: string;
  role: TeamMemberRole;
  maxUses: number;
  usesCount: number;
  remainingUses: number;
  expiresAt: Date;
  revoked: boolean;
  revokedAt: Date | null;
  /** Utilisable maintenant : ni révoqué, ni expiré, ni épuisé. */
  active: boolean;
  createdAt: Date;
}

export function toInvitationView(invite: StoredInvite, now: Date): InvitationView {
  const remainingUses = invite.maxUses - invite.usesCount;
  return {
    id: invite.id,
    role: invite.role,
    maxUses: invite.maxUses,
    usesCount: invite.usesCount,
    remainingUses,
    expiresAt: invite.expiresAt,
    revoked: invite.revokedAt !== null,
    revokedAt: invite.revokedAt,
    active:
      invite.revokedAt === null && remainingUses > 0 && now.getTime() < invite.expiresAt.getTime(),
    createdAt: invite.createdAt,
  };
}
