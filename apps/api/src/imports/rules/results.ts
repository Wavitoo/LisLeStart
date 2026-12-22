/**
 * Simulation d'un import de résultats (#47), sans rien écrire : les MÊMES règles que la saisie
 * (#35 : `checkResult`), la correction (#49) et le forfait (#45), appliquées par le moteur à
 * l'historique de la phase plus des événements candidats (`resolveStageHistory`, ADR 0005).
 *
 * Ordre de jeu : les lignes sont appliquées dans l'ordre des tours de l'arbre (tour, puis numéro
 * de match), jamais dans l'ordre du fichier. L'ordre des tours est un ordre de jeu valide : un
 * match n'est alimenté que par des matchs de tours précédents (branche des perdants et grande
 * finale comprises). Une ligne dont les adversaires ne sont pas encore connus à son tour (match
 * précédent absent du fichier ou refusé) est refusée : `match_not_ready`.
 *
 * Pur : aucune E/S ; l'horloge, les définitions de statistiques et les joueurs sont donnés.
 */
import type { ResultPayload, StatDefinitionInput } from "@lislestart/engine";
import type { BracketSide, ImportIssue, ImportMatchEffect } from "@lislestart/shared";
import {
  forfeitGamesWon,
  forfeitScoreOf,
  invalidations,
  matchKey,
  type EliminationFormat,
  type InvalidationImpact,
  type ResolvedStageMatch,
  type StageResolution,
} from "../../matches/bracket";
import type {
  StageSnapshot,
  StoredMatch,
  StoredResultEvent,
} from "../../matches/matches.repository";
import type { GameInput } from "../../matches/matches.schemas";
import { checkResult } from "../../matches/matches.service";
import { nextEventDate, resolveStageHistory } from "../../matches/stage-recompute.service";
import type { ResultRow, SourceRow } from "../formats";
import { error, type IssueAt } from "../parse/issues";
import { TeamIndex, type KnownTeam } from "./teams";

export interface ResultsContext {
  stage: StageSnapshot;
  format: EliminationFormat;
  /** Équipes du tournoi, pour désigner le vainqueur par identifiant, référence ou nom. */
  teams: readonly KnownTeam[];
  definitions: readonly StatDefinitionInput[];
  /** Joueurs (titulaires et remplaçants) par équipe, pour valider les statistiques. */
  playersOf: (teamId: string) => readonly string[];
  allowCorrections: boolean;
  actorId: string;
  now: Date;
}

/** Ce que la validation fera pour une ligne, dans l'ordre de jeu. */
export interface PlannedResult {
  /** Index de la ligne dans le fichier. */
  row: number;
  matchId: string;
  action: "enter" | "correct" | "forfeit";
  /** Saisie ou correction : les manches, exactement la charge utile de #35. */
  games?: GameInput[];
  /** Forfait : la charge utile de #45. */
  forfeit?: { forfeitingTeamId: string } | { both: true };
}

export interface ResultsPlan {
  planned: PlannedResult[];
  matches: ImportMatchEffect[];
  /** Résultats hors du fichier remis à zéro par l'import. */
  invalidates: InvalidationImpact[];
  /** Une correction ou un forfait sur un match joué invalide des résultats en aval. */
  requiresConfirmation: boolean;
  final: StageResolution;
}

const bracketName = (engine: ResolvedStageMatch): BracketSide | "winners" =>
  engine.bracket ?? "winners";

const where = (row: SourceRow, column: string): IssueAt =>
  row.path !== null ? { path: `${row.path}.${column}`, column } : { line: row.line, column };

/** Manches synthétisées depuis le score « vainqueur d'abord » : manches perdues, puis gagnées. */
export function gamesFromScore(score: [number, number], winnerSlot: 0 | 1): GameInput[] {
  const [won, lost] = score;
  const game = (slot: 0 | 1): GameInput => ({
    scores: slot === 0 ? [1, 0] : [0, 1],
    stats: {},
  });
  const loserSlot = winnerSlot === 0 ? 1 : 0;
  return [
    ...Array.from({ length: lost }, () => game(loserSlot)),
    ...Array.from({ length: won }, () => game(winnerSlot)),
  ];
}

export function simulateResults(rows: SourceRow<ResultRow>[], ctx: ResultsContext): ResultsPlan {
  const { stage, format } = ctx;
  const base = resolveStageHistory(stage, format);
  const index = new TeamIndex(ctx.teams);

  // Matchs désignés par (branche, tour dans la branche, numéro)
  const byRef = new Map<string, StoredMatch>();
  for (const m of stage.matches) {
    const engine = base.resolved.matches.get(matchKey(m));
    if (engine) byRef.set(`${bracketName(engine)}:${engine.bracketRound}:${m.number}`, m);
  }

  // 1. Désignation de la phase et du match, doublons
  const targets: { row: number; match: StoredMatch }[] = [];
  const seen = new Map<string, number>();
  rows.forEach((row, i) => {
    const data = row.data;
    if (!data || row.errors.length > 0) return;
    if (data.stage !== null && data.stage !== stage.id && data.stage !== String(stage.order)) {
      row.errors.push(
        error(
          "stage_mismatch",
          `Cette ligne désigne une autre phase : cet import concerne la phase ${stage.order}.`,
          { ...where(row, "stage"), value: data.stage },
        ),
      );
      return;
    }
    if (format === "single_elimination" && data.bracket !== "winners") {
      row.errors.push(
        error(
          "unknown_match",
          "Élimination simple : il n'y a ni branche des perdants ni grande finale (laisse « bracket » vide).",
          where(row, "bracket"),
        ),
      );
      return;
    }
    const key = `${data.bracket}:${data.round}:${data.match}`;
    const match = byRef.get(key);
    if (!match) {
      row.errors.push(
        error(
          "unknown_match",
          `Match introuvable : ${data.bracket}, tour ${data.round}, match ${data.match}.`,
          where(row, "match"),
        ),
      );
      return;
    }
    if (seen.has(key)) {
      row.errors.push(
        error(
          "duplicate_match",
          "Ce match figure déjà plus haut dans le fichier : une seule ligne par match.",
          where(row, "match"),
        ),
      );
      return;
    }
    seen.set(key, i);
    targets.push({ row: i, match });
  });

  // 2. Ordre de jeu : tour puis numéro (ordre topologique de l'arbre)
  targets.sort((a, b) => a.match.round - b.match.round || a.match.number - b.match.number);

  const candidates: StoredResultEvent[] = [];
  const planned: PlannedResult[] = [];
  const effects: ImportMatchEffect[] = [];
  let requiresConfirmation = false;
  // Jamais avant le dernier événement enregistré (comme la saisie) : sinon la simulation rejoue
  // le candidat AVANT un résultat existant, et ce dernier l'emporte
  let clock = nextEventDate(stage.events, ctx.now).getTime() - 1;

  for (const { row: i, match } of targets) {
    const row = rows[i]!;
    const data = row.data!;
    const fail = (code: ImportIssue["code"], message: string, column = "match") => {
      row.errors.push(error(code, message, where(row, column)));
    };
    const current = resolveStageHistory(stage, format, candidates);
    const engine = current.resolved.matches.get(matchKey(match));
    const previous = base.applied.get(match.id);
    if (match.status === "disputed") {
      fail(
        "match_not_playable",
        "Ce match est en litige : l'administrateur doit d'abord le trancher.",
      );
      continue;
    }
    if (!engine || engine.isBye || engine.state === "bye" || engine.state === "skipped") {
      fail(
        "match_not_playable",
        "Ce match ne se joue pas (exempt ou reset de grande finale inutile).",
      );
      continue;
    }
    let type: "ENTERED" | "CORRECTED";
    if (engine.state === "done") {
      if (!previous) {
        fail(
          "match_not_playable",
          "Ce match est gagné d'office (équipe disqualifiée ou emplacement vide) : il ne se saisit pas.",
        );
        continue;
      }
      if (!ctx.allowCorrections) {
        fail(
          "already_played",
          "Ce match a déjà un résultat. Pour le corriger par l'import, renvoie le fichier avec " +
            "allowCorrections (correction tracée, mécanisme de #49).",
        );
        continue;
      }
      type = "CORRECTED";
    } else if (engine.state !== "ready") {
      fail(
        "match_not_ready",
        "Les adversaires de ce match ne sont pas encore connus à ce stade : importe aussi les " +
          "matchs précédents (ou saisis-les d'abord).",
      );
      continue;
    } else {
      type = "ENTERED";
    }
    const [a, b] = engine.slots.map((s) => s.participantId);
    if (!a || !b) {
      fail("match_not_ready", "Ce match attend encore un participant.");
      continue;
    }
    const participants: [string, string] = [a, b];

    // Vainqueur désigné
    let winnerId: string | null = null;
    if (data.winner !== null) {
      const found = index.find(data.winner);
      if (found.kind !== "found") {
        fail(
          found.kind === "ambiguous" ? "ambiguous_team" : "unknown_team",
          found.kind === "ambiguous"
            ? `${found.count} équipes portent ce nom : désigne le vainqueur par sa référence externe ou son identifiant.`
            : "Vainqueur inconnu dans ce tournoi (identifiant, référence externe ou nom).",
          "winner",
        );
        continue;
      }
      winnerId = found.team.id;
      if (!participants.includes(winnerId)) {
        fail("winner_not_in_match", "Le vainqueur indiqué ne joue pas ce match.", "winner");
        continue;
      }
    }

    let payload: ResultPayload;
    let plannedRow: PlannedResult;
    if (data.forfeit !== "none") {
      const both = data.forfeit === "both";
      const forfeitingId = both ? null : data.forfeit === "a" ? a : b;
      const forfeitWinner = forfeitingId === null ? null : forfeitingId === a ? b : a;
      if (winnerId !== null && winnerId !== forfeitWinner) {
        fail(
          "score_mismatch",
          "Le vainqueur d'un forfait est l'adversaire de l'équipe forfait.",
          "winner",
        );
        continue;
      }
      if (
        previous?.payload.outcome === (both ? "double_forfeit" : "forfeit") &&
        (both || previous.payload.forfeitingId === forfeitingId)
      ) {
        fail("already_played", "Ce forfait est déjà enregistré sur ce match.", "forfeit");
        continue;
      }
      const winnerSlot = forfeitWinner === null ? null : forfeitWinner === a ? 0 : 1;
      payload = {
        outcome: both ? "double_forfeit" : "forfeit",
        ...(forfeitingId ? { forfeitingId } : {}),
        winnerId: forfeitWinner,
        participants,
        gamesWon: forfeitGamesWon(match.bestOf, winnerSlot, forfeitScoreOf(stage.settings)),
        games: [],
      } as ResultPayload;
      plannedRow = {
        row: i,
        matchId: match.id,
        action: "forfeit",
        forfeit: both ? { both: true } : { forfeitingTeamId: forfeitingId! },
      };
    } else {
      const games: GameInput[] = data.games ?? gamesFromScore(data.score!, winnerId === a ? 0 : 1);
      const players = [...ctx.playersOf(a), ...ctx.playersOf(b)];
      const checked = checkResult(ctx.definitions, players, match.bestOf, participants, games);
      if ("errors" in checked) {
        for (const e of checked.errors) {
          const stats = e.field.endsWith(".stats");
          const outcome = e.field === "games";
          row.errors.push(
            error(
              stats ? "invalid_stats" : outcome ? "score_mismatch" : "invalid_result",
              e.message,
              where(row, data.games ? e.field.replace(/^games\.(\d+)/u, "games[$1]") : "score"),
            ),
          );
        }
        continue;
      }
      const result = checked.result;
      if (result.winnerId !== winnerId) {
        fail(
          "score_mismatch",
          "Le vainqueur indiqué n'est pas celui qui a gagné les manches.",
          "winner",
        );
        continue;
      }
      if (data.score && data.games) {
        const slot = result.winnerId === a ? 0 : 1;
        const won = result.gamesWon[slot];
        const lost = result.gamesWon[slot === 0 ? 1 : 0];
        if (won !== data.score[0] || lost !== data.score[1]) {
          fail(
            "score_mismatch",
            `Le score ${data.score[0]}-${data.score[1]} ne correspond pas aux manches (${won}-${lost}).`,
            "score",
          );
          continue;
        }
      }
      payload = {
        participants,
        winnerId: result.winnerId,
        gamesWon: result.gamesWon,
        games: result.games,
      };
      plannedRow = {
        row: i,
        matchId: match.id,
        action: type === "ENTERED" ? "enter" : "correct",
        games,
      };
    }

    const candidate: StoredResultEvent = {
      id: `import-candidate-${i}`,
      matchId: match.id,
      type: previous && type === "CORRECTED" ? "CORRECTED" : "ENTERED",
      source: "INTERNAL",
      actorId: ctx.actorId,
      createdAt: new Date(++clock),
      payload,
    };
    const simulated = resolveStageHistory(stage, format, [...candidates, candidate]);
    if (simulated.applied.get(match.id)?.id !== candidate.id) {
      const rejected = simulated.rejected.find((r) => r.matchId === match.id);
      fail("invalid_result", rejected?.message ?? "Le moteur refuse ce résultat pour ce match.");
      continue;
    }
    if (type === "CORRECTED") {
      const impacts = invalidations(stage.matches, simulated).filter((x) => x.matchId !== match.id);
      if (impacts.length > 0) requiresConfirmation = true;
    }
    candidates.push(candidate);
    planned.push(plannedRow);
    effects.push({
      matchId: match.id,
      round: match.round,
      number: match.number,
      bracket: engine.bracket,
      bracketRound: engine.bracketRound,
      action:
        plannedRow.action === "forfeit" ? "forfeit" : type === "CORRECTED" ? "correct" : "enter",
    });
  }

  const final = resolveStageHistory(stage, format, candidates);
  const inFile = new Set(planned.map((p) => p.matchId));
  const invalidates = invalidations(stage.matches, final).filter((x) => !inFile.has(x.matchId));
  if (invalidates.length > 0) requiresConfirmation = true;
  return { planned, matches: effects, invalidates, requiresConfirmation, final };
}
