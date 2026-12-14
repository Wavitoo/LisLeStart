/**
 * Étapes importées (start.gg, issue #56) : l'arbre vient de la SOURCE, il n'est jamais régénéré
 * par le moteur de formats (les arbres start.gg ont leurs propres descentes et exempts). Ce
 * module, pur, remplace pour elles `resolveFromEvents` et `planStage` :
 * - structure : les matchs tels qu'enregistrés à l'import (emplacements, liens, numérotation) ;
 * - résultats : l'historique (`replayResultEvents`, le plus récent effectif gagne), exactement
 *   comme pour une étape interne ;
 * - état dérivé : statut, scores et manches recalculés depuis le résultat appliqué.
 * L'écriture reste celle de `StageRecomputeService.recompute`, l'unique chemin (ADR 0005), qui
 * attribue aussi les points des pronostics avec `planPredictionPoints`.
 */
import { replayResultEvents, type ValidResultEvent } from "@lislestart/engine";
import type { BracketSide } from "@lislestart/shared";
import {
  matchKey,
  sameJson,
  type PlannedUpdate,
  type RejectedResult,
  type ResolvedStageMatch,
  type StageResolution,
} from "./bracket";
import type { StageSnapshot, StoredGame, StoredMatch } from "./matches.repository";

/** Étape d'un tournoi importé : sa structure ne vient pas du moteur. */
export const isImportedStage = (stage: Pick<StageSnapshot, "tournament">): boolean =>
  stage.tournament.source !== "internal";

/** Nombre de tours du bracket des gagnants, enregistré à l'import (`settings.winnersRoundCount`). */
function winnersRoundCount(stage: StageSnapshot): number {
  const k = stage.settings.winnersRoundCount;
  if (typeof k === "number" && Number.isInteger(k) && k >= 1) return k;
  return Math.max(1, ...stage.matches.map((m) => m.round));
}

/** Côté et tour d'affichage, d'après la numérotation de docs/tournament-formats.md. */
function sideOf(
  stage: StageSnapshot,
  round: number,
  k: number,
): { bracket: BracketSide | null; bracketRound: number } {
  if (stage.format !== "double_elimination") return { bracket: null, bracketRound: round };
  if (round <= k) return { bracket: "winners", bracketRound: round };
  if (round <= 3 * k - 2) return { bracket: "losers", bracketRound: round - k };
  return { bracket: "grand_final", bracketRound: round - (3 * k - 2) };
}

const participantsOf = (match: StoredMatch) => match.slots.map((s) => s.participantId);

/**
 * État d'une étape importée depuis son historique. @throws ResultEventError (moteur) si un
 * événement est mal formé : à envelopper dans `engineCall`.
 */
export function resolveImportedStage(stage: StageSnapshot): StageResolution {
  const { effective } = replayResultEvents(
    stage.events.map((e) => ({ ...e, occurredAt: e.createdAt })),
    { matchIds: stage.matches.map((m) => m.id) },
  );
  const byId = new Map(stage.matches.map((m) => [m.id, m]));
  const applied = new Map<string, ValidResultEvent>();
  const rejected: RejectedResult[] = [];

  for (const { matchId, event } of effective) {
    const match = byId.get(matchId);
    if (!match) continue;
    const [a, b] = participantsOf(match);
    const { winnerId, participants } = event.payload;
    const reject = (code: RejectedResult["code"], message: string) =>
      rejected.push({ matchId, eventId: event.id, winnerId, code, message });
    if (participants !== undefined && (participants[0] !== a || participants[1] !== b)) {
      reject("participants_changed", "Résultat ignoré : le match n'oppose plus ces participants.");
    } else if (winnerId !== a && winnerId !== b) {
      reject("winner_not_in_match", "Résultat ignoré : le vainqueur ne joue pas ce match.");
    } else {
      applied.set(matchId, event);
    }
  }

  const k = winnersRoundCount(stage);
  const matches = new Map<string, ResolvedStageMatch>();
  for (const match of stage.matches) {
    const event = applied.get(match.id);
    const isBye = match.slots.some((s) => s.isBye);
    matches.set(matchKey(match), {
      round: match.round,
      number: match.number,
      ...sideOf(stage, match.round, k),
      state: event
        ? "done"
        : isBye
          ? "bye"
          : participantsOf(match).includes(null)
            ? "pending"
            : "ready",
      winnerId: event?.payload.winnerId ?? null,
      isBye,
      slots: match.slots.map(({ score: _score, ...slot }) => slot),
    });
  }

  // Champion : vainqueur appliqué du match de plus haut tour (finale, grande finale ou reset)
  let championId: string | null = null;
  if (stage.format === "single_elimination" || stage.format === "double_elimination") {
    const last = [...stage.matches].sort((x, y) => y.round - x.round || x.number - y.number)[0];
    championId = last ? (applied.get(last.id)?.payload.winnerId ?? null) : null;
    if (stage.format === "double_elimination" && last && !applied.has(last.id)) {
      // Pas de reset joué : la grande finale décide
      const final = stage.matches.find((m) => m.round === 3 * k - 1);
      const resetExists = stage.matches.some((m) => m.round === 3 * k);
      if (final && resetExists) championId = null;
      else if (final) championId = applied.get(final.id)?.payload.winnerId ?? null;
    }
  }
  rejected.sort((x, y) => {
    const mx = byId.get(x.matchId)!;
    const my = byId.get(y.matchId)!;
    return mx.round - my.round || mx.number - my.number;
  });
  return { resolved: { championId, matches }, applied, rejected };
}

/**
 * État dérivé voulu pour chaque match d'une étape importée, comparé à la base ; ne renvoie que
 * les matchs à réécrire (idempotent). Un forfait (disqualification à la source) reste un forfait
 * avec son vainqueur et sans manche ; un match terminé sans résultat applicable redevient
 * « à venir » comme dans `planStage`.
 */
export function planImportedStage(
  matches: readonly StoredMatch[],
  { applied }: StageResolution,
): PlannedUpdate[] {
  return matches.flatMap((match) => {
    const result = applied.get(match.id)?.payload ?? null;
    const slots = match.slots.map((slot, i) => ({
      ...slot,
      score: result ? (result.gamesWon[i] ?? null) : null,
    }));
    const status = result
      ? match.status === "forfeit"
        ? "forfeit"
        : "done"
      : match.status === "done"
        ? "scheduled"
        : match.status;
    const games: StoredGame[] =
      result && status === "done"
        ? result.games.map((g) => ({
            number: g.number,
            scores: [g.scores[0], g.scores[1]],
            winnerSlot: g.winnerSlot,
            stats: g.stats,
          }))
        : [];
    const gamesChanged = !sameJson(games, match.games);
    if (status === match.status && sameJson(slots, match.slots) && !gamesChanged) return [];
    return [{ match, status, slots, games: gamesChanged ? games : null }];
  });
}
