import { Injectable, NotFoundException } from "@nestjs/common";
import {
  rosterSlots,
  validateRoster,
  type AuthUser,
  type TeamMemberRole,
} from "@lislestart/shared";
import { Clock } from "../common/clock";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";
import { isImported } from "../registrations/registrations.service";
import { hashInvitationToken, isWellFormedToken, newInvitationToken } from "./invitation-token";
import {
  captainOnly,
  invitationGone,
  invitationNotFound,
  rosterFull,
  teamConflict,
  unknownToken,
} from "./teams.errors";
import { toInvitationView, type InvitationView } from "./invitation-view";
import { TEAM_LIMITS as L } from "./teams.limits";
import { TeamsRepository, type StoredInvite, type TeamsTransaction } from "./teams.repository";
import type { CreateInvitationInput } from "./teams.schemas";
import {
  rosterOf,
  rosterWith,
  TeamsService,
  type TeamContext,
  type TeamView,
} from "./teams.service";

export type { InvitationView };

export interface CreatedInvitationView extends InvitationView {
  /** Jeton secret : renvoyé UNE SEULE FOIS. À placer dans le lien partagé. */
  token: string;
}

/** Aperçu public minimal : aucun membre, aucune donnée personnelle. */
export interface InvitationPreviewView {
  tournamentId: string;
  tournamentName: string;
  teamName: string;
  role: TeamMemberRole;
  /** Places encore libres par rôle. */
  slots: Record<TeamMemberRole, number>;
  remainingUses: number;
  expiresAt: Date;
}

const ACTIVE: readonly RegistrationStatusName[] = ["pending", "accepted", "waitlisted"];

const ROLE_LABEL: Record<TeamMemberRole, string> = {
  starter: "titulaire",
  substitute: "remplaçant",
};

/**
 * Invitations par lien à usage limité (#31). Le jeton (256 bits aléatoires) n'est stocké que
 * haché (SHA-256) ; l'acceptation consomme un usage par une mise à jour conditionnelle, dans la
 * transaction qui verrouille le tournoi et l'équipe et ajoute le membre : tout ou rien.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly teams: TeamsRepository,
    private readonly teamsService: TeamsService,
    private readonly clock: Clock,
  ) {}

  async create(
    teamId: string,
    body: CreateInvitationInput,
    user: AuthUser,
  ): Promise<CreatedInvitationView> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.teamsService.lock(tx, teamId);
      this.assertCaptain(ctx, user);
      await this.teamsService.assertUnlocked(tx, ctx.t);

      const free = rosterSlots(rosterOf(ctx.members), ctx.info)[body.role];
      if (free === 0) {
        throw teamConflict(
          "no_free_slot",
          `Plus aucune place de ${ROLE_LABEL[body.role]} dans l'équipe : inutile d'inviter.`,
        );
      }
      if (body.maxUses > free) {
        throw teamConflict(
          "uses_above_free_slots",
          `Il reste ${free} place${free > 1 ? "s" : ""} de ${ROLE_LABEL[body.role]} : le lien ` +
            `peut servir au plus ${free} fois.`,
        );
      }
      const now = this.clock.now();
      if ((await tx.activeInviteCount(ctx.team.id, now)) >= L.maxActiveInvites) {
        throw teamConflict(
          "invitation_limit",
          `Au plus ${L.maxActiveInvites} liens actifs par équipe : révoque un lien avant d'en créer un autre.`,
        );
      }

      const token = newInvitationToken();
      const invite = await tx.createInvite({
        teamId: ctx.team.id,
        tournamentId: ctx.t.id,
        tokenHash: hashInvitationToken(token),
        role: body.role,
        maxUses: body.maxUses,
        expiresAt: new Date(now.getTime() + body.expiresInHours * 3_600_000),
        createdById: user.id,
      });
      // Ni jeton ni hachage dans le journal
      await this.teamsService.record(tx, user.id, "team.invitation.created", ctx.team, {
        invitationId: invite.id,
        role: invite.role,
        maxUses: invite.maxUses,
        expiresAt: invite.expiresAt.toISOString(),
      });
      return { ...this.toView(invite, now), token };
    });
  }

  async list(teamId: string, user: AuthUser): Promise<InvitationView[]> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.teamsService.read(tx, teamId);
      this.assertCaptain(ctx, user);
      const now = this.clock.now();
      return (await tx.invites(ctx.team.id)).map((invite) => this.toView(invite, now));
    });
  }

  /** Révocation ; idempotente pour un lien déjà révoqué. */
  async revoke(teamId: string, invitationId: string, user: AuthUser): Promise<void> {
    await this.teams.transaction(async (tx) => {
      const ctx = await this.teamsService.lock(tx, teamId);
      this.assertCaptain(ctx, user);
      const invite = await tx.findInvite(ctx.team.id, invitationId);
      if (!invite) throw invitationNotFound();
      if (invite.revokedAt) return;
      await this.teamsService.assertUnlocked(tx, ctx.t);
      await tx.revokeInvite(invite.id, this.clock.now());
      await this.teamsService.record(tx, user.id, "team.invitation.revoked", ctx.team, {
        invitationId: invite.id,
      });
    });
  }

  async preview(token: string): Promise<InvitationPreviewView> {
    return this.teams.transaction(async (tx) => {
      const { invite, ctx } = await this.usable(tx, token, false);
      return {
        tournamentId: ctx.t.id,
        tournamentName: ctx.info.name,
        teamName: ctx.team.name,
        role: invite.role,
        slots: rosterSlots(rosterOf(ctx.members), ctx.info),
        remainingUses: invite.maxUses - invite.usesCount,
        expiresAt: invite.expiresAt,
      };
    });
  }

  /**
   * Acceptation, en une transaction : verrous (tournoi puis équipe), contrôles 410, usage
   * consommé par mise à jour conditionnelle, composition revalidée, membre ajouté. Une erreur
   * annule tout, usage compris. Deux acceptations pour la dernière place : la seconde attend le
   * verrou, puis voit l'équipe pleine (409) ou le lien épuisé (410).
   */
  async accept(token: string, user: AuthUser): Promise<TeamView> {
    return this.teams.transaction(async (tx) => {
      const { invite, ctx } = await this.usable(tx, token, true);
      if (await tx.teamOfUser(ctx.t.id, user.id)) {
        throw teamConflict(
          "already_in_team",
          "Tu fais déjà partie d'une équipe de ce tournoi : quitte-la avant d'en rejoindre une autre.",
        );
      }
      if (!(await tx.consumeInvite(invite.id, this.clock.now()))) {
        throw invitationGone(
          "invitation_exhausted",
          "Ce lien d'invitation a déjà servi le nombre de fois prévu.",
        );
      }
      const check = validateRoster(rosterWith(ctx.members, user.id, invite.role), ctx.info);
      if (!check.valid) throw rosterFull(check.issues);
      await this.teamsService.translateWrite(() => tx.addMember(ctx.team, user.id, invite.role));
      await this.teamsService.record(tx, user.id, "team.member.joined", ctx.team, {
        userId: user.id,
        role: invite.role,
        invitationId: invite.id,
      });
      // Check-in (#32) : une équipe en attente devenue complète peut remplacer un absent
      await this.teamsService.afterRosterChange(tx, ctx, user.id);
      const members = await tx.members(ctx.team.id);
      return this.teamsService.view(tx, { ...ctx, members }, user);
    });
  }

  // --- Règles internes ----------------------------------------------------------------------

  /** Jeton → lien utilisable ; 404 uniforme si inconnu, 410 s'il ne peut plus servir. */
  private async usable(
    tx: TeamsTransaction,
    token: string,
    lock: boolean,
  ): Promise<{ invite: StoredInvite; ctx: TeamContext }> {
    if (!isWellFormedToken(token)) throw unknownToken();
    const invite = await tx.findInviteByHash(hashInvitationToken(token));
    if (!invite) throw unknownToken();
    const disbanded = () =>
      invitationGone("team_disbanded", "L'équipe de cette invitation a été dissoute.");
    if (!invite.teamId) throw disbanded();
    if (invite.revokedAt) {
      throw invitationGone(
        "invitation_revoked",
        "Ce lien d'invitation a été révoqué par le capitaine.",
      );
    }
    const now = this.clock.now();
    if (now.getTime() >= invite.expiresAt.getTime()) {
      throw invitationGone(
        "invitation_expired",
        "Ce lien d'invitation a expiré : demande-en un nouveau au capitaine.",
      );
    }
    if (invite.usesCount >= invite.maxUses) {
      throw invitationGone(
        "invitation_exhausted",
        "Ce lien d'invitation a déjà servi le nombre de fois prévu.",
      );
    }

    let ctx: TeamContext;
    try {
      ctx = lock
        ? await this.teamsService.lock(tx, invite.teamId)
        : await this.teamsService.read(tx, invite.teamId);
    } catch (error) {
      // Équipe disparue entre la lecture du lien et le verrou : même réponse que dissoute
      if (error instanceof NotFoundException) throw disbanded();
      throw error;
    }
    if (isImported(ctx.t)) throw disbanded();
    if (await this.teamsService.isLocked(tx, ctx.t)) {
      throw invitationGone(
        "roster_locked",
        "La composition de cette équipe est verrouillée (tournoi commencé ou première phase générée).",
      );
    }
    const registration = await tx.registrationOfTeam(ctx.team.id);
    if (!registration || !ACTIVE.includes(registration.status)) {
      throw invitationGone(
        "registration_inactive",
        "L'inscription de cette équipe a été refusée ou annulée : l'invitation ne vaut plus.",
      );
    }
    return { invite, ctx };
  }

  private assertCaptain(ctx: TeamContext, user: AuthUser): void {
    if (user.id !== ctx.team.captainId) throw captainOnly();
  }

  private toView(invite: StoredInvite, now: Date): InvitationView {
    return toInvitationView(invite, now);
  }
}
