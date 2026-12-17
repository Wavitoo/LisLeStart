/**
 * Pont pur entre le moteur (`@lislestart/engine`) et les lignes `Match` : génération des matchs
 * d'une étape, reconstruction de l'arbre depuis la base, résolution de l'étape depuis l'historique
 * des résultats et calcul de l'état dérivé à écrire. Aucune I/O : testable sans Nest ni base.
 */
import {
  applyDoubleResults,
  applyResults,
  buildBracket,
  buildDoubleBracket,
  DEFAULT_DOUBLE_ELIMINATION_SETTINGS,
  gamesToWin,
  type DoubleEliminationBracket,
  type DoubleEliminationSettings,
  type EffectiveResult,
  type EliminationOutcomeKind,
  type EliminationResultInput,
  type SingleEliminationBracket,
  type ValidResultEvent,
} from "@lislestart/engine";
import type { BracketSide, Participant } from "@lislestart/shared";
import type {
  MatchStatusName,
  NewMatch,
  StageFormatName,
  StageTeam,
  StoredGame,
  StoredMatch,
  StoredSlot,
} from "./matches.repository";

export const ELIMINATION_FORMATS = ["single_elimination", "double_elimination"] as const;
export type EliminationFormat = (typeof ELIMINATION_FORMATS)[number];

export const isEliminationFormat = (format: StageFormatName): format is EliminationFormat =>
  (ELIMINATION_FORMATS as readonly string[]).includes(format);

/** État d'un match selon le moteur (`skipped` : reset de grande finale qui n'a pas lieu). */
export type EngineState = "bye" | "pending" | "ready" | "done" | "skipped";

/** Match résolu par le moteur, quel que soit le format. */
export interface ResolvedStageMatch {
  round: number;
  number: number;
  /** null en élimination simple. */
  bracket: BracketSide | null;
  bracketRound: number;
  state: EngineState;
  winnerId: string | null;
  isBye: boolean;
  slots: Omit<StoredSlot, "score">[];
  /** Décision sans jeu (#45) : forfait, double forfait, victoire d'office. Absent sinon. */
  outcome?: EliminationOutcomeKind;
}

export interface ResolvedStage {
  championId: string | null;
  /** Équipes disqualifiées (#45) ; absent s'il n'y en a aucune. */
  disqualified?: ReadonlySet<string>;
  /** Par clé « tour:numéro ». */
  matches: Map<string, ResolvedStageMatch>;
}

/** Arbre incohérent avec les matchs en base (base modifiée à la main, réglages changés). */
export class BracketMismatchError extends Error {}

export const matchKey = (ref: { round: number; number: number }): string =>
  `${ref.round}:${ref.number}`;

/** Réglages lus dans `Stage.settings` (JSON validé à la création du tournoi). */
interface EliminationStageSettings {
  bestOf: number;
  finalBestOf: number;
  double: DoubleEliminationSettings;
}

export function readSettings(settings: Record<string, unknown>): EliminationStageSettings {
  const bestOf = typeof settings.bestOf === "number" ? settings.bestOf : 1;
  const finalBestOf = typeof settings.finalBestOf === "number" ? settings.finalBestOf : bestOf;
  const reset =
    typeof settings.grandFinalReset === "boolean"
      ? settings.grandFinalReset
      : DEFAULT_DOUBLE_ELIMINATION_SETTINGS.grandFinalReset;
  return { bestOf, finalBestOf, double: { grandFinalReset: reset } };
}

/** Équipes → participants du moteur ; ordre stable (identifiant) pour les équipes sans seed. */
export const participantsOf = (teams: readonly StageTeam[]): Participant[] =>
  [...teams]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((team) => ({ id: team.id, name: team.name, seed: team.seed }));

type Bracket =
  | { format: "single_elimination"; bracket: SingleEliminationBracket }
  | { format: "double_elimination"; bracket: DoubleEliminationBracket };

function build(
  format: EliminationFormat,
  participants: readonly Participant[],
  settings: EliminationStageSettings,
): Bracket {
  return format === "single_elimination"
    ? { format, bracket: buildBracket(participants) }
    : { format, bracket: buildDoubleBracket(participants, settings.double) };
}

/** Résultat écarté par le moteur (arbre) ou par la règle des participants (API). */
export type InvalidationCode =
  | "participants_changed"
  | "winner_not_in_match"
  | "slot_empty"
  | "reset_not_needed"
  | "decided_by_walkover";

interface EngineInvalidation {
  result: EliminationResultInput;
  code: InvalidationCode;
  message: string;
}

function resolve(
  tree: Bracket,
  results: readonly EliminationResultInput[],
  disqualified: ReadonlySet<string> = new Set(),
): { resolved: ResolvedStage; invalidated: EngineInvalidation[] } {
  const matches = new Map<string, ResolvedStageMatch>();
  const options = disqualified.size > 0 ? { disqualified } : {};
  if (tree.format === "single_elimination") {
    const state = applyResults(tree.bracket, results, options);
    for (const m of state.matches) {
      matches.set(matchKey(m), {
        round: m.round,
        number: m.number,
        bracket: null,
        bracketRound: m.round,
        state: m.state,
        winnerId: m.winnerId,
        isBye: m.isBye,
        slots: m.slots.map((s) => ({ ...s, fromResult: s.from ? "winner" : null })),
        ...(m.outcome ? { outcome: m.outcome } : {}),
      });
    }
    return {
      resolved: { championId: state.championId, ...dq(disqualified), matches },
      invalidated: state.invalidated,
    };
  }
  const state = applyDoubleResults(tree.bracket, results, options);
  for (const m of state.matches) {
    matches.set(matchKey(m), {
      round: m.round,
      number: m.number,
      bracket: m.bracket,
      bracketRound: m.bracketRound,
      state: m.state,
      winnerId: m.winnerId,
      isBye: m.isBye,
      slots: m.slots.map((s) => ({ ...s })),
      ...(m.outcome ? { outcome: m.outcome } : {}),
    });
  }
  return {
    resolved: { championId: state.championId, ...dq(disqualified), matches },
    invalidated: state.invalidated,
  };
}

const dq = (disqualified: ReadonlySet<string>) =>
  disqualified.size > 0 ? { disqualified: new Set(disqualified) } : {};

/** Le match qui décide du titre (et le reset) se joue au BO de la finale. */
function isFinal(tree: Bracket, match: ResolvedStageMatch): boolean {
  return tree.format === "single_elimination"
    ? match.round === tree.bracket.roundCount
    : match.bracket === "grand_final";
}

/** Statut dérivé : `forfait` pour un match décidé sans jeu (#45), `done` sinon. */
const statusOf = (m: Pick<ResolvedStageMatch, "state" | "outcome">): MatchStatusName | null =>
  m.state === "done" && m.outcome
    ? "forfeit"
    : m.state === "bye" || m.state === "skipped" || m.state === "done"
      ? "done"
      : null;

/**
 * Matchs à créer pour une étape : tout l'arbre, exempts déjà résolus (statut `done`, sans manche,
 * le participant présent placé au tour suivant). @throws BracketError (moteur)
 */
export function generateMatches(
  format: EliminationFormat,
  teams: readonly StageTeam[],
  rawSettings: Record<string, unknown>,
): NewMatch[] {
  const settings = readSettings(rawSettings);
  const tree = build(format, participantsOf(teams), settings);
  const { matches } = resolve(tree, []).resolved;
  return [...matches.values()].map((m) => ({
    round: m.round,
    number: m.number,
    bestOf: isFinal(tree, m) ? settings.finalBestOf : settings.bestOf,
    status: statusOf(m) ?? "scheduled",
    slots: m.slots.map((s) => ({ ...s, score: null })),
  }));
}

/**
 * Reconstruit l'arbre depuis les matchs en base : les seeds effectifs sont relus dans les
 * emplacements du tour 1 (tous les participants y figurent, exempts compris), et le moteur est
 * déterministe. Vérifie que la base contient exactement les matchs de cet arbre.
 */
export function rebuild(
  format: EliminationFormat,
  matches: readonly StoredMatch[],
  rawSettings: Record<string, unknown>,
): Bracket {
  const participants: Participant[] = matches
    .filter((m) => m.round === 1)
    .flatMap((m) => m.slots)
    .flatMap((s) =>
      s.participantId !== null && s.seed !== null
        ? [{ id: s.participantId, name: s.participantId, seed: s.seed }]
        : [],
    );
  const tree = build(format, participants, readSettings(rawSettings));
  const expected = tree.bracket.matches.map(matchKey).sort().join(",");
  const stored = matches.map(matchKey).sort().join(",");
  if (expected !== stored) {
    throw new BracketMismatchError(
      `Étape ${matches[0]?.stageId ?? "?"} : les matchs en base ne correspondent pas à l'arbre.`,
    );
  }
  return tree;
}

/** Résultat en vigueur qui n'est pas appliqué à l'arbre. */
export interface RejectedResult {
  matchId: string;
  eventId: string;
  /** null pour un double forfait (#45). */
  winnerId: string | null;
  code: InvalidationCode;
  message: string;
}

/** État de l'étape calculé depuis l'historique. */
export interface StageResolution {
  /** Équipes disqualifiées de l'étape (#45) ; absent s'il n'y en a aucune. */
  disqualified?: ReadonlySet<string>;
  resolved: ResolvedStage;
  /** Événement appliqué, par identifiant de match. */
  applied: Map<string, ValidResultEvent>;
  /** Résultats en vigueur que l'arbre ne peut plus appliquer (triés par tour puis numéro). */
  rejected: RejectedResult[];
}

const label = (m: { round: number; number: number }) => `M${m.round}.${m.number}`;

const sameParticipants = (
  engine: ResolvedStageMatch,
  participants: readonly [string, string],
): boolean =>
  engine.slots[0]?.participantId === participants[0] &&
  engine.slots[1]?.participantId === participants[1];

/**
 * Résout l'étape à partir des résultats en vigueur (`replayResultEvents`).
 *
 * En plus des règles du moteur, l'API applique la règle des participants : un résultat n'est
 * appliqué que si le match oppose toujours, dans le même ordre, les participants qui l'ont joué
 * (`payload.participants`). Le moteur garderait « p4 a battu le nouveau qualifié », alors que la
 * rencontre jouée opposait p4 à quelqu'un d'autre. On écarte ces résultats puis on relance le
 * moteur, jusqu'à stabilité : chaque passe retire au moins un résultat, et la validité d'un
 * match ne dépend que des tours qui l'alimentent. Les événements sans `participants`
 * (antérieurs à #49) gardent les seules règles du moteur.
 */
export function resolveFromEvents(
  format: EliminationFormat,
  matches: readonly StoredMatch[],
  effective: readonly EffectiveResult[],
  rawSettings: Record<string, unknown>,
  disqualified: ReadonlySet<string> = new Set(),
): StageResolution {
  const tree = rebuild(format, matches, rawSettings);
  const byId = new Map(matches.map((m) => [m.id, m]));
  let candidates = effective.filter((r) => byId.has(r.matchId));
  const rejected: RejectedResult[] = [];
  const reject = (r: EffectiveResult, code: InvalidationCode, message: string) =>
    rejected.push({
      matchId: r.matchId,
      eventId: r.event.id,
      winnerId: r.event.payload.winnerId,
      code,
      message,
    });

  for (;;) {
    const { resolved, invalidated } = resolve(
      tree,
      candidates.map((r) => toEngineResult(byId.get(r.matchId)!, r.event)),
      disqualified,
    );
    const mismatched = candidates.filter((r) => {
      const participants = r.event.payload.participants;
      const engine = resolved.matches.get(matchKey(byId.get(r.matchId)!));
      return (
        participants !== undefined &&
        engine?.state === "done" &&
        !sameParticipants(engine, participants)
      );
    });
    if (mismatched.length > 0) {
      for (const r of mismatched) {
        const m = byId.get(r.matchId)!;
        const [a, b] = r.event.payload.participants!;
        reject(
          r,
          "participants_changed",
          `Résultat ignoré : ${label(m)} n'oppose plus les participants qui l'ont joué ` +
            `(${a} contre ${b}).`,
        );
      }
      candidates = candidates.filter((r) => !mismatched.includes(r));
      continue;
    }

    const engineRejected = new Map(invalidated.map((i) => [matchKey(i.result.match), i]));
    const applied = new Map<string, ValidResultEvent>();
    for (const r of candidates) {
      const invalid = engineRejected.get(matchKey(byId.get(r.matchId)!));
      if (invalid) reject(r, invalid.code, invalid.message);
      else applied.set(r.matchId, r.event);
    }
    const order = (id: string) => {
      const m = byId.get(id)!;
      return m.round * 100_000 + m.number;
    };
    rejected.sort((x, y) => order(x.matchId) - order(y.matchId));
    return {
      ...(disqualified.size > 0 ? { disqualified: new Set(disqualified) } : {}),
      resolved,
      applied,
      rejected,
    };
  }
}

/** Événement en vigueur → résultat du moteur : joué, forfait ou double forfait (#45). */
function toEngineResult(m: StoredMatch, event: ValidResultEvent): EliminationResultInput {
  const match = { round: m.round, number: m.number };
  const { outcome, winnerId } = event.payload;
  if (outcome === "double_forfeit" || winnerId === null) {
    return { match, outcome: "double_forfeit" };
  }
  return outcome === "forfeit" ? { match, winnerId, outcome } : { match, winnerId };
}

/**
 * Convention de score d'un forfait (#45), réglage de phase `forfeitScore` :
 * `min_win` (défaut) : le vainqueur est crédité du nombre minimal de manches gagnantes, l'autre 0
 * (2-0 en BO3) ; `none` : aucune manche (0-0). Dans les deux cas, ces manches sont exclues de
 * l'écart de manches et de la confrontation directe en manches.
 */
export type ForfeitScoreConvention = "min_win" | "none";

export const forfeitScoreOf = (settings: Record<string, unknown>): ForfeitScoreConvention =>
  settings.forfeitScore === "none" ? "none" : "min_win";

/** Manches créditées par emplacement pour un forfait gagné par `winnerSlot`. */
export function forfeitGamesWon(
  bestOf: number,
  winnerSlot: 0 | 1 | null,
  convention: ForfeitScoreConvention,
): [number, number] {
  const won = convention === "min_win" ? gamesToWin(bestOf) : 0;
  return winnerSlot === 0 ? [won, 0] : winnerSlot === 1 ? [0, won] : [0, 0];
}

/** Comparaison de JSON indépendante de l'ordre des clés (PostgreSQL `jsonb` les réordonne). */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}
export const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export interface PlannedUpdate {
  match: StoredMatch;
  status: MatchStatusName;
  slots: StoredSlot[];
  /** Manches à réécrire ; null si elles ne changent pas. */
  games: StoredGame[] | null;
}

/**
 * État dérivé voulu pour chaque match, comparé à la base ; ne renvoie que les matchs à réécrire
 * (le recalcul est donc idempotent). Tout vient de l'historique :
 * - emplacements : participants calculés par le moteur, manches gagnées du résultat appliqué ;
 * - statut : `done` pour un match joué, un exempt ou un reset inutile ; un match `done` dont le
 *   résultat n'est plus appliqué redevient `scheduled` ; les autres statuts sont conservés ;
 * - manches : celles du résultat appliqué, aucune sinon.
 */
export function planStage(
  matches: readonly StoredMatch[],
  { resolved, applied }: StageResolution,
  settings: Record<string, unknown> = {},
): PlannedUpdate[] {
  return matches.flatMap((match) => {
    const engine = resolved.matches.get(matchKey(match));
    if (!engine) return [];
    const result = applied.get(match.id)?.payload ?? null;
    // Victoire d'office sans événement (#45) : score de la convention de la phase
    const walkover =
      !result && engine.state === "done" && engine.outcome
        ? forfeitGamesWon(
            match.bestOf,
            engine.winnerId === null
              ? null
              : engine.slots[0]?.participantId === engine.winnerId
                ? 0
                : 1,
            forfeitScoreOf(settings),
          )
        : null;
    const slots: StoredSlot[] = engine.slots.map((slot, i) => ({
      ...slot,
      score: result ? (result.gamesWon[i] ?? null) : walkover ? (walkover[i] ?? null) : null,
    }));
    const decided = match.status === "done" || match.status === "forfeit";
    const status = statusOf(engine) ?? (decided ? "scheduled" : match.status);
    const games: StoredGame[] = result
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

/** Résultat d'un match remis à zéro par un recalcul. */
export interface InvalidationImpact extends RejectedResult {
  round: number;
  number: number;
  bracket: BracketSide | null;
  bracketRound: number;
}

/**
 * Matchs qui ont un résultat dans l'état enregistré (terminé, avec des manches) et dont le
 * résultat n'est plus appliqué : ce recalcul les remettrait à zéro.
 */
export function invalidations(
  matches: readonly StoredMatch[],
  { resolved, applied, rejected }: StageResolution,
): InvalidationImpact[] {
  const byId = new Map(matches.map((m) => [m.id, m]));
  return rejected.flatMap((r) => {
    const match = byId.get(r.matchId);
    // Résultat enregistré : match joué (avec ses manches) ou forfait saisi (#45)
    const hadResult =
      (match?.status === "done" && match.games.length > 0) || match?.status === "forfeit";
    if (!match || !hadResult || applied.has(r.matchId)) return [];
    const engine = resolved.matches.get(matchKey(match));
    return [
      {
        ...r,
        round: match.round,
        number: match.number,
        bracket: engine?.bracket ?? null,
        bracketRound: engine?.bracketRound ?? match.round,
      },
    ];
  });
}
