import { validateRoster, type TeamMemberRole } from "@lislestart/shared";
import type { RegistrationTournament } from "../src/registrations/registrations.repository";
import {
  AlreadyInTeamError,
  TeamNameTakenError,
  type NewInvite,
  type StoredInvite,
  type StoredMember,
  type StoredTeam,
  type TeamListRow,
  type TeamsTransaction,
  type TeamTournament,
} from "../src/teams/teams.repository";
import {
  MemoryRegistrationsRepository,
  MemoryTransaction,
  type State,
} from "./memory-registrations";

/** Ce qu'une équipe a en plus d'une équipe solo de #30 (dont les champs restent inchangés). */
interface TeamMeta {
  nameKey: string | null;
  captainId: string | null;
  roles: Record<string, TeamMemberRole>;
}

export interface MemoryInvite extends StoredInvite {
  tokenHash: string;
  createdById: string;
}

export interface TeamsState extends State {
  teamInfo: Record<string, { name: string; teamSizeMin: number; maxSubs: number }>;
  teamMeta: Record<string, TeamMeta>;
  invites: MemoryInvite[];
  /** Activité des matchs par équipe (#45), fixée par le test ; absente : ni en cours ni finie. */
  matchActivity?: Record<string, { busy: boolean; finished: boolean }>;
}

const JOINED_AT = new Date("2027-01-01T00:00:00.000Z");

/**
 * Équipes et invitations en mémoire (#31), au-dessus des inscriptions en mémoire (#30) : mêmes
 * transactions sérialisées sur une copie (ROLLBACK en cas d'erreur) ; contraintes uniques
 * (nom normalisé, un joueur par équipe et par tournoi) simulées comme en base.
 */
export class MemoryTeamsRepository extends MemoryRegistrationsRepository {
  constructor() {
    super();
    this.state = { ...this.state, teamInfo: {}, teamMeta: {}, invites: [] } as TeamsState;
  }

  get teamsState(): TeamsState {
    return this.state as TeamsState;
  }

  /** Tournoi par équipes : 3 contre 3 avec un remplaçant, 2 titulaires minimum, par défaut. */
  addTeamTournament(
    tournament: Partial<RegistrationTournament> & {
      id: string;
      name?: string;
      teamSizeMin?: number;
      maxSubs?: number;
    },
  ): RegistrationTournament {
    const { name, teamSizeMin, maxSubs, ...rest } = tournament;
    const full = this.addTournament({ teamSize: 3, ...rest });
    this.teamsState.teamInfo[full.id] = {
      name: name ?? "Coupe Fictive",
      teamSizeMin: teamSizeMin ?? (full.teamSize > 1 ? 2 : 1),
      maxSubs: maxSubs ?? (full.teamSize > 1 ? 1 : 0),
    };
    return full;
  }

  transaction<T>(fn: (tx: TeamsTransaction) => Promise<T>): Promise<T> {
    return super.transaction(fn as never);
  }

  protected override newTransaction(draft: State) {
    return new MemoryTeamsTransaction(draft as TeamsState, this.names, this);
  }
}

export class MemoryTeamsTransaction extends MemoryTransaction implements TeamsTransaction {
  private get t(): TeamsState {
    return this.s as TeamsState;
  }

  private meta(teamId: string): TeamMeta {
    const team = this.s.teams.find((x) => x.id === teamId);
    // Équipe solo de #30 : son unique membre est capitaine et titulaire
    return (
      this.t.teamMeta[teamId] ?? {
        nameKey: null,
        captainId: team?.members[0] ?? null,
        roles: {},
      }
    );
  }

  private stored(teamId: string): StoredTeam | null {
    const team = this.s.teams.find((x) => x.id === teamId);
    if (!team) return null;
    const meta = this.meta(teamId);
    return {
      id: team.id,
      tournamentId: team.tournamentId,
      name: team.name,
      nameKey: meta.nameKey,
      captainId: meta.captainId,
    };
  }

  private nameTaken(tournamentId: string, nameKey: string, except?: string): boolean {
    return this.s.teams.some(
      (x) =>
        x.tournamentId === tournamentId && x.id !== except && this.meta(x.id).nameKey === nameKey,
    );
  }

  async teamTournament(id: string): Promise<TeamTournament | null> {
    const base = this.s.tournaments[id];
    if (!base) return null;
    const info = this.t.teamInfo[id] ?? { name: "Coupe Fictive", teamSizeMin: 1, maxSubs: 0 };
    return { id, teamSize: base.teamSize, isPublic: base.isPublic, ...info };
  }

  async lockTeam(id: string) {
    return this.stored(id);
  }

  async findTeam(id: string) {
    return this.stored(id);
  }

  async teamOfUser(tournamentId: string, userId: string) {
    const team = this.s.teams.find(
      (x) => x.tournamentId === tournamentId && x.members.includes(userId),
    );
    return team ? this.stored(team.id) : null;
  }

  async members(teamId: string): Promise<StoredMember[]> {
    const team = this.s.teams.find((x) => x.id === teamId);
    const meta = this.meta(teamId);
    return (team?.members ?? []).map((userId) => ({
      userId,
      displayName: this.names.get(userId) ?? userId,
      role: meta.roles[userId] ?? "starter",
      joinedAt: JOINED_AT,
    }));
  }

  async teamsWithMembers(teamIds: readonly string[]) {
    const out = new Map<string, { team: StoredTeam; members: StoredMember[] }>();
    for (const id of teamIds) {
      const team = await this.stored(id);
      if (team) out.set(id, { team, members: await this.members(id) });
    }
    return out;
  }

  async createTeam(input: {
    tournamentId: string;
    name: string;
    nameKey: string;
    captainId: string;
  }): Promise<StoredTeam> {
    this.write("createTeam");
    if (this.nameTaken(input.tournamentId, input.nameKey)) throw new TeamNameTakenError();
    if (await this.teamOfUser(input.tournamentId, input.captainId)) throw new AlreadyInTeamError();
    const id = this.id("team");
    this.s.teams.push({
      id,
      tournamentId: input.tournamentId,
      name: input.name,
      seed: null,
      members: [input.captainId],
    });
    this.t.teamMeta[id] = {
      nameKey: input.nameKey,
      captainId: input.captainId,
      roles: { [input.captainId]: "starter" },
    };
    return this.stored(id)!;
  }

  async addMember(team: StoredTeam, userId: string, role: TeamMemberRole) {
    this.write("addMember");
    if (await this.teamOfUser(team.tournamentId, userId)) throw new AlreadyInTeamError();
    this.s.teams.find((x) => x.id === team.id)!.members.push(userId);
    this.ensureMeta(team.id).roles[userId] = role;
  }

  async teamMatchActivity(_tournamentId: string, teamId: string) {
    return this.t.matchActivity?.[teamId] ?? { busy: false, finished: false };
  }

  async setMemberRole(teamId: string, userId: string, role: TeamMemberRole) {
    this.write("setMemberRole");
    this.ensureMeta(teamId).roles[userId] = role;
  }

  async removeMember(teamId: string, userId: string) {
    this.write("removeMember");
    const team = this.s.teams.find((x) => x.id === teamId);
    if (team) team.members = team.members.filter((m) => m !== userId);
    delete this.ensureMeta(teamId).roles[userId];
  }

  async updateTeam(id: string, patch: { name?: string; nameKey?: string; captainId?: string }) {
    this.write("updateTeam");
    const team = this.s.teams.find((x) => x.id === id)!;
    if (patch.nameKey !== undefined && this.nameTaken(team.tournamentId, patch.nameKey, id)) {
      throw new TeamNameTakenError();
    }
    const meta = this.ensureMeta(id);
    if (patch.name !== undefined) team.name = patch.name;
    if (patch.nameKey !== undefined) meta.nameKey = patch.nameKey;
    if (patch.captainId !== undefined) meta.captainId = patch.captainId;
    return this.stored(id)!;
  }

  override async isTeamComplete(teamId: string) {
    const team = this.s.teams.find((x) => x.id === teamId);
    if (!team) return false;
    const info = await this.teamTournament(team.tournamentId);
    if (!info) return false;
    const members = await this.members(teamId);
    return validateRoster(
      {
        starters: members.filter((m) => m.role === "starter").map((m) => m.userId),
        substitutes: members.filter((m) => m.role === "substitute").map((m) => m.userId),
      },
      info,
    ).complete;
  }

  async registrationOfTeam(teamId: string) {
    const row = this.s.registrations.find((r) => r.teamId === teamId);
    return row ? { ...row } : null;
  }

  async setRegistrationUser(registrationId: string, userId: string) {
    this.write("setRegistrationUser");
    this.s.registrations.find((r) => r.id === registrationId)!.userId = userId;
  }

  async deleteRegistration(id: string) {
    this.write("deleteRegistration");
    this.s.registrations = this.s.registrations.filter(
      (r) => !(r.id === id && r.status === "cancelled" && r.teamId === null),
    );
  }

  async listTeams(tournamentId: string, acceptedOnly: boolean): Promise<TeamListRow[]> {
    const rows: TeamListRow[] = [];
    for (const team of this.s.teams.filter((x) => x.tournamentId === tournamentId)) {
      const status = this.s.registrations.find((r) => r.teamId === team.id)?.status ?? null;
      if (acceptedOnly && status !== "accepted") continue;
      rows.push({ team: this.stored(team.id)!, status, members: await this.members(team.id) });
    }
    return rows.sort(
      (a, b) => a.team.name.localeCompare(b.team.name) || a.team.id.localeCompare(b.team.id),
    );
  }

  override async deleteTeam(teamId: string) {
    await super.deleteTeam(teamId);
    delete this.t.teamMeta[teamId];
    // Clé étrangère ON DELETE SET NULL : le lien reste connu, sans équipe (410)
    for (const invite of this.t.invites) if (invite.teamId === teamId) invite.teamId = null;
    for (const r of this.s.registrations) if (r.teamId === teamId) r.teamId = null;
  }

  async createInvite(invite: NewInvite): Promise<StoredInvite> {
    this.write("createInvite");
    const row: MemoryInvite = {
      ...invite,
      id: this.id("invite"),
      usesCount: 0,
      revokedAt: null,
      createdAt: new Date("2027-01-10T12:00:00.000Z"),
    };
    this.t.invites.push(row);
    return this.public(row);
  }

  async invites(teamId: string) {
    return this.t.invites
      .filter((i) => i.teamId === teamId)
      .reverse()
      .map((i) => this.public(i));
  }

  async findInvite(teamId: string, id: string) {
    const row = this.t.invites.find((i) => i.teamId === teamId && i.id === id);
    return row ? this.public(row) : null;
  }

  async findInviteByHash(tokenHash: string) {
    const row = this.t.invites.find((i) => i.tokenHash === tokenHash);
    return row ? this.public(row) : null;
  }

  async activeInviteCount(teamId: string, now: Date) {
    return this.t.invites.filter(
      (i) =>
        i.teamId === teamId &&
        i.revokedAt === null &&
        i.expiresAt.getTime() > now.getTime() &&
        i.usesCount < i.maxUses,
    ).length;
  }

  async revokeInvite(id: string, now: Date) {
    this.write("revokeInvite");
    const row = this.t.invites.find((i) => i.id === id);
    if (row && !row.revokedAt) row.revokedAt = now;
  }

  async consumeInvite(id: string, now: Date) {
    this.write("consumeInvite");
    const row = this.t.invites.find((i) => i.id === id);
    if (
      !row ||
      row.teamId === null ||
      row.revokedAt !== null ||
      row.expiresAt.getTime() <= now.getTime() ||
      row.usesCount >= row.maxUses
    ) {
      return false;
    }
    row.usesCount += 1;
    return true;
  }

  private ensureMeta(teamId: string): TeamMeta {
    const meta = this.meta(teamId);
    this.t.teamMeta[teamId] = meta;
    return meta;
  }

  /** Sans le hachage, comme le dépôt Prisma. */
  private public({ tokenHash: _, createdById: __, ...invite }: MemoryInvite): StoredInvite {
    return { ...invite };
  }
}
