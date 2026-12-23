import { Injectable } from "@nestjs/common";
import type { BracketPickInput, BracketPickPoints, PredictionMode } from "@lislestart/shared";
import { Prisma } from "@prisma/client";
import {
  toBracketPicks,
  toStoredMatch,
  type StageFormatName,
  type StageSnapshot,
  type StoredBracketPrediction,
  type StoredMatch,
} from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";

/** Une phase vue par les pronostics d'arbre (#53) : réglages, mode, visibilité et matchs. */
export interface BracketStage {
  id: string;
  /** Tournoi public ; sinon la phase est traitée comme introuvable (404). */
  isPublic: boolean;
  predictionMode: PredictionMode;
  format: StageFormatName;
  settings: Record<string, unknown>;
  tournament: StageSnapshot["tournament"];
  /** Triés par tour puis numéro, exempts et sets retirés de la source compris. */
  matches: StoredMatch[];
}

/** Mon pronostic d'arbre, avec ses dates. */
export interface StoredMyBracketPrediction extends StoredBracketPrediction {
  createdAt: Date;
  updatedAt: Date;
}

/** Nombre de pronostics de chaque source sur une phase (changement de mode). */
export interface PredictionCounts {
  match: number;
  bracket: number;
}

/** Opérations d'une transaction : relecture verrouillée de la phase, puis écriture. */
export interface BracketTransaction {
  /** Client de la transaction, à passer à `AuditService.record`. */
  readonly db: Prisma.TransactionClient;
  /**
   * Relit la phase sous verrou de ligne jusqu'à la fin de la transaction : `share` pour une
   * saisie ou une suppression (elles ne s'attendent pas entre elles, mais attendent une saisie
   * de résultat ou un changement de mode) ; `update` pour un changement de mode. null si inconnue.
   */
  lockStage(stageId: string, mode: "share" | "update"): Promise<BracketStage | null>;
  /** Crée ou remplace mes choix ; les points repassent à null (aucun résultat avant le verrou). */
  upsert(
    userId: string,
    stageId: string,
    picks: BracketPickInput[],
  ): Promise<StoredMyBracketPrediction>;
  /** false si je n'avais pas de pronostic. */
  remove(userId: string, stageId: string): Promise<boolean>;
  setMode(stageId: string, mode: PredictionMode): Promise<void>;
  /** Remplace les réglages de la phase (barème des pronostics compris). */
  setSettings(stageId: string, settings: Record<string, unknown>): Promise<void>;
  counts(stageId: string): Promise<PredictionCounts>;
}

/** Accès aux pronostics d'arbre ; remplacé par un faux en mémoire dans les tests. */
export abstract class BracketPredictionsRepository {
  abstract stage(stageId: string): Promise<BracketStage | null>;
  abstract prediction(userId: string, stageId: string): Promise<StoredMyBracketPrediction | null>;
  /** Somme de mes points match par match sur la phase ; null si aucun n'est résolu. */
  abstract matchPoints(userId: string, stageId: string): Promise<number | null>;
  /** Exécute `fn` dans une transaction (tout ou rien). */
  abstract transaction<T>(fn: (tx: BracketTransaction) => Promise<T>): Promise<T>;
}

type Db = Prisma.TransactionClient;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function loadStage(db: Db, stageId: string): Promise<BracketStage | null> {
  const row = await db.stage.findUnique({
    where: { id: stageId },
    include: {
      tournament: {
        select: {
          id: true,
          gameId: true,
          source: true,
          readOnly: true,
          sourceSlug: true,
          isPublic: true,
        },
      },
      matches: {
        include: { games: { orderBy: { number: "asc" } } },
        orderBy: [{ round: "asc" }, { number: "asc" }],
      },
    },
  });
  if (!row) return null;
  const { isPublic, ...tournament } = row.tournament;
  return {
    id: row.id,
    isPublic,
    predictionMode: row.predictionMode,
    format: row.format.toLowerCase() as StageFormatName,
    settings: isRecord(row.settings) ? row.settings : {},
    tournament: {
      ...tournament,
      source: tournament.source.toLowerCase() as StageSnapshot["tournament"]["source"],
    },
    matches: row.matches.map(toStoredMatch),
  };
}

const predictionSelect = {
  id: true,
  userId: true,
  picks: true,
  points: true,
  pointsBreakdown: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.BracketPredictionSelect;

type PredictionRow = Prisma.BracketPredictionGetPayload<{ select: typeof predictionSelect }>;

function toStored(row: PredictionRow): StoredMyBracketPrediction {
  return {
    ...row,
    picks: toBracketPicks(row.picks),
    pointsBreakdown: Array.isArray(row.pointsBreakdown)
      ? (row.pointsBreakdown as unknown as BracketPickPoints[])
      : null,
  };
}

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

@Injectable()
export class PrismaBracketPredictionsRepository extends BracketPredictionsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  stage(stageId: string): Promise<BracketStage | null> {
    return loadStage(this.prisma, stageId);
  }

  async prediction(userId: string, stageId: string): Promise<StoredMyBracketPrediction | null> {
    const row = await this.prisma.bracketPrediction.findUnique({
      where: { userId_stageId: { userId, stageId } },
      select: predictionSelect,
    });
    return row ? toStored(row) : null;
  }

  async matchPoints(userId: string, stageId: string): Promise<number | null> {
    const { _sum } = await this.prisma.prediction.aggregate({
      where: { userId, match: { stageId }, points: { not: null } },
      _sum: { points: true },
    });
    return _sum.points;
  }

  async transaction<T>(fn: (tx: BracketTransaction) => Promise<T>): Promise<T> {
    const run = () =>
      this.prisma.$transaction((db) =>
        fn({
          db,
          lockStage: async (stageId, mode) => {
            // Requêtes paramétrées : stageId n'est jamais concaténé dans le SQL
            const locked =
              mode === "update"
                ? await db.$queryRaw<{ id: string }[]>`
                    SELECT id FROM "Stage" WHERE id = ${stageId} FOR UPDATE`
                : await db.$queryRaw<{ id: string }[]>`
                    SELECT id FROM "Stage" WHERE id = ${stageId} FOR SHARE`;
            return locked.length > 0 ? loadStage(db, stageId) : null;
          },
          upsert: async (userId, stageId, picks) => {
            const data = {
              picks: picks as unknown as Prisma.InputJsonValue,
              points: null,
              pointsBreakdown: Prisma.DbNull,
            };
            const row = await db.bracketPrediction.upsert({
              where: { userId_stageId: { userId, stageId } },
              create: { userId, stageId, ...data },
              update: data,
              select: predictionSelect,
            });
            return toStored(row);
          },
          remove: async (userId, stageId) => {
            const { count } = await db.bracketPrediction.deleteMany({ where: { userId, stageId } });
            return count > 0;
          },
          setMode: async (stageId, mode) => {
            await db.stage.update({ where: { id: stageId }, data: { predictionMode: mode } });
          },
          setSettings: async (stageId, settings) => {
            await db.stage.update({
              where: { id: stageId },
              data: { settings: settings as Prisma.InputJsonValue },
            });
          },
          counts: async (stageId) => {
            const [match, bracket] = await Promise.all([
              db.prediction.count({ where: { match: { stageId } } }),
              db.bracketPrediction.count({ where: { stageId } }),
            ]);
            return { match, bracket };
          },
        }),
      );
    try {
      return await run();
    } catch (error) {
      // Deux premières saisies simultanées (utilisateur, phase) : la seconde viole la clé
      // unique ; rejouée une fois, elle met à jour.
      if (isUniqueViolation(error)) return run();
      throw error;
    }
  }
}
