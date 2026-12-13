/**
 * Pont pur entre le moteur (`@lislestart/engine`) et les lignes `Match` : génération des matchs
 * d'une étape, reconstruction de l'arbre depuis la base et calcul des matchs à réécrire après un
 * résultat. Aucune I/O : testable sans Nest ni base.
 */
import {
  applyDoubleResults,
  applyResults,
  buildBracket,
  buildDoubleBracket,
  DEFAULT_DOUBLE_ELIMINATION_SETTINGS,
  type DoubleEliminationBracket,
  type DoubleEliminationSettings,
  type MatchResult,
  type SingleEliminationBracket,
} from "@lislestart/engine";
import type { BracketSide, Participant } from "@lislestart/shared";
import type {
  MatchStatusName,
  NewMatch,
  StageFormatName,
  StageTeam,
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
}

export interface ResolvedStage {
  championId: string | null;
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

function resolve(tree: Bracket, results: readonly MatchResult[]): ResolvedStage {
  const matches = new Map<string, ResolvedStageMatch>();
  if (tree.format === "single_elimination") {
    const state = applyResults(tree.bracket, results);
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
      });
    }
    return { championId: state.championId, matches };
  }
  const state = applyDoubleResults(tree.bracket, results);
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
    });
  }
  return { championId: state.championId, matches };
}

/** Le match qui décide du titre (et le reset) se joue au BO de la finale. */
function isFinal(tree: Bracket, match: ResolvedStageMatch): boolean {
  return tree.format === "single_elimination"
    ? match.round === tree.bracket.roundCount
    : match.bracket === "grand_final";
}

const statusOf = (state: EngineState): MatchStatusName | null =>
  state === "bye" || state === "skipped" || state === "done" ? "done" : null;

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
  const { matches } = resolve(tree, []);
  return [...matches.values()].map((m) => ({
    round: m.round,
    number: m.number,
    bestOf: isFinal(tree, m) ? settings.finalBestOf : settings.bestOf,
    status: statusOf(m.state) ?? "scheduled",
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

/** Résultats du moteur à partir du dernier `ResultEvent` de chaque match. */
export function resultsOf(
  matches: readonly StoredMatch[],
  results: readonly { matchId: string; winnerId: string }[],
): MatchResult[] {
  const byId = new Map(matches.map((m) => [m.id, m]));
  return results.flatMap(({ matchId, winnerId }) => {
    const match = byId.get(matchId);
    return match ? [{ match: { round: match.round, number: match.number }, winnerId }] : [];
  });
}

/** État de l'étape tel que le calcule le moteur. */
export function resolveStage(
  format: EliminationFormat,
  matches: readonly StoredMatch[],
  results: readonly { matchId: string; winnerId: string }[],
  rawSettings: Record<string, unknown>,
): ResolvedStage {
  return resolve(rebuild(format, matches, rawSettings), resultsOf(matches, results));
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
const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export interface PlannedUpdate {
  match: StoredMatch;
  status: MatchStatusName;
  slots: StoredSlot[];
}

/**
 * Matchs dont le statut ou les emplacements changent pour refléter l'état du moteur.
 * Le score d'un emplacement est conservé tant que le même participant l'occupe ;
 * `scores` remplace ceux d'un match précis (celui qu'on vient de saisir).
 */
export function planUpdates(
  matches: readonly StoredMatch[],
  resolved: ResolvedStage,
  scores: { matchId: string; gamesWon: [number, number] } | null,
): PlannedUpdate[] {
  return matches.flatMap((match) => {
    const engine = resolved.matches.get(matchKey(match));
    if (!engine) return [];
    const slots: StoredSlot[] = engine.slots.map((slot, i) => {
      const current = match.slots[i];
      const score =
        scores?.matchId === match.id
          ? (scores.gamesWon[i] ?? null)
          : current && current.participantId === slot.participantId
            ? current.score
            : null;
      return { ...slot, score };
    });
    const status = statusOf(engine.state) ?? match.status;
    if (status === match.status && sameJson(slots, match.slots)) return [];
    return [{ match, status, slots }];
  });
}
