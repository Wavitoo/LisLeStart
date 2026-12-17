/**
 * Points des pronostics match par match, calculés depuis l'état résolu d'une étape : pur, sans
 * I/O. Appelé par `StageRecomputeService.recompute`, l'unique chemin d'écriture de l'état dérivé
 * (ADR 0005) : une saisie, une correction ou une synchronisation remet les points à jour dans la
 * même transaction. Barème et calcul : `scorePrediction` (#55), voir docs/predictions.md.
 */
import { ConflictException } from "@nestjs/common";
import {
  parsePredictionScoring,
  predictionRoundIndex,
  PredictionScoringError,
  scorePrediction,
  type PredictionMatchResult,
  type PredictionScoringSettings,
} from "@lislestart/engine";
import { matchKey, type StageResolution } from "./bracket";
import type {
  StageFormatName,
  StageSnapshot,
  StoredMatch,
  StoredMatchPrediction,
} from "./matches.repository";

/** Pronostics à réécrire, regroupés par nouvelle valeur de points (peu de requêtes). */
export type PointsPlan = Map<number | null, string[]>;

/** Nombre de tours du bracket des gagnants (k pour 2^k places). */
function winnersRoundCount(format: StageFormatName, resolution: StageResolution): number {
  let k = 1;
  for (const m of resolution.resolved.matches.values()) {
    if (format === "single_elimination" || m.bracket === "winners") k = Math.max(k, m.round);
  }
  return k;
}

/**
 * Issue du match pour le barème : résolue seulement s'il est terminé avec un résultat appliqué.
 * Match décidé sans jeu (#45, statut `forfeit`) : forfait saisi ou victoire d'office, le
 * vainqueur est crédité sans bonus de score exact ; double forfait : annulé (points null).
 */
function matchResult(
  match: StoredMatch,
  resolution: StageResolution,
): { result: PredictionMatchResult; participants: [string, string] | null } {
  const event = resolution.applied.get(match.id);
  const [a, b] = match.slots.map((s) => s.participantId);
  if (match.status === "forfeit" && a && b) {
    const engine = resolution.resolved.matches.get(matchKey(match));
    const winnerId = event ? event.payload.winnerId : (engine?.winnerId ?? null);
    const decided = event ? event.payload.outcome === "forfeit" : engine?.outcome === "walkover";
    return {
      result: decided && winnerId ? { status: "walkover", winnerId } : { status: "cancelled" },
      participants: [a, b],
    };
  }
  if (match.status !== "done" || !event || !a || !b || match.slots.some((s) => s.isBye)) {
    return { result: { status: "pending" }, participants: null };
  }
  const { winnerId, gamesWon } = event.payload;
  if (winnerId === null) return { result: { status: "cancelled" }, participants: [a, b] };
  return {
    result: { status: "resolved", winnerId, gamesWon: [gamesWon[0], gamesWon[1]] },
    participants: [a, b],
  };
}

/** Barème de l'étape ; invalide → 409 plutôt qu'un barème par défaut appliqué en silence. */
export function stageScoring(settings: Record<string, unknown>): PredictionScoringSettings {
  try {
    return parsePredictionScoring(settings.predictionScoring);
  } catch (error) {
    if (error instanceof PredictionScoringError) {
      throw new ConflictException(
        `Barème des pronostics invalide dans les réglages de l'étape : ${error.message}`,
      );
    }
    throw error;
  }
}

/**
 * Points voulus pour les pronostics des matchs `matchIds`, comparés aux points enregistrés ;
 * ne renvoie que ceux qui changent (idempotent). Match non résolu (pas encore joué, résultat
 * invalidé par une correction) : null, jamais 0.
 */
export function planPredictionPoints(
  stage: StageSnapshot,
  format: StageFormatName,
  resolution: StageResolution,
  predictions: readonly StoredMatchPrediction[],
): PointsPlan {
  const plan: PointsPlan = new Map();
  if (predictions.length === 0) return plan;
  const settings = stageScoring(stage.settings);
  const k = winnersRoundCount(format, resolution);
  const byId = new Map(stage.matches.map((m) => [m.id, m]));

  for (const prediction of predictions) {
    const match = byId.get(prediction.matchId);
    if (!match || !resolution.resolved.matches.has(matchKey(match))) continue;
    const { result, participants } = matchResult(match, resolution);
    const points =
      participants === null
        ? null
        : scorePrediction(
            { winnerId: prediction.winner, score: prediction.score },
            {
              bestOf: match.bestOf,
              roundIndex: predictionRoundIndex({
                format,
                round: match.round,
                winnersRoundCount: k,
              }),
              participants,
              result,
            },
            settings,
          ).points;
    if (points === prediction.points) continue;
    plan.set(points, [...(plan.get(points) ?? []), prediction.id]);
  }
  return plan;
}
