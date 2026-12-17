/**
 * Accès aux données de la planification (#46) : tournoi, phases, matchs, horaires par tour,
 * postes, membres des équipes, et l'outbox des notifications dans la même transaction.
 * Remplacé par un faux en mémoire dans les tests (test/memory-schedule.ts).
 *
 * Ordre des verrous : tournoi, puis phases (par identifiant), puis matchs — le même ordre que le
 * check-in (#32, tournoi puis étape) et que les saisies (étape puis match) : aucun interblocage.
 */
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  toStoredSlots,
  type MatchStatusName,
  type StageFormatName,
  type StoredSlot,
} from "../matches/matches.repository";
import {
  PrismaNotificationOutbox,
  type NotificationOutbox,
} from "../notifications/notifications.repository";
import { PrismaService } from "../prisma/prisma.service";

export type ScheduleSourceName = "ROUND" | "MANUAL";
export type StationKindName = "POSTE" | "TABLE" | "TERRAIN" | "AUTRE";

export interface ScheduleTournament {
  id: string;
  isPublic: boolean;
  readOnly: boolean;
  source: "internal" | "file_import" | "startgg";
  location: "online" | "onsite" | "mixed";
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** Durée par défaut du jeu, en minutes ; null : constante. */
  gameMinutes: number | null;
}

export interface ScheduleStage {
  id: string;
  tournamentId: string;
  order: number;
  format: StageFormatName;
  settings: Record<string, unknown>;
}

export interface ScheduleMatchRow {
  id: string;
  stageId: string;
  round: number;
  number: number;
  bestOf: number;
  status: MatchStatusName;
  scheduledAt: Date | null;
  startedAt: Date | null;
  lockedAt: Date | null;
  scheduleSource: ScheduleSourceName | null;
  estimatedDurationMinutes: number | null;
  stationId: string | null;
  calledAt: Date | null;
  callCount: number;
  slots: StoredSlot[];
}

export interface RoundScheduleRow {
  stageId: string;
  round: number;
  startsAt: Date;
  durationMinutes: number | null;
}

export interface StationRow {
  id: string;
  tournamentId: string;
  name: string;
  nameKey: string;
  kind: StationKindName;
  note: string | null;
  active: boolean;
  order: number;
  createdAt: Date;
}

export interface MemberRow {
  teamId: string;
  userId: string;
}

/** Champs d'un match modifiés par la planification ; absent : inchangé. */
export interface MatchSchedulePatch {
  scheduledAt?: Date | null;
  scheduleSource?: ScheduleSourceName | null;
  estimatedDurationMinutes?: number | null;
  stationId?: string | null;
  lockedAt?: Date | null;
  status?: MatchStatusName;
  calledAt?: Date | null;
  callCount?: number;
}

export type NewStation = Omit<StationRow, "id" | "createdAt">;

/** Nom de poste déjà pris dans le tournoi (contrainte unique sur le nom normalisé). */
export class StationNameTakenError extends Error {}

export interface ScheduleTransaction {
  /** Client de la transaction, pour l'audit. */
  readonly db: Prisma.TransactionClient;
  /** Outbox des notifications, dans cette transaction. */
  readonly outbox: NotificationOutbox;
  /** Tournoi verrouillé (FOR UPDATE) jusqu'à la fin de la transaction ; null s'il n'existe pas. */
  lockTournament(id: string): Promise<ScheduleTournament | null>;
  /** Verrouille des phases, dans l'ordre de leurs identifiants. */
  lockStages(ids: string[]): Promise<void>;
  tournament(id: string): Promise<ScheduleTournament | null>;
  stage(id: string): Promise<ScheduleStage | null>;
  stagesOf(tournamentId: string): Promise<ScheduleStage[]>;
  /** Tournoi d'un match ; null si le match n'existe pas. */
  tournamentIdOfMatch(matchId: string): Promise<string | null>;
  /** Tous les matchs du tournoi (toutes phases), triés par phase, tour, numéro. */
  matchesOf(tournamentId: string): Promise<ScheduleMatchRow[]>;
  /** Met à jour le match s'il a toujours le statut attendu ; false sinon. */
  updateMatch(id: string, expected: MatchStatusName, patch: MatchSchedulePatch): Promise<boolean>;
  roundSchedulesOf(tournamentId: string): Promise<RoundScheduleRow[]>;
  upsertRoundSchedules(rows: RoundScheduleRow[]): Promise<void>;
  /** Supprime des horaires de tour (tous ceux de la phase si `rounds` est null). */
  deleteRoundSchedules(stageId: string, rounds: number[] | null): Promise<number>;
  stationsOf(tournamentId: string): Promise<StationRow[]>;
  /** @throws StationNameTakenError */
  createStation(station: NewStation): Promise<StationRow>;
  /** @throws StationNameTakenError */
  updateStation(id: string, patch: Partial<NewStation>): Promise<StationRow>;
  deleteStation(id: string): Promise<void>;
  /** Membres (titulaires et remplaçants) des équipes données. */
  membersOf(teamIds: string[]): Promise<MemberRow[]>;
  /** Nom affiché des équipes (nom d'équipe, ou pseudo en solo). */
  teamNames(teamIds: string[]): Promise<Map<string, string>>;
  /** Équipes du tournoi dont l'utilisateur est membre (titulaire ou remplaçant). */
  teamsOfUser(tournamentId: string, userId: string): Promise<string[]>;
}

export abstract class ScheduleRepository {
  /** Tout ou rien. */
  abstract transaction<T>(fn: (tx: ScheduleTransaction) => Promise<T>): Promise<T>;
  /** Lecture sans verrou (pages publiques, aperçus). */
  abstract read<T>(fn: (tx: ScheduleTransaction) => Promise<T>): Promise<T>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const lower = <T extends string>(value: string) => value.toLowerCase() as T;

const tournamentSelect = {
  id: true,
  isPublic: true,
  readOnly: true,
  source: true,
  location: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  game: { select: { defaultMatchDurationMinutes: true } },
} as const satisfies Prisma.TournamentSelect;

type TournamentRow = Prisma.TournamentGetPayload<{ select: typeof tournamentSelect }>;

const toTournament = (row: TournamentRow): ScheduleTournament => ({
  id: row.id,
  isPublic: row.isPublic,
  readOnly: row.readOnly,
  source: lower(row.source),
  location: lower(row.location),
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  timezone: row.timezone,
  gameMinutes: row.game.defaultMatchDurationMinutes,
});

const stageSelect = {
  id: true,
  tournamentId: true,
  order: true,
  format: true,
  settings: true,
} as const satisfies Prisma.StageSelect;

type StageRow = Prisma.StageGetPayload<{ select: typeof stageSelect }>;

const toStage = (row: StageRow): ScheduleStage => ({
  id: row.id,
  tournamentId: row.tournamentId,
  order: row.order,
  format: lower(row.format),
  settings: isRecord(row.settings) ? row.settings : {},
});

const matchSelect = {
  id: true,
  stageId: true,
  round: true,
  number: true,
  bestOf: true,
  status: true,
  scheduledAt: true,
  startedAt: true,
  lockedAt: true,
  scheduleSource: true,
  estimatedDurationMinutes: true,
  stationId: true,
  calledAt: true,
  callCount: true,
  slots: true,
} as const satisfies Prisma.MatchSelect;

type MatchRow = Prisma.MatchGetPayload<{ select: typeof matchSelect }>;

const toMatch = (row: MatchRow): ScheduleMatchRow => ({
  ...row,
  status: lower(row.status),
  slots: toStoredSlots(row.slots),
});

const stationSelect = {
  id: true,
  tournamentId: true,
  name: true,
  nameKey: true,
  kind: true,
  note: true,
  active: true,
  order: true,
  createdAt: true,
} as const satisfies Prisma.StationSelect;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/** Exportée pour les tests du dépôt. */
export class PrismaScheduleTransaction implements ScheduleTransaction {
  readonly outbox: NotificationOutbox;

  constructor(
    readonly db: Prisma.TransactionClient,
    private readonly locking: boolean,
  ) {
    this.outbox = new PrismaNotificationOutbox(db);
  }

  async lockTournament(id: string): Promise<ScheduleTournament | null> {
    if (this.locking) {
      // Requête paramétrée : l'identifiant n'est jamais concaténé dans le SQL
      const rows = await this.db.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Tournament" WHERE id = ${id} FOR UPDATE`;
      if (rows.length === 0) return null;
    }
    return this.tournament(id);
  }

  async lockStages(ids: string[]): Promise<void> {
    if (!this.locking) return;
    for (const id of [...new Set(ids)].sort()) {
      await this.db.$queryRaw`SELECT id FROM "Stage" WHERE id = ${id} FOR UPDATE`;
    }
  }

  async tournament(id: string): Promise<ScheduleTournament | null> {
    const row = await this.db.tournament.findUnique({ where: { id }, select: tournamentSelect });
    return row ? toTournament(row) : null;
  }

  async stage(id: string): Promise<ScheduleStage | null> {
    const row = await this.db.stage.findUnique({ where: { id }, select: stageSelect });
    return row ? toStage(row) : null;
  }

  async stagesOf(tournamentId: string): Promise<ScheduleStage[]> {
    const rows = await this.db.stage.findMany({
      where: { tournamentId },
      orderBy: { order: "asc" },
      select: stageSelect,
    });
    return rows.map(toStage);
  }

  async tournamentIdOfMatch(matchId: string): Promise<string | null> {
    const row = await this.db.match.findUnique({
      where: { id: matchId },
      select: { stage: { select: { tournamentId: true } } },
    });
    return row?.stage.tournamentId ?? null;
  }

  async matchesOf(tournamentId: string): Promise<ScheduleMatchRow[]> {
    const rows = await this.db.match.findMany({
      where: { stage: { tournamentId } },
      orderBy: [{ stage: { order: "asc" } }, { round: "asc" }, { number: "asc" }],
      select: matchSelect,
    });
    return rows.map(toMatch);
  }

  async updateMatch(
    id: string,
    expected: MatchStatusName,
    patch: MatchSchedulePatch,
  ): Promise<boolean> {
    const { status, ...rest } = patch;
    const { count } = await this.db.match.updateMany({
      where: { id, status: expected.toUpperCase() as Prisma.EnumMatchStatusFilter["equals"] },
      data: {
        ...rest,
        ...(status ? { status: status.toUpperCase() as Prisma.MatchUpdateInput["status"] } : {}),
      } as Prisma.MatchUncheckedUpdateManyInput,
    });
    return count === 1;
  }

  roundSchedulesOf(tournamentId: string): Promise<RoundScheduleRow[]> {
    return this.db.roundSchedule.findMany({
      where: { stage: { tournamentId } },
      orderBy: [{ stageId: "asc" }, { round: "asc" }],
      select: { stageId: true, round: true, startsAt: true, durationMinutes: true },
    });
  }

  async upsertRoundSchedules(rows: RoundScheduleRow[]): Promise<void> {
    for (const r of rows) {
      await this.db.roundSchedule.upsert({
        where: { stageId_round: { stageId: r.stageId, round: r.round } },
        create: r,
        update: { startsAt: r.startsAt, durationMinutes: r.durationMinutes },
      });
    }
  }

  async deleteRoundSchedules(stageId: string, rounds: number[] | null): Promise<number> {
    const { count } = await this.db.roundSchedule.deleteMany({
      where: { stageId, ...(rounds ? { round: { in: rounds } } : {}) },
    });
    return count;
  }

  stationsOf(tournamentId: string): Promise<StationRow[]> {
    return this.db.station.findMany({
      where: { tournamentId },
      orderBy: [{ order: "asc" }, { id: "asc" }],
      select: stationSelect,
    });
  }

  async createStation(station: NewStation): Promise<StationRow> {
    try {
      return await this.db.station.create({ data: station, select: stationSelect });
    } catch (error) {
      if (isUniqueViolation(error)) throw new StationNameTakenError();
      throw error;
    }
  }

  async updateStation(id: string, patch: Partial<NewStation>): Promise<StationRow> {
    try {
      return await this.db.station.update({ where: { id }, data: patch, select: stationSelect });
    } catch (error) {
      if (isUniqueViolation(error)) throw new StationNameTakenError();
      throw error;
    }
  }

  async deleteStation(id: string): Promise<void> {
    await this.db.station.delete({ where: { id } });
  }

  membersOf(teamIds: string[]): Promise<MemberRow[]> {
    if (teamIds.length === 0) return Promise.resolve([]);
    return this.db.teamMember.findMany({
      where: { teamId: { in: teamIds } },
      select: { teamId: true, userId: true },
      orderBy: [{ teamId: "asc" }, { userId: "asc" }],
    });
  }

  async teamNames(teamIds: string[]): Promise<Map<string, string>> {
    if (teamIds.length === 0) return new Map();
    const rows = await this.db.team.findMany({
      where: { id: { in: teamIds } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async teamsOfUser(tournamentId: string, userId: string): Promise<string[]> {
    const rows = await this.db.teamMember.findMany({
      where: { tournamentId, userId },
      select: { teamId: true },
    });
    return rows.map((r) => r.teamId);
  }
}

@Injectable()
export class PrismaScheduleRepository extends ScheduleRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: ScheduleTransaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((db) => fn(new PrismaScheduleTransaction(db, true)), {
      maxWait: 10_000,
      timeout: 15_000,
    });
  }

  read<T>(fn: (tx: ScheduleTransaction) => Promise<T>): Promise<T> {
    return fn(new PrismaScheduleTransaction(this.prisma, false));
  }
}
