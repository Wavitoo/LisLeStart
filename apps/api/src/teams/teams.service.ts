import { BadRequestException, Injectable } from "@nestjs/common";
import {
  rosterSlots,
  teamNameKey,
  validateRoster,
  type AuthUser,
  type RosterSettings,
  type RosterValidation,
  type TeamMemberRole,
} from "@lislestart/shared";
import { AuditService, type AuditAction } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { deadlineOf } from "../check-in/check-in.rules";
import type { Answers } from "../registrations/registration-fields";
import type {
  RegistrationTournament,
  StoredRegistration,
} from "../registrations/registrations.repository";
import { checkWindow } from "../registrations/registrations.rules";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";
import {
  frozen,
  imported,
  isImported,
  noShow,
  RegistrationsService,
  tournamentNotFound,
  windowConflict,
  type MyRegistrationView,
} from "../registrations/registrations.service";
import {
  captainMustTransfer,
  captainOrAdminOnly,
  matchInProgress,
  memberNotFound,
  membersOnly,
  noTeam,
  rosterFull,
  rosterLocked,
  soloTournament,
  teamConflict,
  teamNotFound,
  tournamentFinished,
} from "./teams.errors";
import {
  AlreadyInTeamError,
  TeamNameTakenError,
  TeamsRepository,
  type StoredMember,
  type StoredTeam,
  type TeamsTransaction,
  type TeamTournament,
} from "./teams.repository";
import { toInvitationView, type InvitationView } from "./invitation-view";
import type { CreateTeamInput, SwapMembersInput, UpdateTeamInput } from "./teams.schemas";

// --- Vues renvoyées par l'API ---------------------------------------------------------------

export interface TeamMemberView {
  userId: string;
  displayName: string;
  role: TeamMemberRole;
  isCaptain: boolean;
  joinedAt: Date;
}

export interface RosterView extends RosterValidation {
  /** Places encore libres par rôle. */
  slots: Record<TeamMemberRole, number>;
  settings: RosterSettings;
}

export interface TeamRegistrationView {
  id: string;
  status: RegistrationStatusName;
  /** Rang dans la liste d'attente ; null hors attente. */
  waitlistPosition: number | null;
}

/** Équipe vue par un membre ou un administrateur. */
export interface TeamView {
  id: string;
  tournamentId: string;
  name: string;
  captainId: string | null;
  members: TeamMemberView[];
  roster: RosterView;
  registration: TeamRegistrationView | null;
  /** Composition verrouillée (première phase générée ou tournoi commencé). */
  locked: boolean;
  /** Réponses aux champs personnalisés : capitaine et administrateur seulement, sinon null. */
  answers: Answers | null;
  /** Check-in (#32) : présent seulement si le tournoi a une plage de check-in. */
  checkIn?: TeamCheckInView;
}

export interface TeamCheckInView {
  checkedIn: boolean;
  /** Échéance de l'équipe acceptée (fermeture, ou échéance personnelle d'un remplaçant). */
  deadline: Date | null;
  /** Ce changement de composition a rendu l'équipe incomplète : son check-in est annulé. */
  cancelledByRosterChange: boolean;
}

/** Résultat d'un départ ou d'un retrait (204) : le contrôleur le signale dans un en-tête. */
export interface RosterChangeResult {
  checkInCancelled: boolean;
}

export interface TeamListItemView {
  id: string;
  name: string;
  members: Array<{
    displayName: string;
    /** Administrateur seulement. */
    userId?: string;
    role?: TeamMemberRole;
    isCaptain?: boolean;
  }>;
  /** Administrateur seulement. */
  status?: RegistrationStatusName | null;
  complete?: boolean;
}

export interface TeamListView {
  tournamentId: string;
  /** admin : toutes les équipes ; public : équipes acceptées, pseudos seulement. */
  scope: "admin" | "public";
  teams: TeamListItemView[];
}

export interface MyTeamView {
  team: TeamView;
  /** Liens de l'équipe, sans jeton : capitaine seulement, sinon null. */
  invitations: InvitationView[] | null;
}

export interface CreatedTeamView {
  team: TeamView;
  registration: MyRegistrationView;
}

// --- Contexte d'une écriture ----------------------------------------------------------------

export interface TeamContext {
  t: RegistrationTournament;
  info: TeamTournament;
  team: StoredTeam;
  members: StoredMember[];
}

const ACTIVE: readonly RegistrationStatusName[] = ["pending", "accepted", "waitlisted"];

export const isSolo = (info: TeamTournament) => info.teamSize <= 1 && info.maxSubs === 0;
export const isAdmin = (user: AuthUser) => user.role === "admin";
export const teamTarget = (teamId: string) => `team:${teamId}`;

export function rosterOf(members: readonly StoredMember[]) {
  return {
    starters: members.filter((m) => m.role === "starter").map((m) => m.userId),
    substitutes: members.filter((m) => m.role === "substitute").map((m) => m.userId),
  };
}

/** Composition après un changement ; validée avec la règle partagée (packages/shared). */
export function rosterWith(
  members: readonly StoredMember[],
  userId: string,
  role: TeamMemberRole | null,
) {
  const others = members.filter((m) => m.userId !== userId);
  const next = role ? [...others, { userId, role } as StoredMember] : others;
  return rosterOf(next);
}

/**
 * Équipes avec capitaine (#31). Toute écriture verrouille le tournoi (même verrou que les
 * inscriptions de #30), puis l'équipe : les changements d'une équipe passent l'un après l'autre.
 * Places, liste d'attente et promotions réutilisent le service d'inscription, dans la même
 * transaction : tout ou rien.
 */
@Injectable()
export class TeamsService {
  constructor(
    private readonly teams: TeamsRepository,
    private readonly registrations: RegistrationsService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  // --- Création -----------------------------------------------------------------------------

  async create(
    tournamentId: string,
    body: CreateTeamInput,
    user: AuthUser,
  ): Promise<CreatedTeamView> {
    return this.teams.transaction(async (tx) => {
      const t = await tx.lockTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      if (isImported(t)) throw imported();
      const info = await this.info(tx, t.id);
      if (isSolo(info)) throw soloTournament(t.id);
      if (await tx.isGenerated(t.id)) throw frozen();
      const now = this.clock.now();
      if (now.getTime() >= t.startsAt.getTime()) throw rosterLocked();

      if (await tx.teamOfUser(t.id, user.id)) {
        throw teamConflict(
          "already_in_team",
          "Tu fais déjà partie d'une équipe de ce tournoi : quitte-la avant d'en créer une.",
        );
      }
      const existing = await tx.findByUser(t.id, user.id);
      if (existing?.status === "rejected") {
        throw teamConflict(
          "rejected",
          "Ton inscription à ce tournoi a été refusée : une nouvelle demande n'est pas possible.",
        );
      }
      if (existing && ACTIVE.includes(existing.status)) {
        throw teamConflict("already_registered", "Tu es déjà inscrit à ce tournoi.");
      }
      if (existing?.status === "no_show") throw noShow();
      const window = checkWindow(t, now);
      if (window !== "ok") throw windowConflict[window]();

      const answers = await this.registrations.validateAnswers(tx, t.id, body.answers);
      const team = await this.translate(() =>
        tx.createTeam({
          tournamentId: t.id,
          name: body.name,
          nameKey: teamNameKey(body.name),
          captainId: user.id,
        }),
      );

      const fresh = {
        status: "pending" as const,
        answers,
        waitlistedAt: null,
        teamId: team.id,
      };
      let registration: StoredRegistration;
      if (existing) {
        // Ligne annulée réutilisée, comme une réinscription de #30 : en fin de file
        registration = await tx.update(existing.id, {
          ...fresh,
          decidedAt: null,
          decidedById: null,
          reason: null,
        });
      } else {
        const created = await tx.create({ tournamentId: t.id, userId: user.id, ...fresh });
        registration = await tx.update(created.id, { teamId: team.id });
      }
      if (t.mode === "open") {
        registration = await this.registrations.admit(tx, t, registration, now, {});
      }
      await this.record(tx, user.id, "team.created", team, {
        registrationId: registration.id,
        status: registration.status,
      });

      const members = await tx.members(team.id);
      return {
        team: await this.view(tx, { t, info, team, members }, user),
        registration: await this.registrations.myView(tx, registration),
      };
    });
  }

  // --- Lectures -----------------------------------------------------------------------------

  /** Mon équipe dans ce tournoi ; ses liens d'invitation (sans jeton) si je suis capitaine. */
  async mine(tournamentId: string, user: AuthUser): Promise<MyTeamView> {
    return this.teams.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      const team = await tx.teamOfUser(t.id, user.id);
      if (!team) throw noTeam();
      const info = await this.info(tx, t.id);
      const now = this.clock.now();
      const invitations =
        team.captainId === user.id
          ? (await tx.invites(team.id)).map((invite) => toInvitationView(invite, now))
          : null;
      return {
        team: await this.view(tx, { t, info, team, members: await tx.members(team.id) }, user),
        invitations,
      };
    });
  }

  async get(teamId: string, user: AuthUser): Promise<TeamView> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.read(tx, teamId);
      if (!isAdmin(user) && !ctx.members.some((m) => m.userId === user.id)) throw membersOnly();
      return this.view(tx, ctx, user);
    });
  }

  /** Administrateur : toutes les équipes ; sinon équipes acceptées d'un tournoi public (404). */
  async list(tournamentId: string, user: AuthUser | undefined): Promise<TeamListView> {
    return this.teams.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      const admin = user !== undefined && isAdmin(user);
      if (!admin && !t.isPublic) throw tournamentNotFound();
      const info = await this.info(tx, t.id);
      const rows = await tx.listTeams(t.id, !admin);
      return {
        tournamentId: t.id,
        scope: admin ? "admin" : "public",
        teams: rows.map(({ team, status, members }) =>
          admin
            ? {
                id: team.id,
                name: team.name,
                members: members.map((m) => ({
                  displayName: m.displayName,
                  userId: m.userId,
                  role: m.role,
                  isCaptain: m.userId === team.captainId,
                })),
                status,
                complete: validateRoster(rosterOf(members), info).complete,
              }
            : {
                id: team.id,
                name: team.name,
                members: members.map((m) => ({ displayName: m.displayName })),
              },
        ),
      };
    });
  }

  // --- Gestion de l'équipe ------------------------------------------------------------------

  async update(teamId: string, body: UpdateTeamInput, user: AuthUser): Promise<TeamView> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      this.assertCaptainOrAdmin(ctx.team, user);
      await this.assertUnlocked(tx, ctx.t);
      let team = ctx.team;

      if (body.answers !== undefined) {
        const registration = await tx.registrationOfTeam(team.id);
        if (!registration || !ACTIVE.includes(registration.status)) {
          throw teamConflict(
            "not_active",
            "L'inscription de l'équipe n'est plus active : ses réponses sont figées.",
          );
        }
        const window = checkWindow(ctx.t, this.clock.now());
        if (window !== "ok") {
          throw teamConflict(
            window,
            "Les inscriptions sont fermées : les réponses de l'équipe ne peuvent plus changer.",
          );
        }
        const answers = await this.registrations.validateAnswers(tx, ctx.t.id, body.answers);
        // Les réponses aux champs archivés restent telles quelles (#30)
        const archived = (await tx.fields(ctx.t.id, true)).filter((f) => f.archivedAt);
        const kept = Object.fromEntries(
          archived
            .filter((f) => registration.answers[f.key] !== undefined)
            .map((f) => [f.key, registration.answers[f.key]!]),
        );
        await tx.update(registration.id, { answers: { ...kept, ...answers } });
      }
      if (body.name !== undefined && body.name !== team.name) {
        const name = body.name;
        team = await this.translate(() =>
          tx.updateTeam(team.id, { name, nameKey: teamNameKey(name) }),
        );
      }
      return this.view(tx, { ...ctx, team }, user);
    });
  }

  async setRole(
    teamId: string,
    userId: string,
    role: TeamMemberRole,
    user: AuthUser,
  ): Promise<TeamView> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      this.assertCaptainOrAdmin(ctx.team, user);
      await this.assertUnlocked(tx, ctx.t);
      const member = ctx.members.find((m) => m.userId === userId);
      if (!member) throw memberNotFound();
      if (member.role === role) return this.view(tx, ctx, user);

      const check = validateRoster(rosterWith(ctx.members, userId, role), ctx.info);
      if (!check.valid) throw rosterFull(check.issues);
      await tx.setMemberRole(ctx.team.id, userId, role);
      await this.record(tx, user.id, "team.member.roleChanged", ctx.team, {
        userId,
        from: member.role,
        to: role,
      });
      const cancelled = await this.afterRosterChange(tx, ctx, user.id);
      const view = await this.view(tx, { ...ctx, members: await tx.members(ctx.team.id) }, user);
      if (view.checkIn) view.checkIn.cancelledByRosterChange = cancelled;
      return view;
    });
  }

  /**
   * Échange titulaire / remplaçant (#45), par le capitaine ou un administrateur. Seul changement
   * de composition permis après le verrou : les effectifs ne bougent pas. Refusé pendant un match
   * en cours ou en litige de l'équipe, et une fois toutes les phases terminées.
   */
  async swapMembers(teamId: string, input: SwapMembersInput, user: AuthUser): Promise<TeamView> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      this.assertCaptainOrAdmin(ctx.team, user);
      const starter = ctx.members.find((m) => m.userId === input.starterUserId);
      const substitute = ctx.members.find((m) => m.userId === input.substituteUserId);
      if (!starter || !substitute) throw memberNotFound();
      const errors = [
        ...(starter.role === "starter"
          ? []
          : [{ field: "starterUserId", message: "Ce membre n'est pas titulaire." }]),
        ...(substitute.role === "substitute"
          ? []
          : [{ field: "substituteUserId", message: "Ce membre n'est pas remplaçant." }]),
      ];
      if (errors.length > 0) {
        throw new BadRequestException({
          statusCode: 400,
          message: "Certains champs sont invalides.",
          errors,
        });
      }
      if (await this.isLocked(tx, ctx.t)) {
        const activity = await tx.teamMatchActivity(ctx.t.id, ctx.team.id);
        if (activity.finished) throw tournamentFinished();
        if (activity.busy) throw matchInProgress();
      }
      const roster = rosterWith(
        ctx.members
          .filter((m) => m.userId !== starter.userId)
          .concat({
            ...starter,
            role: "substitute",
          }),
        substitute.userId,
        "starter",
      );
      const check = validateRoster(roster, ctx.info);
      if (!check.valid) throw rosterFull(check.issues);
      await tx.setMemberRole(ctx.team.id, starter.userId, "substitute");
      await tx.setMemberRole(ctx.team.id, substitute.userId, "starter");
      await this.record(tx, user.id, "team.members.swapped", ctx.team, {
        tournamentId: ctx.t.id,
        out: { userId: starter.userId, from: "starter", to: "substitute" },
        in: { userId: substitute.userId, from: "substitute", to: "starter" },
      });
      await this.afterRosterChange(tx, ctx, user.id);
      return this.view(tx, { ...ctx, members: await tx.members(ctx.team.id) }, user);
    });
  }

  /** Retrait par le capitaine ou un administrateur. */
  async removeMember(teamId: string, userId: string, user: AuthUser): Promise<RosterChangeResult> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      this.assertCaptainOrAdmin(ctx.team, user);
      if (!ctx.members.some((m) => m.userId === userId)) throw memberNotFound();
      if (userId === ctx.team.captainId) throw captainMustTransfer();
      await this.assertUnlocked(tx, ctx.t);
      await tx.removeMember(ctx.team.id, userId);
      await this.record(tx, user.id, "team.member.removed", ctx.team, { userId });
      return { checkInCancelled: await this.afterRosterChange(tx, ctx, user.id) };
    });
  }

  /** Départ d'un membre ; le capitaine transfère d'abord ou dissout. */
  async leave(teamId: string, user: AuthUser): Promise<RosterChangeResult> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      if (!ctx.members.some((m) => m.userId === user.id)) throw memberNotFound();
      if (user.id === ctx.team.captainId) throw captainMustTransfer();
      await this.assertUnlocked(tx, ctx.t);
      await tx.removeMember(ctx.team.id, user.id);
      await this.record(tx, user.id, "team.member.left", ctx.team, { userId: user.id });
      return { checkInCancelled: await this.afterRosterChange(tx, ctx, user.id) };
    });
  }

  async transferCaptain(teamId: string, userId: string, user: AuthUser): Promise<TeamView> {
    return this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      this.assertCaptainOrAdmin(ctx.team, user);
      if (!ctx.members.some((m) => m.userId === userId)) throw memberNotFound();
      if (userId === ctx.team.captainId) {
        throw teamConflict("already_captain", "Ce membre est déjà le capitaine de l'équipe.");
      }
      await this.assertUnlocked(tx, ctx.t);

      // L'inscription de l'équipe suit le capitaine (une ligne par personne et par tournoi)
      const own = await tx.findByUser(ctx.t.id, userId);
      if (own && own.teamId !== ctx.team.id) {
        if (own.status === "cancelled" && own.teamId === null) {
          await tx.deleteRegistration(own.id);
        } else {
          throw teamConflict(
            "new_captain_rejected",
            "Ce membre ne peut pas devenir capitaine : une inscription refusée à son nom existe " +
              "dans ce tournoi.",
          );
        }
      }
      const registration = await tx.registrationOfTeam(ctx.team.id);
      if (registration) await tx.setRegistrationUser(registration.id, userId);
      const team = await tx.updateTeam(ctx.team.id, { captainId: userId });
      await this.record(tx, user.id, "team.captain.transferred", ctx.team, {
        from: ctx.team.captainId,
        to: userId,
      });
      return this.view(tx, { ...ctx, team }, user);
    });
  }

  /**
   * Dissolution : supprime l'équipe (ses liens d'invitation répondent 410), annule son
   * inscription et donne la place libérée à la première équipe en attente (#30).
   */
  async disband(teamId: string, user: AuthUser): Promise<void> {
    await this.teams.transaction(async (tx) => {
      const ctx = await this.lock(tx, teamId);
      this.assertCaptainOrAdmin(ctx.team, user);
      await this.assertUnlocked(tx, ctx.t);
      const registration = await tx.registrationOfTeam(ctx.team.id);
      await tx.deleteTeam(ctx.team.id);
      if (registration) {
        await tx.update(registration.id, {
          status: "cancelled",
          answers: {},
          teamId: null,
          waitlistedAt: null,
        });
      }
      await this.record(tx, user.id, "team.disbanded", ctx.team, {
        registrationId: registration?.id ?? null,
        cause: "disbanded",
      });
      if (registration?.status === "accepted") await this.registrations.fillFreePlaces(tx, ctx.t);
    });
  }

  // --- Outils partagés avec les invitations -------------------------------------------------

  /** Verrouille le tournoi puis l'équipe ; 404, 409 importé ou solo. */
  async lock(tx: TeamsTransaction, teamId: string): Promise<TeamContext> {
    const found = await tx.findTeam(teamId);
    if (!found) throw teamNotFound();
    const t = await tx.lockTournament(found.tournamentId);
    const team = t ? await tx.lockTeam(teamId) : null;
    if (!t || !team) throw teamNotFound();
    if (isImported(t)) throw imported();
    const info = await this.info(tx, t.id);
    if (isSolo(info)) throw soloTournament(t.id);
    return { t, info, team, members: await tx.members(team.id) };
  }

  /** Lecture sans verrou. */
  async read(tx: TeamsTransaction, teamId: string): Promise<TeamContext> {
    const team = await tx.findTeam(teamId);
    const t = team ? await tx.findTournament(team.tournamentId) : null;
    if (!team || !t) throw teamNotFound();
    const info = await this.info(tx, t.id);
    return { t, info, team, members: await tx.members(team.id) };
  }

  /** Composition verrouillée : première phase générée, ou début du tournoi (horloge serveur). */
  async isLocked(tx: TeamsTransaction, t: RegistrationTournament): Promise<boolean> {
    return this.clock.now().getTime() >= t.startsAt.getTime() || (await tx.isGenerated(t.id));
  }

  async assertUnlocked(tx: TeamsTransaction, t: RegistrationTournament): Promise<void> {
    if (await this.isLocked(tx, t)) throw rosterLocked();
  }

  /**
   * Check-in (#32), dans la transaction d'un changement de composition. Une équipe confirmée
   * devenue incomplète perd son check-in (renvoie true). Une équipe en attente devenue complète
   * après la fermeture peut remplacer un absent tout de suite (même promotion que #30).
   * Sans plage de check-in : rien.
   */
  async afterRosterChange(
    tx: TeamsTransaction,
    ctx: TeamContext,
    actorId: string,
  ): Promise<boolean> {
    if (!ctx.t.checkIn) return false;
    const complete = validateRoster(rosterOf(await tx.members(ctx.team.id)), ctx.info).complete;
    const registration = await tx.registrationOfTeam(ctx.team.id);
    if (!registration) return false;
    if (registration.checkedInAt && !complete) {
      await tx.setCheckIn(registration, null);
      await this.registrations.record(
        tx,
        registration,
        actorId,
        "registration.checkInCancelled",
        ctx.t.id,
        { after: { teamId: ctx.team.id, cause: "roster_changed" } },
      );
      return true;
    }
    if (complete && registration.status === "waitlisted") {
      await this.registrations.fillFreePlaces(tx, ctx.t);
    }
    return false;
  }

  async view(tx: TeamsTransaction, ctx: TeamContext, viewer: AuthUser): Promise<TeamView> {
    const { info, team, members } = ctx;
    const roster = rosterOf(members);
    const registration = await tx.registrationOfTeam(team.id);
    const settings = {
      teamSizeMin: info.teamSizeMin,
      teamSize: info.teamSize,
      maxSubs: info.maxSubs,
    };
    const canReadAnswers = isAdmin(viewer) || viewer.id === team.captainId;
    return {
      id: team.id,
      tournamentId: team.tournamentId,
      name: team.name,
      captainId: team.captainId,
      members: members.map((m) => ({
        userId: m.userId,
        displayName: m.displayName,
        role: m.role,
        isCaptain: m.userId === team.captainId,
        joinedAt: m.joinedAt,
      })),
      roster: {
        ...validateRoster(roster, settings),
        slots: rosterSlots(roster, settings),
        settings,
      },
      registration: registration
        ? {
            id: registration.id,
            status: registration.status,
            waitlistPosition:
              registration.status === "waitlisted" ? await tx.waitlistPosition(registration) : null,
          }
        : null,
      locked: await this.isLocked(tx, ctx.t),
      answers: canReadAnswers && registration ? registration.answers : null,
      ...(ctx.t.checkIn
        ? {
            checkIn: {
              checkedIn: Boolean(registration?.checkedInAt),
              deadline:
                registration?.status === "accepted"
                  ? deadlineOf(registration, ctx.t.checkIn)
                  : null,
              cancelledByRosterChange: false,
            },
          }
        : {}),
    };
  }

  /**
   * Entrée d'audit : identifiants, rôles et statuts seulement. Jamais de jeton, de hachage, de
   * pseudo, de nom d'équipe ni de réponse.
   */
  record(
    tx: TeamsTransaction,
    actorId: string,
    action: AuditAction,
    team: StoredTeam,
    after: Record<string, unknown>,
  ) {
    return this.audit.record(
      {
        actorId,
        action,
        target: teamTarget(team.id),
        after: { teamId: team.id, tournamentId: team.tournamentId, ...after } as never,
      },
      tx.db,
    );
  }

  private assertCaptainOrAdmin(team: StoredTeam, user: AuthUser): void {
    if (!isAdmin(user) && user.id !== team.captainId) throw captainOrAdminOnly();
  }

  private async info(tx: TeamsTransaction, tournamentId: string): Promise<TeamTournament> {
    const info = await tx.teamTournament(tournamentId);
    if (!info) throw tournamentNotFound();
    return info;
  }

  /** Contraintes uniques de la base → 409 explicites. */
  private async translate<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof TeamNameTakenError) {
        throw teamConflict(
          "team_name_taken",
          "Ce nom d'équipe est déjà pris dans ce tournoi (sans tenir compte des majuscules ni " +
            "des accents) : choisis-en un autre.",
        );
      }
      if (error instanceof AlreadyInTeamError) {
        throw teamConflict("already_in_team", "Tu fais déjà partie d'une équipe de ce tournoi.");
      }
      throw error;
    }
  }

  /** Pour les invitations : même traduction des contraintes uniques. */
  translateWrite<T>(write: () => Promise<T>): Promise<T> {
    return this.translate(write);
  }
}
