import type { StoredMatch } from "../src/matches/matches.repository";
import {
  MatchPredictionsRepository,
  type PredictionTargetMatch,
  type PredictionTargetStage,
  type PredictionTransaction,
  type PredictionWithMatch,
  type StoredPrediction,
} from "../src/predictions/match-predictions.repository";
import type { MemoryMatchesRepository, MemoryPrediction, Mutable } from "./memory-matches";

/**
 * Pronostics en mémoire, sur les mêmes données que `MemoryMatchesRepository` : une saisie de
 * résultat et un pronostic voient la même base et passent l'un après l'autre.
 */
export class MemoryMatchPredictionsRepository extends MatchPredictionsRepository {
  private lastWrite = 0;

  constructor(private readonly base: MemoryMatchesRepository) {
    super();
  }

  private target(state: Mutable, matchId: string): PredictionTargetMatch | null {
    const match = state.matches.find((m) => m.id === matchId);
    return match ? this.toTarget(match) : null;
  }

  private toTarget(match: StoredMatch): PredictionTargetMatch {
    const stage = this.base.stages.get(match.stageId)!;
    const tournament = this.base.tournaments.get(stage.tournamentId)!;
    return structuredClone({
      id: match.id,
      stageId: match.stageId,
      stageOrder: stage.order,
      tournamentId: stage.tournamentId,
      isPublic: tournament.isPublic ?? true,
      predictionMode: this.base.modeOf(this.base.state, match.stageId),
      round: match.round,
      number: match.number,
      bestOf: match.bestOf,
      status: match.status,
      scheduledAt: match.scheduledAt,
      startedAt: match.startedAt,
      // Verrou figé (#46), comme le dépôt Prisma : présent seulement quand il est fixé
      ...(match.lockedAt ? { lockedAt: match.lockedAt } : {}),
      slots: match.slots,
    });
  }

  private static toStored({ id: _, ...row }: MemoryPrediction): StoredPrediction {
    return structuredClone(row);
  }

  async match(matchId: string): Promise<PredictionTargetMatch | null> {
    return this.target(this.base.state, matchId);
  }

  async stage(stageId: string): Promise<PredictionTargetStage | null> {
    const stage = this.base.stages.get(stageId);
    if (!stage) return null;
    const tournament = this.base.tournaments.get(stage.tournamentId)!;
    return structuredClone({
      isPublic: tournament.isPublic ?? true,
      matches: this.base.state.matches
        .filter((m) => m.stageId === stageId)
        .map(({ status, scheduledAt, startedAt, lockedAt, slots }) => ({
          status,
          scheduledAt,
          startedAt,
          ...(lockedAt ? { lockedAt } : {}),
          slots,
        })),
    });
  }

  async prediction(userId: string, matchId: string): Promise<StoredPrediction | null> {
    const row = this.base.state.predictions.find(
      (p) => p.userId === userId && p.matchId === matchId,
    );
    return row ? MemoryMatchPredictionsRepository.toStored(row) : null;
  }

  async mine(userId: string, tournamentId?: string): Promise<PredictionWithMatch[]> {
    return this.base.state.predictions
      .filter((p) => p.userId === userId)
      .map((p) => ({
        prediction: MemoryMatchPredictionsRepository.toStored(p),
        match: this.target(this.base.state, p.matchId)!,
      }))
      .filter((row) => !tournamentId || row.match.tournamentId === tournamentId);
  }

  transaction<T>(fn: (tx: PredictionTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const tx: PredictionTransaction = {
        lockMatch: async (matchId) => this.target(working, matchId),
        upsert: async ({ userId, matchId, winner, score }) => {
          // Comme @updatedAt : une date strictement croissante à chaque écriture
          const now = new Date(Math.max(Date.now(), this.lastWrite + 1));
          this.lastWrite = now.getTime();
          let row = working.predictions.find((p) => p.userId === userId && p.matchId === matchId);
          if (row) {
            Object.assign(row, { winner, score, updatedAt: now });
          } else {
            row = {
              id: this.base.id("prediction"),
              userId,
              matchId,
              winner,
              score,
              points: null,
              createdAt: now,
              updatedAt: now,
            };
            working.predictions.push(row);
          }
          return MemoryMatchPredictionsRepository.toStored(row);
        },
      };
      return { result: await fn(tx) };
    });
  }
}
