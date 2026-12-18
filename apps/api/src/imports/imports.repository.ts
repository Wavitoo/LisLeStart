/**
 * Accès aux données de l'import de fichiers (#47). Une transaction d'import réunit, sur le MÊME
 * client, les transactions des matchs (#35, #49), des forfaits (#45) et des qualifications (#43) :
 * les résultats importés passent par leurs services sans aucune copie de règle, et tout est
 * validé ou annulé ensemble.
 *
 * Ordre des verrous, comme les inscriptions (#30) : le lot, puis le tournoi (FOR UPDATE, étapes
 * FOR SHARE), puis l'étape (FOR UPDATE, pris par les services des matchs). Jamais l'inverse.
 */
import { Injectable } from "@nestjs/common";
import type { ImportFileFormat, ImportKind, ImportStatus } from "@lislestart/shared";
import { Prisma } from "@prisma/client";
import {
  PrismaForfeitsTransaction,
  type ForfeitsTransaction,
} from "../forfeits/forfeits.repository";
import { PrismaMatchesTransaction, type MatchesTransaction } from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";
import {
  PrismaQualificationTransaction,
  type QualificationTransaction,
} from "../qualification/qualification.repository";

export interface ImportTournament {
  id: string;
  source: "internal" | "file_import" | "startgg";
  readOnly: boolean;
  gameId: string;
  capacity: number;
  /** Taille maximale d'une équipe (1 : solo). */
  teamSize: number;
  hasCheckIn: boolean;
}

/** Une équipe du tournoi, telle que l'import la lit. */
export interface ImportTeam {
  id: string;
  name: string;
  seed: number | null;
  externalId: string | null;
  checkedIn: boolean;
  origin: "registration" | "import";
  importBatchId: string | null;
}

export interface NewImportTeam {
  name: string;
  nameKey: string;
  seed: number | null;
  externalId: string | null;
  checkedIn: boolean;
}

export interface StoredBatch {
  id: string;
  tournamentId: string | null;
  kind: ImportKind;
  format: ImportFileFormat;
  stageId: string | null;
  allowCorrections: boolean;
  status: ImportStatus;
  createdById: string | null;
  createdAt: Date;
  expiresAt: Date;
  committedAt: Date | null;
  cancelledAt: Date | null;
  revertedAt: Date | null;
  stateVersion: string;
  fileSha256: string;
  fileSize: number;
  rowCount: number;
  errorCount: number;
  summary: Record<string, unknown>;
  rows: Record<string, unknown> | null;
}

export type NewBatch = Omit<
  StoredBatch,
  "id" | "createdAt" | "committedAt" | "cancelledAt" | "revertedAt" | "status"
> & { activeKey: string };

export interface BatchPatch {
  status: ImportStatus;
  summary?: Record<string, unknown>;
  committedAt?: Date;
  cancelledAt?: Date;
  revertedAt?: Date;
  tournamentId?: string | null;
}

/** Un lot actif existe déjà pour ce tournoi et ce type (contrainte unique sur activeKey). */
export class ActiveBatchExistsError extends Error {}

/** Opérations d'une transaction d'import : tout ou rien. */
export interface ImportsTransaction {
  readonly db: Prisma.TransactionClient;
  readonly matches: MatchesTransaction;
  readonly forfeits: ForfeitsTransaction;
  readonly qualification: QualificationTransaction;
  /** Verrou exclusif sur le tournoi et partagé sur ses étapes ; null s'il n'existe pas. */
  lockTournament(id: string): Promise<ImportTournament | null>;
  /** Toutes les équipes du tournoi (inscrites, importées, de démonstration). */
  teams(tournamentId: string): Promise<ImportTeam[]>;
  /** Places occupées (#30) : inscriptions acceptées et équipes importées. */
  occupied(tournamentId: string): Promise<number>;
  /** Une phase du tournoi a-t-elle des matchs ? */
  isGenerated(tournamentId: string): Promise<boolean>;
  /** Le tournoi a-t-il des inscriptions (hors annulées) ou des pronostics ? */
  hasActivity(tournamentId: string): Promise<boolean>;
  gameExists(gameId: string): Promise<boolean>;
  /** Crée des équipes importées (origin IMPORT, sans compte ni membre) ; renvoie leurs ids. */
  createTeams(tournamentId: string, batchId: string, teams: NewImportTeam[]): Promise<string[]>;
  /** Supprime les équipes importées par ce lot ; renvoie le nombre supprimé. */
  deleteBatchTeams(batchId: string): Promise<number>;
  deleteTournament(id: string): Promise<void>;
  /** Pronostics match par match sur ces matchs. */
  countPredictions(matchIds: string[]): Promise<number>;
  countBracketPredictions(stageId: string): Promise<number>;
  createBatch(batch: NewBatch): Promise<StoredBatch>;
  /** Verrou exclusif sur le lot. */
  lockBatch(id: string): Promise<StoredBatch | null>;
  /** Lot actif (aperçu) pour cette clé. */
  activeBatch(activeKey: string): Promise<StoredBatch | null>;
  /**
   * Change l'état du lot s'il a toujours l'état attendu ; renvoie false sinon. Hors aperçu, la
   * clé d'activité et les lignes sont effacées.
   */
  updateBatch(id: string, expected: ImportStatus, patch: BatchPatch): Promise<boolean>;
}

/** Accès aux lots ; remplacé par un faux en mémoire dans les tests. */
export abstract class ImportsRepository {
  abstract transaction<T>(
    fn: (tx: ImportsTransaction) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T>;
  abstract findBatch(id: string): Promise<StoredBatch | null>;
  /** Aperçus dont l'échéance est passée, les plus anciens d'abord. */
  abstract expiredPreviews(now: Date, limit: number): Promise<{ id: string }[]>;
}

// --- Implémentation Prisma ------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type BatchRow = Prisma.ImportBatchGetPayload<object>;

function toStoredBatch(row: BatchRow): StoredBatch {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    kind: row.kind.toLowerCase() as ImportKind,
    format: row.format.toLowerCase() as ImportFileFormat,
    stageId: row.stageId,
    allowCorrections: row.allowCorrections,
    status: row.status.toLowerCase() as ImportStatus,
    createdById: row.createdById,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    committedAt: row.committedAt,
    cancelledAt: row.cancelledAt,
    revertedAt: row.revertedAt,
    stateVersion: row.stateVersion,
    fileSha256: row.fileSha256,
    fileSize: row.fileSize,
    rowCount: row.rowCount,
    errorCount: row.errorCount,
    summary: isRecord(row.summary) ? row.summary : {},
    rows: isRecord(row.rows) ? row.rows : null,
  };
}

const dbStatus = (status: ImportStatus) =>
  status.toUpperCase() as Prisma.ImportBatchCreateInput["status"] & string;

/** Exportée pour les tests du dépôt. */
export class PrismaImportsTransaction implements ImportsTransaction {
  readonly matches: PrismaMatchesTransaction;
  readonly forfeits: PrismaForfeitsTransaction;
  readonly qualification: PrismaQualificationTransaction;

  constructor(readonly db: Prisma.TransactionClient) {
    this.matches = new PrismaMatchesTransaction(db);
    this.forfeits = new PrismaForfeitsTransaction(db);
    this.qualification = new PrismaQualificationTransaction(db);
  }

  async lockTournament(id: string): Promise<ImportTournament | null> {
    // Requêtes paramétrées : id n'est jamais concaténé dans le SQL
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Tournament" WHERE id = ${id} FOR UPDATE`;
    if (rows.length === 0) return null;
    await this.db.$queryRaw`SELECT id FROM "Stage" WHERE "tournamentId" = ${id} FOR SHARE`;
    const t = await this.db.tournament.findUnique({
      where: { id },
      select: {
        id: true,
        source: true,
        readOnly: true,
        gameId: true,
        capacity: true,
        teamSize: true,
        checkInClosesAt: true,
      },
    });
    if (!t) return null;
    return {
      id: t.id,
      source: t.source.toLowerCase() as ImportTournament["source"],
      readOnly: t.readOnly,
      gameId: t.gameId,
      capacity: t.capacity,
      teamSize: t.teamSize,
      hasCheckIn: t.checkInClosesAt !== null,
    };
  }

  async teams(tournamentId: string): Promise<ImportTeam[]> {
    const rows = await this.db.team.findMany({
      where: { tournamentId },
      select: {
        id: true,
        name: true,
        seed: true,
        externalId: true,
        checkedIn: true,
        origin: true,
        importBatchId: true,
      },
      orderBy: { id: "asc" },
    });
    return rows.map((r) => ({ ...r, origin: r.origin === "IMPORT" ? "import" : "registration" }));
  }

  async occupied(tournamentId: string): Promise<number> {
    const [accepted, imported] = await Promise.all([
      this.db.registration.count({ where: { tournamentId, status: "ACCEPTED" } }),
      this.db.team.count({ where: { tournamentId, origin: "IMPORT" } }),
    ]);
    return accepted + imported;
  }

  async isGenerated(tournamentId: string): Promise<boolean> {
    const match = await this.db.match.findFirst({
      where: { stage: { tournamentId } },
      select: { id: true },
    });
    return match !== null;
  }

  async hasActivity(tournamentId: string): Promise<boolean> {
    const [registration, prediction] = await Promise.all([
      this.db.registration.findFirst({
        where: { tournamentId, status: { not: "CANCELLED" } },
        select: { id: true },
      }),
      this.db.bracketPrediction.findFirst({
        where: { stage: { tournamentId } },
        select: { id: true },
      }),
    ]);
    return registration !== null || prediction !== null;
  }

  async gameExists(gameId: string): Promise<boolean> {
    return (
      (await this.db.game.findUnique({ where: { id: gameId }, select: { id: true } })) !== null
    );
  }

  async createTeams(
    tournamentId: string,
    batchId: string,
    teams: NewImportTeam[],
  ): Promise<string[]> {
    const ids: string[] = [];
    // Une par une, dans l'ordre du fichier : les identifiants suivent l'ordre des lignes
    for (const team of teams) {
      const row = await this.db.team.create({
        data: {
          tournamentId,
          name: team.name,
          nameKey: team.nameKey,
          seed: team.seed,
          externalId: team.externalId,
          checkedIn: team.checkedIn,
          origin: "IMPORT",
          importBatchId: batchId,
        },
        select: { id: true },
      });
      ids.push(row.id);
    }
    return ids;
  }

  async deleteBatchTeams(batchId: string): Promise<number> {
    const { count } = await this.db.team.deleteMany({
      where: { importBatchId: batchId, origin: "IMPORT" },
    });
    return count;
  }

  async deleteTournament(id: string): Promise<void> {
    await this.db.tournament.delete({ where: { id } });
  }

  countPredictions(matchIds: string[]): Promise<number> {
    if (matchIds.length === 0) return Promise.resolve(0);
    return this.db.prediction.count({ where: { matchId: { in: matchIds } } });
  }

  countBracketPredictions(stageId: string): Promise<number> {
    return this.db.bracketPrediction.count({ where: { stageId } });
  }

  async createBatch(batch: NewBatch): Promise<StoredBatch> {
    try {
      const row = await this.db.importBatch.create({
        data: {
          tournamentId: batch.tournamentId,
          kind: batch.kind.toUpperCase() as Prisma.ImportBatchCreateInput["kind"],
          format: batch.format.toUpperCase() as Prisma.ImportBatchCreateInput["format"],
          stageId: batch.stageId,
          allowCorrections: batch.allowCorrections,
          status: "PREVIEW",
          activeKey: batch.activeKey,
          createdById: batch.createdById,
          expiresAt: batch.expiresAt,
          stateVersion: batch.stateVersion,
          fileSha256: batch.fileSha256,
          fileSize: batch.fileSize,
          rowCount: batch.rowCount,
          errorCount: batch.errorCount,
          summary: batch.summary as Prisma.InputJsonValue,
          rows: (batch.rows ?? Prisma.DbNull) as Prisma.InputJsonValue,
        },
      });
      return toStoredBatch(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ActiveBatchExistsError();
      }
      throw error;
    }
  }

  async lockBatch(id: string): Promise<StoredBatch | null> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "ImportBatch" WHERE id = ${id} FOR UPDATE`;
    if (rows.length === 0) return null;
    const row = await this.db.importBatch.findUnique({ where: { id } });
    return row ? toStoredBatch(row) : null;
  }

  async activeBatch(activeKey: string): Promise<StoredBatch | null> {
    const row = await this.db.importBatch.findUnique({ where: { activeKey } });
    return row ? toStoredBatch(row) : null;
  }

  async updateBatch(id: string, expected: ImportStatus, patch: BatchPatch): Promise<boolean> {
    const { count } = await this.db.importBatch.updateMany({
      where: { id, status: dbStatus(expected) },
      data: {
        status: dbStatus(patch.status),
        ...(patch.status === "preview" ? {} : { activeKey: null, rows: Prisma.DbNull }),
        ...(patch.summary ? { summary: patch.summary as Prisma.InputJsonValue } : {}),
        ...(patch.committedAt ? { committedAt: patch.committedAt } : {}),
        ...(patch.cancelledAt ? { cancelledAt: patch.cancelledAt } : {}),
        ...(patch.revertedAt ? { revertedAt: patch.revertedAt } : {}),
        ...(patch.tournamentId !== undefined ? { tournamentId: patch.tournamentId } : {}),
      },
    });
    return count === 1;
  }
}

@Injectable()
export class PrismaImportsRepository extends ImportsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(
    fn: (tx: ImportsTransaction) => Promise<T>,
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    return this.prisma.$transaction((db) => fn(new PrismaImportsTransaction(db)), {
      maxWait: 10_000,
      timeout: options.timeoutMs ?? 15_000,
    });
  }

  async findBatch(id: string): Promise<StoredBatch | null> {
    const row = await this.prisma.importBatch.findUnique({ where: { id } });
    return row ? toStoredBatch(row) : null;
  }

  expiredPreviews(now: Date, limit: number): Promise<{ id: string }[]> {
    return this.prisma.importBatch.findMany({
      where: { status: "PREVIEW", expiresAt: { lte: now } },
      select: { id: true },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
      take: limit,
    });
  }
}
