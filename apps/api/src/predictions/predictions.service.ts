import { Injectable, NotFoundException } from "@nestjs/common";
import { isPredictionLocked, sharePercents } from "@lislestart/engine";
import type {
  MatchCrowd,
  TournamentCrowdResponse,
  TournamentFriendPredictionsResponse,
} from "@lislestart/shared";
import {
  PredictionsRepository,
  type PredictionCount,
  type StoredMatch,
} from "./predictions.repository";

/** « 2-1 » → [2, 1] ; null pour une valeur mal formée. */
export function parseScore(value: string | null): [number, number] | null {
  const match = value?.match(/^(\d+)-(\d+)$/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

const countsOf = (counts: PredictionCount[], matchId: string) =>
  counts.filter((c) => c.matchId === matchId);

/**
 * Répartition du public et pronostics des amis. Rien n'est renvoyé pour un match encore ouvert :
 * la règle « visible après verrouillage » est tenue ici, sur l'horloge du serveur.
 */
@Injectable()
export class PredictionsService {
  constructor(private readonly predictions: PredictionsRepository) {}

  async crowd(tournamentId: string, now = new Date()): Promise<TournamentCrowdResponse> {
    const locked = await this.lockedMatches(tournamentId, now);
    const ids = locked.map((m) => m.id);
    const [winners, scores] = ids.length
      ? await Promise.all([this.predictions.winnerCounts(ids), this.predictions.scoreCounts(ids)])
      : [[], []];

    const matches = locked.map((match): MatchCrowd => {
      const picked = countsOf(winners, match.id);
      const counts = match.participantIds.map(
        (id) => picked.find((c) => c.value === id)?.count ?? 0,
      );
      const predictionCount = picked.reduce((sum, c) => sum + c.count, 0);
      const winnerPercents = sharePercents(counts);
      const scored = countsOf(scores, match.id)
        .flatMap((c) => {
          const score = parseScore(c.value);
          return score ? [{ score, count: c.count }] : [];
        })
        .sort((a, b) => b.count - a.count);
      const scorePercents = sharePercents(scored.map((s) => s.count));
      return {
        matchId: match.id,
        predictionCount,
        winners: match.participantIds.map((participantId, i) => ({
          participantId,
          count: counts[i] ?? 0,
          percent: winnerPercents[i] ?? 0,
        })),
        scores: scored.map((s, i) => ({ ...s, percent: scorePercents[i] ?? 0 })),
      };
    });
    return { serverTime: now.toISOString(), matches };
  }

  async friends(
    tournamentId: string,
    userId: string,
    now = new Date(),
  ): Promise<TournamentFriendPredictionsResponse> {
    const ids = (await this.lockedMatches(tournamentId, now)).map((m) => m.id);
    const [groupNames, rows] = await Promise.all([
      this.predictions.groupNames(userId),
      ids.length ? this.predictions.friendPredictions(userId, ids) : Promise.resolve([]),
    ]);
    return {
      groupNames,
      matches: ids.map((matchId) => ({
        matchId,
        predictions: rows
          .filter((r) => r.matchId === matchId)
          .map((r) => ({
            userId: r.userId,
            displayName: r.displayName,
            isMe: r.userId === userId,
            winnerId: r.winner,
            score: parseScore(r.score),
          }))
          // Ma ligne d'abord, comme sur la maquette
          .sort((a, b) => Number(b.isMe) - Number(a.isMe)),
      })),
    };
  }

  private async lockedMatches(tournamentId: string, now: Date): Promise<StoredMatch[]> {
    const tournament = await this.predictions.tournament(tournamentId);
    // Tournoi sur invitation : même réponse qu'un tournoi inexistant, pour ne rien divulguer
    if (!tournament?.isPublic) throw new NotFoundException("Tournoi introuvable.");
    const matches = await this.predictions.matches(tournamentId);
    return matches.filter((m) =>
      isPredictionLocked({ status: m.status, locksAt: m.startedAt }, now),
    );
  }
}
