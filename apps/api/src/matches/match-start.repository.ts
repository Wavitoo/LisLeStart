import { Injectable } from "@nestjs/common";
import type { MatchStatus as DbMatchStatus, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { toStoredSlots, type MatchStatusName, type StoredSlot } from "./matches.repository";

/** Un match vu par le démarrage : état, dates, emplacements et tournoi. */
export interface StartableMatch {
  id: string;
  stageId: string;
  status: MatchStatusName;
  scheduledAt: Date | null;
  startedAt: Date | null;
  /** Verrou figé par une reprogrammation (#46) ; absent tant qu'il n'y en a pas. */
  lockedAt?: Date | null;
  slots: StoredSlot[];
  /** Tournoi importé (start.gg, fichier) : ses matchs suivent la source. */
  readOnly: boolean;
}

/** Opérations de la transaction de démarrage, sous verrou exclusif de l'étape puis du match. */
export interface MatchStartTransaction {
  /** Client de la transaction, pour écrire l'entrée d'audit avec le démarrage. */
  readonly db: Prisma.TransactionClient;
  /**
   * Verrouille l'étape puis le match (`SELECT … FOR UPDATE`, même ordre que la saisie d'un
   * résultat) et relit le match. Le verrou exclusif du match attend la fin des pronostics en
   * cours (`FOR SHARE`) et bloque les suivants jusqu'au COMMIT. null si inconnu.
   */
  lockMatch(matchId: string): Promise<StartableMatch | null>;
  /** Dernière écriture d'un pronostic sur ce match (`Prediction.updatedAt`), null si aucun. */
  lastPredictionWrite(matchId: string): Promise<Date | null>;
  /** Passe le match en direct avec ce début ; false si le statut a changé entre-temps. */
  start(matchId: string, expected: MatchStatusName, startedAt: Date): Promise<boolean>;
}

/** Accès au démarrage d'un match ; remplacé par un faux en mémoire dans les tests. */
export abstract class MatchStartRepository {
  abstract transaction<T>(fn: (tx: MatchStartTransaction) => Promise<T>): Promise<T>;
}

const toDbStatus = (status: MatchStatusName) => status.toUpperCase() as DbMatchStatus;

@Injectable()
export class PrismaMatchStartRepository extends MatchStartRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: MatchStartTransaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      (db) =>
        fn({
          db,
          lockMatch: async (matchId) => {
            // Requêtes paramétrées : matchId n'est jamais concaténé dans le SQL
            const owner = await db.match.findUnique({
              where: { id: matchId },
              select: { stageId: true },
            });
            if (!owner) return null;
            await db.$queryRaw`SELECT id FROM "Stage" WHERE id = ${owner.stageId} FOR UPDATE`;
            const locked = await db.$queryRaw<{ id: string }[]>`
              SELECT id FROM "Match" WHERE id = ${matchId} FOR UPDATE`;
            if (locked.length === 0) return null;
            const row = await db.match.findUnique({
              where: { id: matchId },
              select: {
                id: true,
                stageId: true,
                status: true,
                scheduledAt: true,
                startedAt: true,
                lockedAt: true,
                slots: true,
                stage: { select: { tournament: { select: { readOnly: true } } } },
              },
            });
            if (!row) return null;
            return {
              id: row.id,
              stageId: row.stageId,
              status: row.status.toLowerCase() as MatchStatusName,
              scheduledAt: row.scheduledAt,
              startedAt: row.startedAt,
              ...(row.lockedAt ? { lockedAt: row.lockedAt } : {}),
              slots: toStoredSlots(row.slots),
              readOnly: row.stage.tournament.readOnly,
            };
          },
          lastPredictionWrite: async (matchId) => {
            const last = await db.prediction.aggregate({
              where: { matchId },
              _max: { updatedAt: true },
            });
            return last._max.updatedAt;
          },
          start: async (matchId, expected, startedAt) => {
            const { count } = await db.match.updateMany({
              where: { id: matchId, status: toDbStatus(expected), startedAt: null },
              data: { status: "LIVE", startedAt },
            });
            return count === 1;
          },
        }),
      { maxWait: 10_000, timeout: 15_000 },
    );
  }
}
