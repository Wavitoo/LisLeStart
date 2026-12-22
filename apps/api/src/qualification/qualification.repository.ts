import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  PrismaMatchesTransaction,
  type MatchesTransaction,
  type NewMatch,
  type StageFormatName,
} from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";

/** Une phase du tournoi, telle que la qualification la lit (ordre, format, réglages). */
export interface StageInfo {
  id: string;
  order: number;
  format: StageFormatName;
  settings: Record<string, unknown>;
}

/**
 * Transaction des qualifications : celle des matchs (#35, même verrou d'étape, même écriture des
 * matchs, même journal d'audit), plus ce qui est propre à #43. Tout ou rien.
 */
export interface QualificationTransaction {
  readonly matches: MatchesTransaction;
  readonly db: Prisma.TransactionClient;
  /** Phases du tournoi, par ordre croissant. */
  stagesOf(tournamentId: string): Promise<StageInfo[]>;
  /** Remplace `Stage.settings` (JSON). */
  setStageSettings(stageId: string, settings: Record<string, unknown>): Promise<void>;
  /** Ajoute des matchs à une phase qui en a déjà (regénération qui agrandit l'arbre). */
  addMatches(stageId: string, matches: NewMatch[]): Promise<void>;
  /** Supprime des matchs sans pronostic (regénération qui réduit l'arbre). */
  deleteMatches(ids: string[]): Promise<void>;
  /** Tournoi de chaque équipe connue parmi `ids` (les inconnues sont absentes). */
  teamsByIds(ids: string[]): Promise<{ id: string; tournamentId: string }[]>;
}

/** Accès aux données des qualifications ; remplacé par un faux en mémoire dans les tests. */
export abstract class QualificationRepository {
  /** Exécute `fn` dans une transaction : tout ou rien. */
  abstract transaction<T>(fn: (tx: QualificationTransaction) => Promise<T>): Promise<T>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Exportée pour l'import de fichier (#47), qui compose ses transactions sur le même client. */
export class PrismaQualificationTransaction implements QualificationTransaction {
  readonly matches: PrismaMatchesTransaction;

  constructor(readonly db: Prisma.TransactionClient) {
    this.matches = new PrismaMatchesTransaction(db);
  }

  async stagesOf(tournamentId: string): Promise<StageInfo[]> {
    const rows = await this.db.stage.findMany({
      where: { tournamentId },
      select: { id: true, order: true, format: true, settings: true },
      orderBy: { order: "asc" },
    });
    return rows.map((r) => ({
      id: r.id,
      order: r.order,
      format: r.format.toLowerCase() as StageFormatName,
      settings: isRecord(r.settings) ? r.settings : {},
    }));
  }

  async setStageSettings(stageId: string, settings: Record<string, unknown>): Promise<void> {
    await this.db.stage.update({
      where: { id: stageId },
      data: { settings: settings as Prisma.InputJsonValue },
    });
  }

  async addMatches(stageId: string, matches: NewMatch[]): Promise<void> {
    if (matches.length === 0) return;
    await this.db.match.createMany({
      data: matches.map((m) => ({
        stageId,
        round: m.round,
        number: m.number,
        bestOf: m.bestOf,
        status: m.status.toUpperCase() as Prisma.MatchCreateManyInput["status"],
        slots: m.slots as unknown as Prisma.InputJsonValue,
      })),
    });
  }

  async deleteMatches(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.match.deleteMany({ where: { id: { in: ids } } });
  }

  teamsByIds(ids: string[]): Promise<{ id: string; tournamentId: string }[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.db.team.findMany({
      where: { id: { in: ids } },
      select: { id: true, tournamentId: true },
    });
  }
}

@Injectable()
export class PrismaQualificationRepository extends QualificationRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: QualificationTransaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction((db) => fn(new PrismaQualificationTransaction(db)), {
      maxWait: 10_000,
      timeout: 15_000,
    });
  }
}
