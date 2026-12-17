import { Injectable } from "@nestjs/common";
import type { PredictionMode } from "@lislestart/shared";
import { Prisma } from "@prisma/client";
import {
  toStoredSlots,
  type MatchStatusName,
  type StoredSlot,
} from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";

/** Un match vu par les pronostics : état, verrouillage, emplacements et visibilité du tournoi. */
export interface PredictionTargetMatch {
  id: string;
  stageId: string;
  stageOrder: number;
  tournamentId: string;
  /** Tournoi public ; sinon le match est traité comme introuvable (404). */
  isPublic: boolean;
  /** Mode de pronostic de la phase (#53) : le pronostic de match est refusé en BRACKET. */
  predictionMode: PredictionMode;
  round: number;
  number: number;
  bestOf: number;
  status: MatchStatusName;
  scheduledAt: Date | null;
  /** Verrouillage des pronostics (horloge du serveur). */
  startedAt: Date | null;
  /** Verrou figé par une reprogrammation (#46) ; absent tant qu'il n'y en a pas. */
  lockedAt?: Date | null;
  slots: StoredSlot[];
}

/** Une ligne `Prediction`. */
export interface StoredPrediction {
  userId: string;
  matchId: string;
  winner: string;
  /** « A-B » dans l'ordre des emplacements. */
  score: string | null;
  points: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PredictionWrite {
  userId: string;
  matchId: string;
  winner: string;
  score: string | null;
}

/** Opérations de la transaction d'un pronostic : relecture verrouillée du match, puis écriture. */
export interface PredictionTransaction {
  /**
   * Relit le match sous un verrou partagé jusqu'à la fin de la transaction (`FOR SHARE`) : les
   * pronostics d'un même match ne s'attendent pas entre eux, mais une saisie de résultat qui
   * modifie le match attend la fin de la transaction, et inversement. null si inconnu.
   */
  lockMatch(matchId: string): Promise<PredictionTargetMatch | null>;
  /** Crée ou remplace le pronostic (userId, matchId) ; `createdAt` n'est jamais modifié. */
  upsert(write: PredictionWrite): Promise<StoredPrediction>;
}

/** Une phase vue par le verrouillage : visibilité du tournoi et matchs (exempts compris). */
export interface PredictionTargetStage {
  isPublic: boolean;
  matches: Pick<
    PredictionTargetMatch,
    "status" | "scheduledAt" | "startedAt" | "lockedAt" | "slots"
  >[];
}

/** Pronostic de l'utilisateur, avec son match. */
export interface PredictionWithMatch {
  prediction: StoredPrediction;
  match: PredictionTargetMatch;
}

/** Accès aux pronostics de l'utilisateur ; remplacé par un faux en mémoire dans les tests. */
export abstract class MatchPredictionsRepository {
  abstract match(matchId: string): Promise<PredictionTargetMatch | null>;
  /** Une phase et ses matchs ; null si inconnue. */
  abstract stage(stageId: string): Promise<PredictionTargetStage | null>;
  abstract prediction(userId: string, matchId: string): Promise<StoredPrediction | null>;
  /** Tous les pronostics de l'utilisateur, éventuellement d'un seul tournoi (non triés). */
  abstract mine(userId: string, tournamentId?: string): Promise<PredictionWithMatch[]>;
  /** Exécute `fn` dans une transaction (tout ou rien). */
  abstract transaction<T>(fn: (tx: PredictionTransaction) => Promise<T>): Promise<T>;
}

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
  slots: true,
  stage: {
    select: {
      order: true,
      tournamentId: true,
      predictionMode: true,
      tournament: { select: { isPublic: true } },
    },
  },
} as const satisfies Prisma.MatchSelect;

type MatchRow = Prisma.MatchGetPayload<{ select: typeof matchSelect }>;

function toTarget(row: MatchRow): PredictionTargetMatch {
  return {
    id: row.id,
    stageId: row.stageId,
    stageOrder: row.stage.order,
    tournamentId: row.stage.tournamentId,
    isPublic: row.stage.tournament.isPublic,
    predictionMode: row.stage.predictionMode,
    round: row.round,
    number: row.number,
    bestOf: row.bestOf,
    status: row.status.toLowerCase() as MatchStatusName,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    ...(row.lockedAt ? { lockedAt: row.lockedAt } : {}),
    slots: toStoredSlots(row.slots),
  };
}

const predictionSelect = {
  userId: true,
  matchId: true,
  winner: true,
  score: true,
  points: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.PredictionSelect;

type Db = Prisma.TransactionClient;

async function findMatch(db: Db, matchId: string): Promise<PredictionTargetMatch | null> {
  const row = await db.match.findUnique({ where: { id: matchId }, select: matchSelect });
  return row ? toTarget(row) : null;
}

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

@Injectable()
export class PrismaMatchPredictionsRepository extends MatchPredictionsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  match(matchId: string): Promise<PredictionTargetMatch | null> {
    return findMatch(this.prisma, matchId);
  }

  async stage(stageId: string): Promise<PredictionTargetStage | null> {
    const row = await this.prisma.stage.findUnique({
      where: { id: stageId },
      select: {
        tournament: { select: { isPublic: true } },
        matches: {
          select: { status: true, scheduledAt: true, startedAt: true, lockedAt: true, slots: true },
        },
      },
    });
    if (!row) return null;
    return {
      isPublic: row.tournament.isPublic,
      matches: row.matches.map((m) => ({
        status: m.status.toLowerCase() as MatchStatusName,
        scheduledAt: m.scheduledAt,
        startedAt: m.startedAt,
        ...(m.lockedAt ? { lockedAt: m.lockedAt } : {}),
        slots: toStoredSlots(m.slots),
      })),
    };
  }

  prediction(userId: string, matchId: string): Promise<StoredPrediction | null> {
    return this.prisma.prediction.findUnique({
      where: { userId_matchId: { userId, matchId } },
      select: predictionSelect,
    });
  }

  async mine(userId: string, tournamentId?: string): Promise<PredictionWithMatch[]> {
    const rows = await this.prisma.prediction.findMany({
      where: { userId, ...(tournamentId ? { match: { stage: { tournamentId } } } : {}) },
      select: { ...predictionSelect, match: { select: matchSelect } },
    });
    return rows.map(({ match, ...prediction }) => ({ prediction, match: toTarget(match) }));
  }

  async transaction<T>(fn: (tx: PredictionTransaction) => Promise<T>): Promise<T> {
    const run = () =>
      this.prisma.$transaction(async (db) =>
        fn({
          lockMatch: async (matchId) => {
            // Requêtes paramétrées : matchId n'est jamais concaténé dans le SQL. La phase d'abord
            // (même ordre que le recalcul, pas d'interblocage) : un changement de mode (#53),
            // qui la verrouille en écriture, attend la fin de ce pronostic, et inversement
            await db.$queryRaw`
              SELECT s.id FROM "Stage" s JOIN "Match" m ON m."stageId" = s.id
              WHERE m.id = ${matchId} FOR SHARE OF s`;
            const locked = await db.$queryRaw<{ id: string }[]>`
              SELECT id FROM "Match" WHERE id = ${matchId} FOR SHARE`;
            return locked.length > 0 ? findMatch(db, matchId) : null;
          },
          upsert: ({ userId, matchId, winner, score }) =>
            db.prediction.upsert({
              where: { userId_matchId: { userId, matchId } },
              create: { userId, matchId, winner, score },
              update: { winner, score },
              select: predictionSelect,
            }),
        }),
      );
    try {
      return await run();
    } catch (error) {
      // Deux premiers pronostics simultanés sur (utilisateur, match) : le second insère après le
      // premier et viole la clé unique. On rejoue la transaction une fois : elle met à jour.
      if (isUniqueViolation(error)) return run();
      throw error;
    }
  }
}
