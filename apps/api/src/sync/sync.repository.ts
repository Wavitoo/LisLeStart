/**
 * État persistant de la synchronisation (#57), une ligne `TournamentSync` par tournoi importé :
 * la synchronisation repart de cet état après un redémarrage. Un faux en mémoire le remplace
 * dans les tests (test/sync/memory-sync.ts).
 */
import { Injectable } from "@nestjs/common";
import type { Prisma, SyncStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

export type SyncStatusName =
  "inactive" | "running" | "waiting_retry" | "paused" | "token_rejected" | "finished";

export interface SyncWarning {
  code: string;
  message: string;
  at: string;
}

export interface SyncRecord {
  tournamentId: string;
  enabled: boolean;
  forceWindow: boolean;
  status: SyncStatusName;
  intervalSeconds: number;
  baseIntervalSeconds: number;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastFullPassAt: Date | null;
  nextRunAt: Date | null;
  lastManualRunAt: Date | null;
  consecutiveFailures: number;
  circuitOpenedAt: Date | null;
  lastErrorCode: string | null;
  cursorUpdatedAfter: Date | null;
  finalPassDone: boolean;
  requestsLastRun: number;
  requestsTotal: number;
  cacheHitsLastRun: number;
  staleServedAt: Date | null;
  staleAgeSeconds: number | null;
  warnings: SyncWarning[];
}

export type SyncPatch = Partial<Omit<SyncRecord, "tournamentId">>;

/** Ce que la synchronisation lit d'un tournoi (aucun nom de participant). */
export interface SyncTournamentInfo {
  id: string;
  source: "INTERNAL" | "FILE_IMPORT" | "STARTGG";
  externalId: string | null;
  sourceSlug: string | null;
  startsAt: Date;
  endsAt: Date;
  participants: number;
  /** Références des participants à la source (identifiants techniques, aucun nom). */
  participantRefs: string[];
  phases: number;
  matches: number;
  /** Matchs pas encore terminés (hors exempts et sets retirés à la source). */
  unfinished: number;
  live: number;
}

export abstract class SyncRepository {
  abstract find(tournamentId: string): Promise<SyncRecord | null>;
  abstract tournament(tournamentId: string): Promise<SyncTournamentInfo | null>;
  /** Crée la ligne si elle n'existe pas (`create`), sinon applique `patch`. */
  abstract upsert(
    tournamentId: string,
    create: Omit<SyncRecord, "tournamentId">,
    patch: SyncPatch,
  ): Promise<SyncRecord>;
  abstract update(tournamentId: string, patch: SyncPatch): Promise<SyncRecord>;
  /** Synchronisations activées et pas terminées (reprise au démarrage, capacité). */
  abstract listActive(): Promise<SyncRecord[]>;
}

/** Valeurs d'une ligne neuve. */
export function newSyncRecord(intervalSeconds: number): Omit<SyncRecord, "tournamentId"> {
  return {
    enabled: false,
    forceWindow: false,
    status: "inactive",
    intervalSeconds,
    baseIntervalSeconds: intervalSeconds,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastFullPassAt: null,
    nextRunAt: null,
    lastManualRunAt: null,
    consecutiveFailures: 0,
    circuitOpenedAt: null,
    lastErrorCode: null,
    cursorUpdatedAfter: null,
    finalPassDone: false,
    requestsLastRun: 0,
    requestsTotal: 0,
    cacheHitsLastRun: 0,
    staleServedAt: null,
    staleAgeSeconds: null,
    warnings: [],
  };
}

function isWarning(w: Prisma.JsonValue): w is Prisma.JsonObject & SyncWarning {
  if (typeof w !== "object" || w === null || Array.isArray(w)) return false;
  const o = w as Record<string, unknown>;
  return typeof o.code === "string" && typeof o.message === "string" && typeof o.at === "string";
}

type Row = Prisma.TournamentSyncGetPayload<object>;

function toRecord(row: Row): SyncRecord {
  return {
    ...row,
    status: row.status.toLowerCase() as SyncStatusName,
    warnings: Array.isArray(row.warnings)
      ? row.warnings.filter(isWarning).map((w) => ({ code: w.code, message: w.message, at: w.at }))
      : [],
  };
}

function toData(patch: SyncPatch): Prisma.TournamentSyncUncheckedUpdateInput {
  const { status, warnings, ...rest } = patch;
  return {
    ...rest,
    ...(status ? { status: status.toUpperCase() as SyncStatus } : {}),
    ...(warnings ? { warnings: warnings as unknown as Prisma.InputJsonValue } : {}),
  };
}

const FINISHED_STATUSES = ["DONE", "FORFEIT"] as const;

@Injectable()
export class PrismaSyncRepository extends SyncRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async find(tournamentId: string): Promise<SyncRecord | null> {
    const row = await this.prisma.tournamentSync.findUnique({ where: { tournamentId } });
    return row ? toRecord(row) : null;
  }

  async tournament(tournamentId: string): Promise<SyncTournamentInfo | null> {
    const t = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      select: {
        id: true,
        source: true,
        externalId: true,
        sourceSlug: true,
        startsAt: true,
        endsAt: true,
        _count: { select: { teams: true, stages: true } },
        teams: { select: { externalId: true }, where: { externalId: { not: null } } },
      },
    });
    if (!t) return null;
    const inTournament = { stage: { tournamentId }, sourceRemovedAt: null };
    const [matches, unfinished, live] = await Promise.all([
      this.prisma.match.count({ where: inTournament }),
      this.prisma.match.count({
        where: { ...inTournament, status: { notIn: [...FINISHED_STATUSES] } },
      }),
      this.prisma.match.count({ where: { ...inTournament, status: { in: ["LIVE", "CALLED"] } } }),
    ]);
    return {
      id: t.id,
      source: t.source,
      externalId: t.externalId,
      sourceSlug: t.sourceSlug,
      startsAt: t.startsAt,
      endsAt: t.endsAt,
      participants: t._count.teams,
      participantRefs: t.teams.flatMap((team) => (team.externalId ? [team.externalId] : [])),
      phases: t._count.stages,
      matches,
      unfinished,
      live,
    };
  }

  async upsert(
    tournamentId: string,
    create: Omit<SyncRecord, "tournamentId">,
    patch: SyncPatch,
  ): Promise<SyncRecord> {
    const row = await this.prisma.tournamentSync.upsert({
      where: { tournamentId },
      create: {
        ...(toData({ ...create, ...patch }) as Prisma.TournamentSyncUncheckedCreateInput),
        tournamentId,
      },
      update: toData(patch),
    });
    return toRecord(row);
  }

  async update(tournamentId: string, patch: SyncPatch): Promise<SyncRecord> {
    const row = await this.prisma.tournamentSync.update({
      where: { tournamentId },
      data: toData(patch),
    });
    return toRecord(row);
  }

  async listActive(): Promise<SyncRecord[]> {
    const rows = await this.prisma.tournamentSync.findMany({
      where: { enabled: true, status: { notIn: ["FINISHED", "TOKEN_REJECTED", "INACTIVE"] } },
      orderBy: { tournamentId: "asc" },
    });
    return rows.map(toRecord);
  }
}
