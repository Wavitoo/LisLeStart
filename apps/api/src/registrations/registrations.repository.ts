import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type RegistrationFieldType,
  type RegistrationMode,
  type RegistrationStatus,
} from "@prisma/client";
import { validateRoster } from "@lislestart/shared";
import { PrismaService } from "../prisma/prisma.service";
import type {
  Answers,
  FieldChoice,
  FieldsPlan,
  FieldType,
  StoredField,
} from "./registration-fields";
import type {
  ListQuery,
  RegistrationModeName,
  RegistrationStatusName,
} from "./registrations.schemas";

/** Plage de check-in d'un tournoi (#32) : début inclus, fin exclue (horloge du serveur). */
export interface CheckInSettings {
  opensAt: Date;
  closesAt: Date;
  /** Délai laissé à un remplaçant promu, en minutes. */
  graceMinutes: number;
}

/** Ce que les inscriptions lisent d'un tournoi. */
export interface RegistrationTournament {
  id: string;
  source: "internal" | "file_import" | "startgg";
  readOnly: boolean;
  isPublic: boolean;
  /** Taille maximale d'une équipe : 1 = solo. */
  teamSize: number;
  capacity: number;
  startsAt: Date;
  mode: RegistrationModeName;
  opensAt: Date | null;
  closesAt: Date | null;
  /** Qualifiés de la première étape : la capacité doit rester au-dessus. */
  firstStageQualifiers: number | null;
  /** Check-in (#32) ; null (ou absent) : pas de check-in, comportement de #30 inchangé. */
  checkIn?: CheckInSettings | null;
}

export interface StoredRegistration {
  id: string;
  tournamentId: string;
  userId: string;
  teamId: string | null;
  status: RegistrationStatusName;
  answers: Answers;
  waitlistedAt: Date | null;
  decidedAt: Date | null;
  decidedById: string | null;
  reason: string | null;
  /** Check-in (#32) : heure de confirmation ; null = pas confirmé. */
  checkedInAt?: Date | null;
  /** Échéance personnelle d'un remplaçant promu ; null = fermeture du check-in. */
  checkInDeadlineAt?: Date | null;
  noShowAt?: Date | null;
  /** Inscription absente que celle-ci remplace. */
  replacesRegistrationId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RegistrationWithName extends StoredRegistration {
  displayName: string;
}

export type StatusCounts = Record<RegistrationStatusName, number>;

export interface NewRegistration {
  tournamentId: string;
  userId: string;
  status: RegistrationStatusName;
  answers: Answers;
  waitlistedAt: Date | null;
}

export type RegistrationPatch = Partial<
  Pick<
    StoredRegistration,
    | "status"
    | "teamId"
    | "answers"
    | "waitlistedAt"
    | "decidedAt"
    | "decidedById"
    | "reason"
    | "checkedInAt"
    | "checkInDeadlineAt"
    | "noShowAt"
    | "replacesRegistrationId"
  >
>;

export interface RegistrationSettingsUpdate {
  mode: RegistrationModeName;
  opensAt: Date | null;
  closesAt: Date | null;
  capacity: number;
}

/** Levée quand la personne a déjà une ligne d'inscription pour ce tournoi (contrainte unique). */
export class RegistrationExistsError extends Error {}

/**
 * Opérations d'une transaction d'inscription. Tout ce qu'elle écrit (inscriptions, équipes,
 * champs, journal d'audit via `db`) est annulé si une étape échoue.
 */
export interface RegistrationsTransaction {
  /** Client de la transaction, à passer à `AuditService.record`. */
  readonly db: Prisma.TransactionClient;
  /**
   * Verrou exclusif sur le tournoi (toutes les écritures d'inscription de ce tournoi passent
   * l'une après l'autre) et partagé sur ses étapes (la génération des matchs attend). Renvoie
   * null si le tournoi n'existe pas.
   */
  lockTournament(id: string): Promise<RegistrationTournament | null>;
  /** Lecture sans verrou. */
  findTournament(id: string): Promise<RegistrationTournament | null>;
  /** Une étape du tournoi a-t-elle des matchs ? */
  isGenerated(tournamentId: string): Promise<boolean>;
  counts(tournamentId: string): Promise<StatusCounts>;
  /** Existe-t-il des inscriptions autres qu'annulées ? */
  hasRegistrations(tournamentId: string): Promise<boolean>;
  findByUser(tournamentId: string, userId: string): Promise<StoredRegistration | null>;
  findById(tournamentId: string, id: string): Promise<StoredRegistration | null>;
  /** @throws RegistrationExistsError */
  create(registration: NewRegistration): Promise<StoredRegistration>;
  update(id: string, patch: RegistrationPatch): Promise<StoredRegistration>;
  /** Les `count` premières personnes en attente, dans l'ordre (waitlistedAt, id). */
  firstWaitlisted(tournamentId: string, count: number): Promise<StoredRegistration[]>;
  /** Rang (à partir de 1) d'une inscription en attente. */
  waitlistPosition(registration: StoredRegistration): Promise<number>;
  list(tournamentId: string, query: ListQuery): Promise<RegistrationWithName[]>;
  /** Pseudos des inscrits acceptés, triés. */
  acceptedNames(tournamentId: string): Promise<string[]>;
  displayName(userId: string): Promise<string | null>;
  /** Crée une équipe d'un joueur (seed nul) et son membre ; renvoie son identifiant. */
  createSoloTeam(tournamentId: string, userId: string, name: string): Promise<string>;
  deleteTeam(teamId: string): Promise<void>;
  updateSettings(tournamentId: string, settings: RegistrationSettingsUpdate): Promise<void>;
  /** Champs triés par ordre ; archivés compris si demandé. */
  fields(tournamentId: string, includeArchived: boolean): Promise<StoredField[]>;
  applyFieldsPlan(tournamentId: string, plan: FieldsPlan, now: Date): Promise<void>;
  /**
   * Check-in (#32) : l'équipe a-t-elle assez de joueurs pour jouer (validateRoster) ? Toujours
   * vrai pour une inscription sans équipe (solo en attente : son équipe naît à l'acceptation).
   */
  isTeamComplete(teamId: string): Promise<boolean>;
  /** Fixe l'heure de check-in de l'inscription et recopie l'état sur Team.checkedIn. */
  setCheckIn(registration: StoredRegistration, at: Date | null): Promise<StoredRegistration>;
  /** Inscriptions NO_SHOW encore jamais remplacées, dans l'ordre (noShowAt, id). */
  unreplacedNoShows(tournamentId: string): Promise<StoredRegistration[]>;
}

/** Accès aux inscriptions ; remplacé par un faux en mémoire dans les tests de bout en bout. */
export abstract class RegistrationsRepository {
  /** Exécute `fn` dans une transaction : tout ou rien. */
  abstract transaction<T>(fn: (tx: RegistrationsTransaction) => Promise<T>): Promise<T>;
}

// --- Implémentation Prisma ------------------------------------------------------------------

type Db = Prisma.TransactionClient;

const isPrismaError = (error: unknown, code: string): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

const toDbStatus = (status: RegistrationStatusName) => status.toUpperCase() as RegistrationStatus;
const toDbMode = (mode: RegistrationModeName) => mode.toUpperCase() as RegistrationMode;
const toDbFieldType = (type: FieldType) => type.toUpperCase() as RegistrationFieldType;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type RegistrationRow = Prisma.RegistrationGetPayload<object>;

/** Ligne Prisma → forme de l'API. Exportée pour les tests. */
export function toStoredRegistration(row: RegistrationRow): StoredRegistration {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    userId: row.userId,
    teamId: row.teamId,
    status: row.status.toLowerCase() as RegistrationStatusName,
    // Écrit par l'API après validation : on le relit tel quel
    answers: isRecord(row.answers) ? (row.answers as Answers) : {},
    waitlistedAt: row.waitlistedAt,
    decidedAt: row.decidedAt,
    decidedById: row.decidedById,
    reason: row.reason,
    // Check-in (#32) : renseignés seulement quand ils existent, pour garder la forme de #30
    ...(row.checkedInAt ? { checkedInAt: row.checkedInAt } : {}),
    ...(row.checkInDeadlineAt ? { checkInDeadlineAt: row.checkInDeadlineAt } : {}),
    ...(row.noShowAt ? { noShowAt: row.noShowAt } : {}),
    ...(row.replacesRegistrationId ? { replacesRegistrationId: row.replacesRegistrationId } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toStoredField(row: Prisma.RegistrationFieldGetPayload<object>): StoredField {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    helpText: row.helpText,
    type: row.type.toLowerCase() as FieldType,
    required: row.required,
    choices: Array.isArray(row.choices) ? (row.choices as unknown as FieldChoice[]) : null,
    min: row.min,
    max: row.max,
    order: row.order,
    archivedAt: row.archivedAt,
  };
}

const tournamentSelect = {
  id: true,
  source: true,
  readOnly: true,
  isPublic: true,
  teamSize: true,
  capacity: true,
  startsAt: true,
  registrationMode: true,
  registrationOpensAt: true,
  registrationClosesAt: true,
  checkInOpensAt: true,
  checkInClosesAt: true,
  replacementGraceMinutes: true,
  stages: { orderBy: { order: "asc" }, take: 1, select: { settings: true } },
} as const satisfies Prisma.TournamentSelect;

/** Transaction Prisma interactive. Exportée pour les tests du dépôt. */
export class PrismaRegistrationsTransaction implements RegistrationsTransaction {
  constructor(readonly db: Db) {}

  async lockTournament(id: string): Promise<RegistrationTournament | null> {
    // Requêtes paramétrées : id n'est jamais concaténé dans le SQL. Ordre fixe (tournoi puis
    // étapes) ; la génération ne verrouille que l'étape : pas d'interblocage possible.
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Tournament" WHERE id = ${id} FOR UPDATE`;
    if (rows.length === 0) return null;
    await this.db.$queryRaw`SELECT id FROM "Stage" WHERE "tournamentId" = ${id} FOR SHARE`;
    return this.findTournament(id);
  }

  async findTournament(id: string): Promise<RegistrationTournament | null> {
    const row = await this.db.tournament.findUnique({ where: { id }, select: tournamentSelect });
    if (!row) return null;
    const settings = row.stages[0]?.settings;
    const qualifiers = isRecord(settings) ? settings.qualifiers : null;
    return {
      id: row.id,
      source: row.source.toLowerCase() as RegistrationTournament["source"],
      readOnly: row.readOnly,
      isPublic: row.isPublic,
      teamSize: row.teamSize,
      capacity: row.capacity,
      startsAt: row.startsAt,
      mode: row.registrationMode.toLowerCase() as RegistrationModeName,
      opensAt: row.registrationOpensAt,
      closesAt: row.registrationClosesAt,
      firstStageQualifiers: typeof qualifiers === "number" ? qualifiers : null,
      // Absent sans plage : la forme lue par #30 et #31 reste la même
      ...(row.checkInOpensAt && row.checkInClosesAt
        ? {
            checkIn: {
              opensAt: row.checkInOpensAt,
              closesAt: row.checkInClosesAt,
              graceMinutes: row.replacementGraceMinutes,
            },
          }
        : {}),
    };
  }

  async isGenerated(tournamentId: string): Promise<boolean> {
    const match = await this.db.match.findFirst({
      where: { stage: { tournamentId } },
      select: { id: true },
    });
    return match !== null;
  }

  async counts(tournamentId: string): Promise<StatusCounts> {
    const groups = await this.db.registration.groupBy({
      by: ["status"],
      where: { tournamentId },
      _count: { _all: true },
    });
    const counts: StatusCounts = {
      pending: 0,
      accepted: 0,
      waitlisted: 0,
      rejected: 0,
      cancelled: 0,
      no_show: 0,
    };
    for (const group of groups) {
      counts[group.status.toLowerCase() as RegistrationStatusName] = group._count._all;
    }
    // Équipes importées par fichier (#47) : sans inscription, elles occupent chacune une place
    // acceptée (capacité de #30, places libres du check-in de #32)
    counts.accepted += await this.db.team.count({ where: { tournamentId, origin: "IMPORT" } });
    return counts;
  }

  async hasRegistrations(tournamentId: string): Promise<boolean> {
    const row = await this.db.registration.findFirst({
      where: { tournamentId, status: { not: "CANCELLED" } },
      select: { id: true },
    });
    return row !== null;
  }

  async findByUser(tournamentId: string, userId: string): Promise<StoredRegistration | null> {
    const row = await this.db.registration.findUnique({
      where: { tournamentId_userId: { tournamentId, userId } },
    });
    return row ? toStoredRegistration(row) : null;
  }

  async findById(tournamentId: string, id: string): Promise<StoredRegistration | null> {
    const row = await this.db.registration.findFirst({ where: { id, tournamentId } });
    return row ? toStoredRegistration(row) : null;
  }

  async create(registration: NewRegistration): Promise<StoredRegistration> {
    try {
      const row = await this.db.registration.create({
        data: {
          tournamentId: registration.tournamentId,
          userId: registration.userId,
          status: toDbStatus(registration.status),
          answers: registration.answers,
          waitlistedAt: registration.waitlistedAt,
        },
      });
      return toStoredRegistration(row);
    } catch (error) {
      if (isPrismaError(error, "P2002")) throw new RegistrationExistsError();
      throw error;
    }
  }

  async update(id: string, patch: RegistrationPatch): Promise<StoredRegistration> {
    const { status, ...rest } = patch;
    const row = await this.db.registration.update({
      where: { id },
      data: { ...rest, ...(status ? { status: toDbStatus(status) } : {}) },
    });
    return toStoredRegistration(row);
  }

  async firstWaitlisted(tournamentId: string, count: number): Promise<StoredRegistration[]> {
    const rows = await this.db.registration.findMany({
      where: { tournamentId, status: "WAITLISTED" },
      orderBy: [{ waitlistedAt: "asc" }, { id: "asc" }],
      take: count,
    });
    return rows.map(toStoredRegistration);
  }

  async waitlistPosition(registration: StoredRegistration): Promise<number> {
    const at = registration.waitlistedAt ?? registration.createdAt;
    const ahead = await this.db.registration.count({
      where: {
        tournamentId: registration.tournamentId,
        status: "WAITLISTED",
        OR: [{ waitlistedAt: { lt: at } }, { waitlistedAt: at, id: { lt: registration.id } }],
      },
    });
    return ahead + 1;
  }

  async list(tournamentId: string, query: ListQuery): Promise<RegistrationWithName[]> {
    const rows = await this.db.registration.findMany({
      where: { tournamentId, ...(query.status ? { status: toDbStatus(query.status) } : {}) },
      include: { user: { select: { displayName: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    return rows.map(({ user, ...row }) => ({
      ...toStoredRegistration(row),
      displayName: user.displayName,
    }));
  }

  async acceptedNames(tournamentId: string): Promise<string[]> {
    const rows = await this.db.registration.findMany({
      where: { tournamentId, status: "ACCEPTED" },
      select: { user: { select: { displayName: true } } },
    });
    return rows.map((row) => row.user.displayName).sort((a, b) => a.localeCompare(b, "fr"));
  }

  async displayName(userId: string): Promise<string | null> {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { displayName: true },
    });
    return user?.displayName ?? null;
  }

  async createSoloTeam(tournamentId: string, userId: string, name: string): Promise<string> {
    const team = await this.db.team.create({
      // Le joueur est capitaine et titulaire de son équipe d'un joueur (#31)
      data: {
        tournamentId,
        name,
        captainId: userId,
        members: { create: { userId, role: "STARTER" } },
      },
      select: { id: true },
    });
    return team.id;
  }

  async deleteTeam(teamId: string): Promise<void> {
    await this.db.team.deleteMany({ where: { id: teamId } });
  }

  async updateSettings(tournamentId: string, settings: RegistrationSettingsUpdate): Promise<void> {
    await this.db.tournament.update({
      where: { id: tournamentId },
      data: {
        registrationMode: toDbMode(settings.mode),
        registrationOpensAt: settings.opensAt,
        registrationClosesAt: settings.closesAt,
        capacity: settings.capacity,
      },
    });
  }

  async fields(tournamentId: string, includeArchived: boolean): Promise<StoredField[]> {
    const rows = await this.db.registrationField.findMany({
      where: { tournamentId, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: [{ order: "asc" }, { key: "asc" }],
    });
    return rows.map(toStoredField);
  }

  async isTeamComplete(teamId: string): Promise<boolean> {
    const team = await this.db.team.findUnique({
      where: { id: teamId },
      select: {
        tournament: { select: { teamSizeMin: true, teamSize: true, maxSubs: true } },
        members: { select: { userId: true, role: true } },
      },
    });
    if (!team) return false;
    return validateRoster(
      {
        starters: team.members.filter((m) => m.role === "STARTER").map((m) => m.userId),
        substitutes: team.members.filter((m) => m.role === "SUBSTITUTE").map((m) => m.userId),
      },
      team.tournament,
    ).complete;
  }

  async setCheckIn(registration: StoredRegistration, at: Date | null): Promise<StoredRegistration> {
    if (registration.teamId) {
      await this.db.team.updateMany({
        where: { id: registration.teamId },
        data: { checkedIn: at !== null },
      });
    }
    return this.update(registration.id, { checkedInAt: at });
  }

  async unreplacedNoShows(tournamentId: string): Promise<StoredRegistration[]> {
    const rows = await this.db.registration.findMany({
      where: { tournamentId, status: "NO_SHOW", replacedBy: { is: null } },
      orderBy: [{ noShowAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toStoredRegistration);
  }

  async applyFieldsPlan(tournamentId: string, plan: FieldsPlan, now: Date): Promise<void> {
    if (plan.remove.length > 0) {
      await this.db.registrationField.deleteMany({
        where: { tournamentId, key: { in: plan.remove } },
      });
    }
    if (plan.archive.length > 0) {
      await this.db.registrationField.updateMany({
        where: { tournamentId, key: { in: plan.archive }, archivedAt: null },
        data: { archivedAt: now },
      });
    }
    for (const field of plan.upsert) {
      const data = {
        label: field.label,
        helpText: field.helpText,
        type: toDbFieldType(field.type),
        required: field.required,
        choices: field.choices
          ? field.choices.map(({ key, label }) => ({ key, label }))
          : Prisma.DbNull,
        min: field.min,
        max: field.max,
        order: field.order,
      };
      await this.db.registrationField.upsert({
        where: { tournamentId_key: { tournamentId, key: field.key } },
        create: { tournamentId, key: field.key, ...data },
        update: { ...data, archivedAt: null },
      });
    }
  }
}

@Injectable()
export class PrismaRegistrationsRepository extends RegistrationsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: RegistrationsTransaction) => Promise<T>): Promise<T> {
    // Les écritures d'un même tournoi attendent leur tour derrière le verrou : délai large
    return this.prisma.$transaction((db) => fn(new PrismaRegistrationsTransaction(db)), {
      maxWait: 10_000,
      timeout: 15_000,
    });
  }
}
