import { Injectable } from "@nestjs/common";
import { Prisma, type TeamMemberRole as DbRole } from "@prisma/client";
import type { TeamMemberRole } from "@lislestart/shared";
import { PrismaService } from "../prisma/prisma.service";
import {
  PrismaRegistrationsTransaction,
  toStoredRegistration,
  type RegistrationsTransaction,
  type StoredRegistration,
} from "../registrations/registrations.repository";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";

/** Ce que les équipes lisent d'un tournoi, en plus des réglages d'inscription. */
export interface TeamTournament {
  id: string;
  name: string;
  teamSizeMin: number;
  teamSize: number;
  maxSubs: number;
  isPublic: boolean;
}

export interface StoredTeam {
  id: string;
  tournamentId: string;
  name: string;
  /** Nom normalisé ; null pour une équipe solo ou importée. */
  nameKey: string | null;
  captainId: string | null;
}

export interface StoredMember {
  userId: string;
  displayName: string;
  role: TeamMemberRole;
  joinedAt: Date;
}

export interface StoredInvite {
  id: string;
  /** null : équipe dissoute. */
  teamId: string | null;
  tournamentId: string;
  role: TeamMemberRole;
  maxUses: number;
  usesCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface NewInvite {
  teamId: string;
  tournamentId: string;
  tokenHash: string;
  role: TeamMemberRole;
  maxUses: number;
  expiresAt: Date;
  createdById: string;
}

export interface TeamListRow {
  team: StoredTeam;
  status: RegistrationStatusName | null;
  members: StoredMember[];
}

/** Nom déjà pris dans ce tournoi (contrainte unique sur nameKey). */
export class TeamNameTakenError extends Error {}
/** Le joueur est déjà membre d'une équipe de ce tournoi (contrainte unique). */
export class AlreadyInTeamError extends Error {}

export interface TeamMatchActivity {
  busy: boolean;
  finished: boolean;
}

/** Opérations d'une transaction d'équipe : celles des inscriptions (#30), plus les équipes. */
export interface TeamsTransaction extends RegistrationsTransaction {
  teamTournament(id: string): Promise<TeamTournament | null>;
  /** Verrou exclusif sur l'équipe (à prendre après celui du tournoi). */
  lockTeam(id: string): Promise<StoredTeam | null>;
  findTeam(id: string): Promise<StoredTeam | null>;
  teamOfUser(tournamentId: string, userId: string): Promise<StoredTeam | null>;
  /** Membres, capitaine compris, par date d'arrivée. */
  members(teamId: string): Promise<StoredMember[]>;
  /** Équipes et membres de plusieurs équipes en deux requêtes (rapports par tournoi). */
  teamsWithMembers(
    teamIds: readonly string[],
  ): Promise<Map<string, { team: StoredTeam; members: StoredMember[] }>>;
  /**
   * Crée l'équipe et son capitaine (titulaire).
   * @throws TeamNameTakenError | AlreadyInTeamError
   */
  createTeam(input: {
    tournamentId: string;
    name: string;
    nameKey: string;
    captainId: string;
  }): Promise<StoredTeam>;
  /** @throws AlreadyInTeamError */
  addMember(team: StoredTeam, userId: string, role: TeamMemberRole): Promise<void>;
  setMemberRole(teamId: string, userId: string, role: TeamMemberRole): Promise<void>;
  /**
   * Activité de l'équipe dans les matchs générés (#45) : `busy` si un de ses matchs est en
   * cours ou en litige ; `finished` si toutes les phases sont générées et qu'aucun match du
   * tournoi ne reste à jouer.
   */
  teamMatchActivity(tournamentId: string, teamId: string): Promise<TeamMatchActivity>;
  removeMember(teamId: string, userId: string): Promise<void>;
  /** @throws TeamNameTakenError */
  updateTeam(
    id: string,
    patch: { name?: string; nameKey?: string; captainId?: string },
  ): Promise<StoredTeam>;
  registrationOfTeam(teamId: string): Promise<StoredRegistration | null>;
  /** Transfert de capitanat : l'inscription de l'équipe suit le capitaine. */
  setRegistrationUser(registrationId: string, userId: string): Promise<void>;
  /** Supprime une ligne d'inscription vide (annulée, sans équipe ni réponse). */
  deleteRegistration(id: string): Promise<void>;
  listTeams(tournamentId: string, acceptedOnly: boolean): Promise<TeamListRow[]>;
  createInvite(invite: NewInvite): Promise<StoredInvite>;
  invites(teamId: string): Promise<StoredInvite[]>;
  findInvite(teamId: string, id: string): Promise<StoredInvite | null>;
  findInviteByHash(tokenHash: string): Promise<StoredInvite | null>;
  /** Liens ni révoqués, ni expirés, ni épuisés. */
  activeInviteCount(teamId: string, now: Date): Promise<number>;
  revokeInvite(id: string, now: Date): Promise<void>;
  /**
   * Consomme un usage de façon atomique (mise à jour conditionnelle) : renvoie false si le lien
   * est épuisé, révoqué, expiré à `now` ou sans équipe.
   */
  consumeInvite(id: string, now: Date): Promise<boolean>;
}

/** Accès aux équipes ; remplacé par un faux en mémoire dans les tests. */
export abstract class TeamsRepository {
  abstract transaction<T>(fn: (tx: TeamsTransaction) => Promise<T>): Promise<T>;
}

// --- Implémentation Prisma ------------------------------------------------------------------

const isPrismaError = (error: unknown, code: string): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

/** Contrainte unique en cause (P2002) : liste de champs ou nom de l'index, selon le pilote. */
const uniqueTarget = (error: unknown): string => {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return "";
  const target = error.meta?.target;
  return Array.isArray(target) ? target.map(String).join(",") : String(target ?? "");
};

const toRole = (role: DbRole): TeamMemberRole => (role === "SUBSTITUTE" ? "substitute" : "starter");
const toDbRole = (role: TeamMemberRole): DbRole =>
  role === "substitute" ? "SUBSTITUTE" : "STARTER";

const teamSelect = {
  id: true,
  tournamentId: true,
  name: true,
  nameKey: true,
  captainId: true,
} as const satisfies Prisma.TeamSelect;

const memberSelect = {
  userId: true,
  role: true,
  joinedAt: true,
  user: { select: { displayName: true } },
} as const satisfies Prisma.TeamMemberSelect;

type MemberRow = Prisma.TeamMemberGetPayload<{ select: typeof memberSelect }>;

const toMember = (row: MemberRow): StoredMember => ({
  userId: row.userId,
  displayName: row.user.displayName,
  role: toRole(row.role),
  joinedAt: row.joinedAt,
});

const memberOrder = [
  { joinedAt: "asc" },
  { userId: "asc" },
] as const satisfies Prisma.TeamMemberOrderByWithRelationInput[];

function toInvite(row: Prisma.TeamInviteGetPayload<object>): StoredInvite {
  return {
    id: row.id,
    teamId: row.teamId,
    tournamentId: row.tournamentId,
    role: toRole(row.role),
    maxUses: row.maxUses,
    usesCount: row.usesCount,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

/** Les écritures qui lèvent P2002 : nom d'équipe ou appartenance déjà prise. */
function translateUnique(error: unknown): never {
  if (isPrismaError(error, "P2002")) {
    const target = uniqueTarget(error);
    if (target.includes("nameKey")) throw new TeamNameTakenError();
    if (target.includes("userId")) throw new AlreadyInTeamError();
  }
  throw error;
}

/** Transaction Prisma interactive. Exportée pour les tests du dépôt. */
export class PrismaTeamsTransaction
  extends PrismaRegistrationsTransaction
  implements TeamsTransaction
{
  async teamTournament(id: string): Promise<TeamTournament | null> {
    return this.db.tournament.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        teamSizeMin: true,
        teamSize: true,
        maxSubs: true,
        isPublic: true,
      },
    });
  }

  async lockTeam(id: string): Promise<StoredTeam | null> {
    // Requête paramétrée ; ordre fixe des verrous : tournoi, étapes, puis équipe
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Team" WHERE id = ${id} FOR UPDATE`;
    return rows.length === 0 ? null : this.findTeam(id);
  }

  findTeam(id: string): Promise<StoredTeam | null> {
    return this.db.team.findUnique({ where: { id }, select: teamSelect });
  }

  async teamMatchActivity(tournamentId: string, teamId: string): Promise<TeamMatchActivity> {
    const stages = await this.db.stage.findMany({
      where: { tournamentId },
      select: { matches: { select: { status: true, slots: true } } },
    });
    const matches = stages.flatMap((s) => s.matches);
    const plays = (slots: unknown) =>
      Array.isArray(slots) &&
      slots.some(
        (s) =>
          typeof s === "object" &&
          s !== null &&
          (s as { participantId?: unknown }).participantId === teamId,
      );
    const busy = matches.some(
      (m) => (m.status === "LIVE" || m.status === "DISPUTED") && plays(m.slots),
    );
    const finished =
      stages.length > 0 &&
      stages.every((s) => s.matches.length > 0) &&
      matches.every((m) => m.status === "DONE" || m.status === "FORFEIT");
    return { busy, finished };
  }

  async teamOfUser(tournamentId: string, userId: string): Promise<StoredTeam | null> {
    const row = await this.db.teamMember.findUnique({
      where: { tournamentId_userId: { tournamentId, userId } },
      select: { team: { select: teamSelect } },
    });
    return row?.team ?? null;
  }

  async members(teamId: string): Promise<StoredMember[]> {
    const rows = await this.db.teamMember.findMany({
      where: { teamId },
      select: memberSelect,
      orderBy: memberOrder,
    });
    return rows.map(toMember);
  }

  async teamsWithMembers(teamIds: readonly string[]) {
    const ids = [...teamIds];
    const [teams, members] = await Promise.all([
      this.db.team.findMany({ where: { id: { in: ids } }, select: teamSelect }),
      this.db.teamMember.findMany({
        where: { teamId: { in: ids } },
        select: { ...memberSelect, teamId: true },
        orderBy: memberOrder,
      }),
    ]);
    return new Map(
      teams.map((team) => [
        team.id,
        { team, members: members.filter((m) => m.teamId === team.id).map(toMember) },
      ]),
    );
  }

  async createTeam(input: {
    tournamentId: string;
    name: string;
    nameKey: string;
    captainId: string;
  }): Promise<StoredTeam> {
    try {
      return await this.db.team.create({
        data: {
          tournamentId: input.tournamentId,
          name: input.name,
          nameKey: input.nameKey,
          captainId: input.captainId,
          members: { create: { userId: input.captainId, role: "STARTER" } },
        },
        select: teamSelect,
      });
    } catch (error) {
      translateUnique(error);
    }
  }

  async addMember(team: StoredTeam, userId: string, role: TeamMemberRole): Promise<void> {
    try {
      await this.db.teamMember.create({
        data: { teamId: team.id, tournamentId: team.tournamentId, userId, role: toDbRole(role) },
      });
    } catch (error) {
      translateUnique(error);
    }
  }

  async setMemberRole(teamId: string, userId: string, role: TeamMemberRole): Promise<void> {
    await this.db.teamMember.update({
      where: { teamId_userId: { teamId, userId } },
      data: { role: toDbRole(role) },
    });
  }

  async removeMember(teamId: string, userId: string): Promise<void> {
    await this.db.teamMember.deleteMany({ where: { teamId, userId } });
  }

  async updateTeam(
    id: string,
    patch: { name?: string; nameKey?: string; captainId?: string },
  ): Promise<StoredTeam> {
    try {
      return await this.db.team.update({ where: { id }, data: patch, select: teamSelect });
    } catch (error) {
      translateUnique(error);
    }
  }

  async registrationOfTeam(teamId: string): Promise<StoredRegistration | null> {
    const row = await this.db.registration.findUnique({ where: { teamId } });
    return row ? toStoredRegistration(row) : null;
  }

  async setRegistrationUser(registrationId: string, userId: string): Promise<void> {
    await this.db.registration.update({ where: { id: registrationId }, data: { userId } });
  }

  async deleteRegistration(id: string): Promise<void> {
    await this.db.registration.deleteMany({ where: { id, status: "CANCELLED", teamId: null } });
  }

  async listTeams(tournamentId: string, acceptedOnly: boolean): Promise<TeamListRow[]> {
    const rows = await this.db.team.findMany({
      where: {
        tournamentId,
        ...(acceptedOnly ? { registrations: { some: { status: "ACCEPTED" } } } : {}),
      },
      select: {
        ...teamSelect,
        registrations: { select: { status: true }, take: 1 },
        members: { select: memberSelect, orderBy: memberOrder },
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return rows.map(({ registrations, members, ...team }) => {
      const status = registrations[0]?.status;
      return {
        team,
        status: status ? (status.toLowerCase() as RegistrationStatusName) : null,
        members: members.map(toMember),
      };
    });
  }

  async createInvite(invite: NewInvite): Promise<StoredInvite> {
    const row = await this.db.teamInvite.create({
      data: { ...invite, role: toDbRole(invite.role) },
    });
    return toInvite(row);
  }

  async invites(teamId: string): Promise<StoredInvite[]> {
    const rows = await this.db.teamInvite.findMany({
      where: { teamId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return rows.map(toInvite);
  }

  async findInvite(teamId: string, id: string): Promise<StoredInvite | null> {
    const row = await this.db.teamInvite.findFirst({ where: { id, teamId } });
    return row ? toInvite(row) : null;
  }

  async findInviteByHash(tokenHash: string): Promise<StoredInvite | null> {
    const row = await this.db.teamInvite.findUnique({ where: { tokenHash } });
    return row ? toInvite(row) : null;
  }

  async activeInviteCount(teamId: string, now: Date): Promise<number> {
    // Épuisé : usesCount = maxUses ; comparaison entre colonnes, d'où la requête brute
    const [row] = await this.db.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM "TeamInvite"
      WHERE "teamId" = ${teamId} AND "revokedAt" IS NULL AND "expiresAt" > ${now}
        AND "usesCount" < "maxUses"`;
    return Number(row?.count ?? 0);
  }

  async revokeInvite(id: string, now: Date): Promise<void> {
    await this.db.teamInvite.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  async consumeInvite(id: string, now: Date): Promise<boolean> {
    // Une seule requête : la condition et l'incrément ne peuvent pas être séparés
    const updated = await this.db.$executeRaw`
      UPDATE "TeamInvite" SET "usesCount" = "usesCount" + 1
      WHERE id = ${id} AND "teamId" IS NOT NULL AND "revokedAt" IS NULL
        AND "expiresAt" > ${now} AND "usesCount" < "maxUses"`;
    return updated === 1;
  }
}

@Injectable()
export class PrismaTeamsRepository extends TeamsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: TeamsTransaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((db) => fn(new PrismaTeamsTransaction(db)), {
      maxWait: 10_000,
      timeout: 15_000,
    });
  }
}
