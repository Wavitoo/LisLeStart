import type { Prisma } from "@prisma/client";
import type { FieldsPlan, StoredField } from "../src/registrations/registration-fields";
import {
  RegistrationExistsError,
  RegistrationsRepository,
  type NewRegistration,
  type RegistrationPatch,
  type RegistrationSettingsUpdate,
  type RegistrationsTransaction,
  type RegistrationTournament,
  type RegistrationWithName,
  type StatusCounts,
  type StoredRegistration,
} from "../src/registrations/registrations.repository";
import type { ListQuery } from "../src/registrations/registrations.schemas";

export interface MemoryAuditRow {
  actorId: string | null;
  action: string;
  target: string;
  before: unknown;
  after: unknown;
}

export interface MemoryTeam {
  id: string;
  tournamentId: string;
  name: string;
  seed: number | null;
  members: string[];
  /** Copie de l'état du check-in (#32), comme Team.checkedIn ; absent = faux. */
  checkedIn?: boolean;
  /** Équipe importée par fichier (#47) : sans inscription ni membre ; absent = inscription. */
  origin?: "import";
}

/** Données modifiées par une transaction : copiées au début, gardées seulement si tout réussit. */
export interface State {
  tournaments: Record<string, RegistrationTournament>;
  generated: string[];
  registrations: StoredRegistration[];
  fields: Array<StoredField & { tournamentId: string }>;
  teams: MemoryTeam[];
  audit: MemoryAuditRow[];
  next: number;
}

const pad = (n: number) => n.toString().padStart(6, "0");

/**
 * Inscriptions en mémoire. Les transactions passent l'une après l'autre (comme derrière le
 * verrou du tournoi) et travaillent sur une copie : une erreur n'écrit rien (comme un ROLLBACK).
 * `beforeWrite` permet d'injecter une panne au milieu d'une transaction.
 */
export class MemoryRegistrationsRepository extends RegistrationsRepository {
  state: State = {
    tournaments: {},
    generated: [],
    registrations: [],
    fields: [],
    teams: [],
    audit: [],
    next: 0,
  };
  readonly names = new Map<string, string>();
  /** Appelé avant chaque écriture, avec son nom : lever une erreur simule une panne. */
  beforeWrite: ((operation: string) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  addTournament(
    tournament: Partial<RegistrationTournament> & { id: string },
  ): RegistrationTournament {
    const full: RegistrationTournament = {
      source: "internal",
      readOnly: false,
      isPublic: true,
      teamSize: 1,
      capacity: 4,
      startsAt: new Date("2027-01-23T09:00:00.000Z"),
      mode: "closed",
      opensAt: null,
      closesAt: null,
      firstStageQualifiers: null,
      ...tournament,
    };
    this.state.tournaments[full.id] = full;
    return full;
  }

  /** Simule la génération des matchs (#35). */
  generate(tournamentId: string): void {
    this.state.generated.push(tournamentId);
  }

  transaction<T>(fn: (tx: RegistrationsTransaction) => Promise<T>): Promise<T> {
    const run = async () => {
      const draft = structuredClone(this.state);
      const result = await fn(this.newTransaction(draft));
      this.state = draft;
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Transaction sur une copie de l'état ; remplacée par les équipes (#31, memory-teams.ts). */
  protected newTransaction(draft: State): RegistrationsTransaction {
    return new MemoryTransaction(draft, this.names, this);
  }
}

export class MemoryTransaction implements RegistrationsTransaction {
  readonly db: Prisma.TransactionClient;

  constructor(
    protected readonly s: State,
    protected readonly names: Map<string, string>,
    protected readonly repo: MemoryRegistrationsRepository,
  ) {
    this.db = {
      auditLog: {
        create: async ({ data }: { data: MemoryAuditRow }) => {
          this.write("audit");
          this.s.audit.push({ ...data });
          return data;
        },
      },
    } as unknown as Prisma.TransactionClient;
  }

  protected write(operation: string) {
    this.repo.beforeWrite?.(operation);
  }

  protected id(prefix: string) {
    this.s.next += 1;
    return `${prefix}-${pad(this.s.next)}`;
  }

  async lockTournament(id: string) {
    return this.findTournament(id);
  }

  async findTournament(id: string) {
    return this.s.tournaments[id] ?? null;
  }

  async isGenerated(tournamentId: string) {
    return this.s.generated.includes(tournamentId);
  }

  async counts(tournamentId: string): Promise<StatusCounts> {
    const counts: StatusCounts = {
      pending: 0,
      accepted: 0,
      waitlisted: 0,
      rejected: 0,
      cancelled: 0,
      no_show: 0,
    };
    for (const r of this.s.registrations)
      if (r.tournamentId === tournamentId) counts[r.status] += 1;
    // Comme le dépôt Prisma : une équipe importée (#47) occupe une place acceptée
    counts.accepted += this.s.teams.filter(
      (t) => t.tournamentId === tournamentId && t.origin === "import",
    ).length;
    return counts;
  }

  async hasRegistrations(tournamentId: string) {
    return this.s.registrations.some(
      (r) => r.tournamentId === tournamentId && r.status !== "cancelled",
    );
  }

  async findByUser(tournamentId: string, userId: string) {
    return (
      this.s.registrations.find((r) => r.tournamentId === tournamentId && r.userId === userId) ??
      null
    );
  }

  async findById(tournamentId: string, id: string) {
    return this.s.registrations.find((r) => r.tournamentId === tournamentId && r.id === id) ?? null;
  }

  async create(registration: NewRegistration): Promise<StoredRegistration> {
    this.write("create");
    if (await this.findByUser(registration.tournamentId, registration.userId)) {
      throw new RegistrationExistsError();
    }
    const now = new Date();
    const stored: StoredRegistration = {
      id: this.id("reg"),
      teamId: null,
      decidedAt: null,
      decidedById: null,
      reason: null,
      createdAt: now,
      updatedAt: now,
      ...registration,
    };
    this.s.registrations.push(stored);
    return { ...stored };
  }

  async update(id: string, patch: RegistrationPatch): Promise<StoredRegistration> {
    this.write("update");
    const row = this.s.registrations.find((r) => r.id === id);
    if (!row) throw new Error(`inscription ${id} absente`);
    Object.assign(row, patch, { updatedAt: new Date() });
    return { ...row };
  }

  private waitlistOrder(a: StoredRegistration, b: StoredRegistration) {
    return a.waitlistedAt!.getTime() - b.waitlistedAt!.getTime() || a.id.localeCompare(b.id);
  }

  async firstWaitlisted(tournamentId: string, count: number) {
    return this.s.registrations
      .filter((r) => r.tournamentId === tournamentId && r.status === "waitlisted")
      .sort((a, b) => this.waitlistOrder(a, b))
      .slice(0, count)
      .map((r) => ({ ...r }));
  }

  async waitlistPosition(registration: StoredRegistration) {
    const queue = await this.firstWaitlisted(registration.tournamentId, Number.MAX_SAFE_INTEGER);
    return queue.findIndex((r) => r.id === registration.id) + 1;
  }

  async list(tournamentId: string, query: ListQuery): Promise<RegistrationWithName[]> {
    const rows = this.s.registrations
      .filter(
        (r) => r.tournamentId === tournamentId && (!query.status || r.status === query.status),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const start = query.cursor ? rows.findIndex((r) => r.id === query.cursor) + 1 : 0;
    return rows
      .slice(start, start + query.limit)
      .map((r) => ({ ...r, displayName: this.names.get(r.userId) ?? r.userId }));
  }

  async acceptedNames(tournamentId: string) {
    return this.s.registrations
      .filter((r) => r.tournamentId === tournamentId && r.status === "accepted")
      .map((r) => this.names.get(r.userId) ?? r.userId)
      .sort((a, b) => a.localeCompare(b, "fr"));
  }

  async displayName(userId: string) {
    return this.names.get(userId) ?? null;
  }

  async createSoloTeam(tournamentId: string, userId: string, name: string) {
    this.write("createSoloTeam");
    const id = this.id("team");
    this.s.teams.push({ id, tournamentId, name, seed: null, members: [userId] });
    return id;
  }

  async deleteTeam(teamId: string) {
    this.write("deleteTeam");
    this.s.teams = this.s.teams.filter((t) => t.id !== teamId);
  }

  async updateSettings(tournamentId: string, settings: RegistrationSettingsUpdate) {
    this.write("updateSettings");
    if (
      tournamentId === "__proto__" ||
      tournamentId === "constructor" ||
      tournamentId === "prototype"
    ) {
      throw new Error("Invalid tournament id");
    }
    if (!Object.hasOwn(this.s.tournaments, tournamentId)) {
      throw new Error("Tournament not found");
    }
    const tournament = this.s.tournaments[tournamentId]!;
    Object.assign(tournament, settings);
  }

  async fields(tournamentId: string, includeArchived: boolean): Promise<StoredField[]> {
    return this.s.fields
      .filter((f) => f.tournamentId === tournamentId && (includeArchived || !f.archivedAt))
      .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
      .map(({ tournamentId: _, ...f }) => structuredClone(f));
  }

  /** Équipe solo de #30 : son unique joueur suffit ; les équipes (#31) redéfinissent la règle. */
  async isTeamComplete(teamId: string) {
    return this.s.teams.some((t) => t.id === teamId && t.members.length > 0);
  }

  async setCheckIn(registration: StoredRegistration, at: Date | null) {
    this.write("setCheckIn");
    const team = this.s.teams.find((t) => t.id === registration.teamId);
    if (team) team.checkedIn = at !== null;
    return this.update(registration.id, { checkedInAt: at });
  }

  async unreplacedNoShows(tournamentId: string) {
    const replaced = new Set(this.s.registrations.map((r) => r.replacesRegistrationId));
    return this.s.registrations
      .filter(
        (r) => r.tournamentId === tournamentId && r.status === "no_show" && !replaced.has(r.id),
      )
      .sort(
        (a, b) =>
          (a.noShowAt?.getTime() ?? 0) - (b.noShowAt?.getTime() ?? 0) || a.id.localeCompare(b.id),
      )
      .map((r) => ({ ...r }));
  }

  async applyFieldsPlan(tournamentId: string, plan: FieldsPlan, now: Date) {
    this.write("applyFieldsPlan");
    const mine = (f: { tournamentId: string }) => f.tournamentId === tournamentId;
    this.s.fields = this.s.fields.filter((f) => !(mine(f) && plan.remove.includes(f.key)));
    for (const f of this.s.fields) {
      if (mine(f) && plan.archive.includes(f.key) && !f.archivedAt) f.archivedAt = now;
    }
    for (const field of plan.upsert) {
      const row = this.s.fields.find((f) => mine(f) && f.key === field.key);
      if (row) Object.assign(row, field, { archivedAt: null });
      else this.s.fields.push({ ...field, id: this.id("field"), tournamentId, archivedAt: null });
    }
  }
}
