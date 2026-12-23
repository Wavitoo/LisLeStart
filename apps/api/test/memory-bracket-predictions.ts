import type { Prisma } from "@prisma/client";
import {
  BracketPredictionsRepository,
  type BracketStage,
  type BracketTransaction,
  type StoredMyBracketPrediction,
} from "../src/predictions/bracket-predictions.repository";
import {
  bracketsOf,
  type MemoryBracketPrediction,
  type MemoryMatchesRepository,
  type Mutable,
} from "./memory-matches";
import type { MemoryPrisma } from "./support";

/**
 * Pronostics d'arbre (#53) en mémoire, sur les mêmes données que `MemoryMatchesRepository` :
 * une saisie de résultat, un pronostic de match et un pronostic d'arbre passent l'un après
 * l'autre, et le journal d'audit n'est versé qu'au COMMIT.
 */
export class MemoryBracketPredictionsRepository extends BracketPredictionsRepository {
  private lastWrite = 0;

  constructor(private readonly base: MemoryMatchesRepository) {
    super();
  }

  private stageIn(state: Mutable, stageId: string): BracketStage | null {
    const stage = this.base.stages.get(stageId);
    const tournament = stage && this.base.tournaments.get(stage.tournamentId);
    if (!stage || !tournament) return null;
    const { isPublic, ...rest } = tournament;
    return structuredClone({
      id: stage.id,
      isPublic: isPublic ?? true,
      predictionMode: this.base.modeOf(state, stageId),
      format: stage.format,
      settings: stage.settings,
      tournament: rest,
      matches: state.matches
        .filter((m) => m.stageId === stageId)
        .sort((a, b) => a.round - b.round || a.number - b.number),
    });
  }

  private static toStored({
    stageId: _,
    ...row
  }: MemoryBracketPrediction): StoredMyBracketPrediction {
    return structuredClone(row);
  }

  async stage(stageId: string): Promise<BracketStage | null> {
    return this.stageIn(this.base.state, stageId);
  }

  async prediction(userId: string, stageId: string): Promise<StoredMyBracketPrediction | null> {
    const row = bracketsOf(this.base.state).find(
      (p) => p.userId === userId && p.stageId === stageId,
    );
    return row ? MemoryBracketPredictionsRepository.toStored(row) : null;
  }

  async matchPoints(userId: string, stageId: string): Promise<number | null> {
    const ids = new Set(
      this.base.state.matches.filter((m) => m.stageId === stageId).map((m) => m.id),
    );
    const scored = this.base.state.predictions.filter(
      (p) => p.userId === userId && ids.has(p.matchId) && p.points !== null,
    );
    return scored.length === 0 ? null : scored.reduce((s, p) => s + p.points!, 0);
  }

  transaction<T>(fn: (tx: BracketTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const audit: Parameters<MemoryPrisma["auditLog"]["create"]>[0][] = [];
      // Le client d'audit de la transaction des matchs, versé au COMMIT
      const matches = this.base["tx"](working, audit);
      const tx: BracketTransaction = {
        db: matches.db as Prisma.TransactionClient,
        lockStage: async (stageId) => this.stageIn(working, stageId),
        upsert: async (userId, stageId, picks) => {
          // Comme @updatedAt : une date strictement croissante à chaque écriture
          const now = new Date(Math.max(Date.now(), this.lastWrite + 1));
          this.lastWrite = now.getTime();
          let row = bracketsOf(working).find((p) => p.userId === userId && p.stageId === stageId);
          if (row) {
            Object.assign(row, {
              picks: structuredClone(picks),
              points: null,
              pointsBreakdown: null,
              updatedAt: now,
            });
          } else {
            row = {
              id: this.base.id("bracket"),
              userId,
              stageId,
              picks: structuredClone(picks),
              points: null,
              pointsBreakdown: null,
              createdAt: now,
              updatedAt: now,
            };
            bracketsOf(working).push(row);
          }
          return MemoryBracketPredictionsRepository.toStored(row);
        },
        remove: async (userId, stageId) => {
          const before = bracketsOf(working).length;
          working.bracketPredictions = bracketsOf(working).filter(
            (p) => !(p.userId === userId && p.stageId === stageId),
          );
          return working.bracketPredictions.length < before;
        },
        setMode: async (stageId, mode) => {
          (working.modes ??= {})[stageId] = mode;
        },
        setSettings: async (stageId, settings) => {
          const stage = this.base.stages.get(stageId);
          if (stage) stage.settings = settings;
        },
        counts: async (stageId) => {
          const ids = new Set(
            working.matches.filter((m) => m.stageId === stageId).map((m) => m.id),
          );
          return {
            match: working.predictions.filter((p) => ids.has(p.matchId)).length,
            bracket: bracketsOf(working).filter((p) => p.stageId === stageId).length,
          };
        },
      };
      const result = await fn(tx);
      return { result, commit: () => this.base["flushAudit"](audit) };
    });
  }
}
