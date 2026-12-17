/**
 * Pont pur entre les pronostics d'arbre complet (#53) et le moteur : arbre de la phase depuis la
 * base (étape interne : `rebuild`, le moteur des formats ; étape importée : liens des
 * emplacements, structure de la source), traduction `Match.id` ↔ { tour, numéro }, issues
 * réelles des matchs et points à écrire par le recalcul. Aucune I/O.
 */
import {
  isBracketPredictable,
  predictionRoundPoints,
  scoreBracketPrediction,
  simulateBracketPicks,
  type BracketMatchOutcome,
  type BracketPick,
  type BracketSimulation,
  type LinkedMatch,
  type MatchRef,
  type PredictableBracket,
  type PredictionScoringSettings,
} from "@lislestart/engine";
import type {
  BracketPickInput,
  BracketPickIssue,
  BracketPickPoints,
  BracketSide,
  SimulatedBracketMatch,
} from "@lislestart/shared";
import { matchKey, rebuild, sameJson, type StageResolution } from "./bracket";
import { isImportedStage } from "./imported-bracket";
import type { StageSnapshot, StoredBracketPrediction, StoredMatch } from "./matches.repository";

/** Ce que la structure lit d'une étape. */
export type BracketStageInput = Pick<StageSnapshot, "format" | "settings" | "tournament"> & {
  matches: readonly StoredMatch[];
};

/** Arbre d'une phase prêt pour le moteur, avec la correspondance des identifiants. */
export interface StageBracket {
  tree: PredictableBracket;
  /** Matchs de l'arbre (sets retirés de la source exclus), par identifiant. */
  byId: Map<string, StoredMatch>;
  /** Clé « tour:numéro » → identifiant du match. */
  idOf: Map<string, string>;
  /** Côté (élimination double) de chaque match, par identifiant. */
  sideOf: Map<string, BracketSide | null>;
}

/** Nombre de tours du bracket des gagnants d'une étape importée (`settings.winnersRoundCount`). */
function importedWinnersRounds(stage: BracketStageInput, matches: readonly StoredMatch[]): number {
  const k = stage.settings.winnersRoundCount;
  if (typeof k === "number" && Number.isInteger(k) && k >= 1) return k;
  return Math.max(1, ...matches.map((m) => m.round));
}

function importedSide(format: string, round: number, k: number): BracketSide | null {
  if (format !== "double_elimination") return null;
  if (round <= k) return "winners";
  if (round <= 3 * k - 2) return "losers";
  return "grand_final";
}

/**
 * Arbre de la phase ; null si la phase n'a pas d'arbre (poules, suisse, FFA) ou pas encore de
 * matchs. @throws BracketMismatchError (étape interne incohérente avec le moteur)
 */
export function stageBracket(stage: BracketStageInput): StageBracket | null {
  if (!isBracketPredictable(stage.format)) return null;
  const format = stage.format;
  const matches = stage.matches.filter((m) => !m.sourceRemovedAt);
  if (matches.length === 0) return null;
  const byId = new Map(matches.map((m) => [m.id, m]));
  const idOf = new Map(matches.map((m) => [matchKey(m), m.id]));
  const sideOf = new Map<string, BracketSide | null>();

  if (isImportedStage(stage)) {
    const k = importedWinnersRounds(stage, matches);
    for (const m of matches) sideOf.set(m.id, importedSide(format, m.round, k));
    const linked: LinkedMatch[] = matches.map((m) => ({
      round: m.round,
      number: m.number,
      slots: [0, 1].map((i) => {
        const s = m.slots[i];
        return {
          participantId: s?.participantId ?? null,
          isBye: s?.isBye ?? false,
          from: s?.from ?? null,
          fromResult: s?.fromResult ?? null,
        };
      }) as unknown as LinkedMatch["slots"],
    }));
    return {
      tree: { kind: "linked", format, winnersRoundCount: k, matches: linked },
      byId,
      idOf,
      sideOf,
    };
  }

  const built = rebuild(format, matches, stage.settings);
  if (built.format === "double_elimination") {
    for (const m of built.bracket.matches) sideOf.set(idOf.get(matchKey(m))!, m.bracket);
    return { tree: { kind: "double_elimination", bracket: built.bracket }, byId, idOf, sideOf };
  }
  for (const m of matches) sideOf.set(m.id, null);
  return { tree: { kind: "single_elimination", bracket: built.bracket }, byId, idOf, sideOf };
}

const refOf = (m: StoredMatch): MatchRef => ({ round: m.round, number: m.number });

/** Choix de l'API → choix du moteur ; les matchs inconnus de l'arbre sont signalés à part. */
export function toEnginePicks(
  bracket: StageBracket,
  picks: readonly BracketPickInput[],
  unknownCode: "unknown_match" | "match_removed",
): { engine: BracketPick[]; positions: number[]; unknown: BracketPickIssue[] } {
  const engine: BracketPick[] = [];
  const positions: number[] = [];
  const unknown: BracketPickIssue[] = [];
  picks.forEach((pick, index) => {
    const match = bracket.byId.get(pick.matchId);
    if (!match) {
      unknown.push({
        index,
        matchId: pick.matchId,
        winnerTeamId: pick.winnerTeamId,
        code: unknownCode,
        message:
          unknownCode === "unknown_match"
            ? "Choix refusé : ce match n'existe pas dans cette phase."
            : "Choix sans effet : ce match a été retiré de la phase par la source.",
      });
      return;
    }
    engine.push({ match: refOf(match), winnerId: pick.winnerTeamId });
    positions.push(index);
  });
  return { engine, positions, unknown };
}

export interface PicksCheck {
  simulation: BracketSimulation;
  /** Choix refusés (ou devenus invalides), dans l'ordre de la liste reçue. */
  issues: BracketPickIssue[];
}

/** Simule les choix sur l'arbre et rassemble toutes les erreurs, une par choix. */
export function checkPicks(
  bracket: StageBracket,
  picks: readonly BracketPickInput[],
  unknownCode: "unknown_match" | "match_removed",
): PicksCheck {
  const { engine, positions, unknown } = toEnginePicks(bracket, picks, unknownCode);
  const simulation = simulateBracketPicks(bracket.tree, engine);
  const issues: BracketPickIssue[] = [
    ...unknown,
    ...simulation.errors.map((e) => ({
      index: positions[e.index]!,
      matchId: bracket.idOf.get(matchKey(e.match))!,
      winnerTeamId: e.winnerId,
      code: e.code,
      message: e.message,
    })),
  ].sort((a, b) => a.index - b.index);
  return { simulation, issues };
}

/** Arbre simulé pour la réponse : identifiants de match, côté et valeur de chaque match. */
export function simulatedView(
  bracket: StageBracket,
  simulation: BracketSimulation,
  scoring: PredictionScoringSettings,
): SimulatedBracketMatch[] {
  return simulation.matches.map((m) => {
    const matchId = bracket.idOf.get(matchKey(m))!;
    return {
      matchId,
      round: m.round,
      number: m.number,
      bracket: bracket.sideOf.get(matchId) ?? null,
      participants: [...m.participants],
      state: m.state,
      pickedWinnerId: m.pickedWinnerId,
      isBye: m.isBye,
      isReset: m.isReset,
      roundIndex: m.roundIndex,
      roundPoints: m.isBye ? 0 : predictionRoundPoints(scoring, m.roundIndex),
    };
  });
}

/**
 * Issue réelle de chaque match de l'arbre, depuis l'état résolu par le recalcul : résolu
 * seulement s'il est terminé avec un résultat appliqué (comme `planPredictionPoints`) ; forfait
 * et reset qui n'a pas lieu : `void` ; sinon (à venir, résultat invalidé) : `pending`.
 */
export function stageOutcomes(
  bracket: StageBracket,
  resolution: StageResolution,
): { match: MatchRef; outcome: BracketMatchOutcome }[] {
  return [...bracket.byId.values()].map((m) => {
    const engine = resolution.resolved.matches.get(matchKey(m));
    const event = resolution.applied.get(m.id);
    let outcome: BracketMatchOutcome;
    // Forfait saisi ou victoire d'office d'un tournoi interne (#45) : noté comme un match joué
    const winnerByForfeit =
      m.status === "forfeit" &&
      (engine?.outcome === "forfeit" || engine?.outcome === "walkover") &&
      engine.winnerId
        ? engine.winnerId
        : null;
    if (winnerByForfeit) outcome = { status: "walkover", winnerId: winnerByForfeit };
    else if (engine?.state === "skipped" || m.status === "forfeit") outcome = { status: "void" };
    else if (m.status === "done" && event && event.payload.winnerId !== null) {
      outcome = { status: "resolved", winnerId: event.payload.winnerId };
    } else outcome = { status: "pending" };
    return { match: refOf(m), outcome };
  });
}

/** Points et détail d'un pronostic d'arbre, sur les issues réelles. */
export function scorePicks(
  bracket: StageBracket,
  picks: readonly BracketPickInput[],
  outcomes: readonly { match: MatchRef; outcome: BracketMatchOutcome }[],
  scoring: PredictionScoringSettings,
  disqualified?: ReadonlySet<string>,
): { points: number | null; max: number; breakdown: BracketPickPoints[] } {
  const { engine, positions, unknown } = toEnginePicks(bracket, picks, "match_removed");
  const score = scoreBracketPrediction(
    bracket.tree,
    engine,
    outcomes,
    scoring,
    disqualified ? { disqualified } : {},
  );
  // Un élément par choix (doublons ignorés), dans l'ordre de la liste ; match retiré : void
  const rows: { index: number; row: BracketPickPoints }[] = [
    ...unknown.map((u) => ({
      index: u.index,
      row: {
        matchId: u.matchId,
        winnerTeamId: u.winnerTeamId,
        status: "void" as const,
        roundIndex: null,
        roundPoints: 0,
        points: 0,
      },
    })),
    ...score.breakdown.map((b) => {
      const at = engine.findIndex(
        (p) => p.match.round === b.match.round && p.match.number === b.match.number,
      );
      return {
        index: positions[at]!,
        row: {
          matchId: bracket.idOf.get(matchKey(b.match))!,
          winnerTeamId: b.winnerId,
          status: b.status,
          roundIndex: b.roundIndex,
          roundPoints: b.roundPoints,
          points: b.points,
          ...(b.disqualified ? { disqualified: true as const } : {}),
        },
      };
    }),
  ];
  rows.sort((a, b) => a.index - b.index);
  return { points: score.points, max: score.maxPoints, breakdown: rows.map((r) => r.row) };
}

export interface BracketPointsUpdate {
  id: string;
  points: number | null;
  breakdown: BracketPickPoints[];
}

/**
 * Points voulus pour tous les pronostics d'arbre de l'étape, comparés aux points et au détail
 * enregistrés ; ne renvoie que ceux qui changent (idempotent). Appelé par
 * `StageRecomputeService.recompute`, l'unique chemin d'écriture de l'état dérivé (ADR 0005).
 */
export function planBracketPoints(
  bracket: StageBracket,
  resolution: StageResolution,
  predictions: readonly StoredBracketPrediction[],
  scoring: PredictionScoringSettings,
): BracketPointsUpdate[] {
  if (predictions.length === 0) return [];
  const outcomes = stageOutcomes(bracket, resolution);
  return predictions.flatMap((prediction) => {
    const { points, breakdown } = scorePicks(
      bracket,
      prediction.picks,
      outcomes,
      scoring,
      resolution.disqualified,
    );
    if (points === prediction.points && sameJson(breakdown, prediction.pointsBreakdown)) return [];
    return [{ id: prediction.id, points, breakdown }];
  });
}
