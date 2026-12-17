import type { Prisma } from "@prisma/client";
import {
  MatchStartRepository,
  type MatchStartTransaction,
} from "../src/matches/match-start.repository";
import type { MemoryMatchesRepository } from "./memory-matches";
import type { MemoryPrisma } from "./support";

type AuditArgs = Parameters<MemoryPrisma["auditLog"]["create"]>[0];

/**
 * Lancement d'un match en mémoire, sur les mêmes données que `MemoryMatchesRepository` : la
 * transaction passe après les pronostics et saisies en cours, et avant les suivants (plus
 * strict que les verrous de PostgreSQL, testés dans `prediction-lock.postgres.test.ts`).
 * Le journal d'audit est versé dans `MemoryPrisma.auditRows` au COMMIT seulement.
 */
export class MemoryMatchStartRepository extends MatchStartRepository {
  constructor(private readonly base: MemoryMatchesRepository) {
    super();
  }

  transaction<T>(fn: (tx: MatchStartTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const audit: AuditArgs[] = [];
      const db = {
        auditLog: {
          create: async (args: AuditArgs) => {
            audit.push(args);
            return { ...args.data, id: "en-attente", createdAt: new Date(0) };
          },
        },
      } as unknown as Prisma.TransactionClient;
      const tx: MatchStartTransaction = {
        db,
        lockMatch: async (matchId) => {
          const match = working.matches.find((m) => m.id === matchId);
          if (!match) return null;
          const stage = this.base.stages.get(match.stageId)!;
          const tournament = this.base.tournaments.get(stage.tournamentId)!;
          return structuredClone({
            id: match.id,
            stageId: match.stageId,
            status: match.status,
            scheduledAt: match.scheduledAt,
            startedAt: match.startedAt,
            ...(match.lockedAt ? { lockedAt: match.lockedAt } : {}),
            slots: match.slots,
            readOnly: tournament.readOnly,
          });
        },
        lastPredictionWrite: async (matchId) => {
          const times = working.predictions
            .filter((p) => p.matchId === matchId)
            .map((p) => p.updatedAt.getTime());
          return times.length > 0 ? new Date(Math.max(...times)) : null;
        },
        start: async (matchId, expected, startedAt) => {
          const match = working.matches.find((m) => m.id === matchId);
          if (!match || match.status !== expected || match.startedAt !== null) return false;
          match.status = "live";
          match.startedAt = new Date(startedAt);
          return true;
        },
      };
      const result = await fn(tx);
      return {
        result,
        commit: async () => {
          for (const entry of audit) await this.base.auditSink?.auditLog.create(entry);
        },
      };
    });
  }
}
