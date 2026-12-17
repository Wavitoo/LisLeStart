/**
 * Barème des pronostics match par match : points du bon vainqueur, bonus du score exact, points
 * croissants selon le tour. Fonctions pures : pas de base, pas d'horloge, les entrées ne sont
 * jamais modifiées. Voir docs/predictions.md, section « Barème ».
 */
import type { StageFormat } from "@lislestart/shared";
import { gamesToWin } from "./match-result.js";

/** Progression des points d'un tour à l'autre (tour 1 = premier tour de l'arbre). */
export type PredictionProgression =
  | { type: "none" }
  /** winnerPoints + step × (tour − 1). */
  | { type: "linear"; step: number }
  /** winnerPoints × factor^(tour − 1). */
  | { type: "multiplier"; factor: number };

/** Barème d'une étape, stocké sous la clé `predictionScoring` de `Stage.settings`. */
export interface PredictionScoringSettings {
  /** Points d'un bon vainqueur au tour 1 (entier ≥ 0). */
  winnerPoints: number;
  /** Bonus du score exact, identique à tous les tours (entier ≥ 0) ; jamais accordé en BO1. */
  exactScoreBonus: number;
  progression: PredictionProgression;
}

/** Barème par défaut : 10 points, bonus de 5, +5 par tour (8 participants : 10, 15, 20). */
export const DEFAULT_PREDICTION_SCORING: Readonly<PredictionScoringSettings> = Object.freeze({
  winnerPoints: 10,
  exactScoreBonus: 5,
  progression: Object.freeze({ type: "linear", step: 5 }) as PredictionProgression,
});

/**
 * Plus grand tour effectif possible : 1024 places (capacité maximale d'un tournoi) donnent
 * 10 tours, plus la grande finale d'une élimination double. Un barème dont un match de ce tour
 * dépasse `Number.MAX_SAFE_INTEGER` est refusé.
 */
export const MAX_PREDICTION_ROUND_INDEX = 11;

export type PredictionScoringErrorCode =
  | "invalid_type"
  | "unknown_field"
  | "missing_field"
  | "not_a_number"
  | "not_an_integer"
  | "negative"
  | "unknown_progression"
  | "invalid_factor"
  | "overflow"
  | "invalid_context";

/** Barème ou contexte de match invalide ; `field` nomme le champ en cause. */
export class PredictionScoringError extends Error {
  readonly code: PredictionScoringErrorCode;
  readonly field: string;

  constructor(code: PredictionScoringErrorCode, field: string, message: string) {
    super(message);
    this.name = "PredictionScoringError";
    this.code = code;
    this.field = field;
  }
}

const ROOT = "predictionScoring";
const SETTINGS_FIELDS = ["winnerPoints", "exactScoreBonus", "progression"] as const;
const PROGRESSION_FIELDS: Record<PredictionProgression["type"], readonly string[]> = {
  none: ["type"],
  linear: ["type", "step"],
  multiplier: ["type", "factor"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function rejectUnknownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new PredictionScoringError(
        "unknown_field",
        `${path}.${key}`,
        `${path}.${key} : champ inconnu (champs permis : ${allowed.join(", ")}).`,
      );
    }
  }
}

/** Entier sûr ≥ `min`. */
function readInteger(value: unknown, field: string, min = 0): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new PredictionScoringError(
      "not_a_number",
      field,
      `${field} : nombre attendu, reçu ${JSON.stringify(value) ?? String(value)}.`,
    );
  }
  if (!Number.isInteger(value)) {
    throw new PredictionScoringError("not_an_integer", field, `${field} : nombre entier attendu.`);
  }
  if (value < min) {
    throw min === 0
      ? new PredictionScoringError("negative", field, `${field} : doit être positif ou nul.`)
      : new PredictionScoringError(
          "invalid_factor",
          field,
          `${field} : doit valoir au moins ${min} (un facteur inférieur ferait baisser les points).`,
        );
  }
  if (!Number.isSafeInteger(value)) {
    throw new PredictionScoringError(
      "overflow",
      field,
      `${field} : valeur trop grande (au plus ${Number.MAX_SAFE_INTEGER}).`,
    );
  }
  return value === 0 ? 0 : value; // -0 → 0
}

function parseProgression(raw: unknown): PredictionProgression {
  const path = `${ROOT}.progression`;
  if (raw === undefined) return { ...DEFAULT_PREDICTION_SCORING.progression };
  if (!isRecord(raw)) {
    throw new PredictionScoringError(
      "invalid_type",
      path,
      `${path} : objet attendu, par exemple { "type": "linear", "step": 5 }.`,
    );
  }
  const type = raw.type;
  if (type !== "none" && type !== "linear" && type !== "multiplier") {
    throw new PredictionScoringError(
      "unknown_progression",
      `${path}.type`,
      `${path}.type : « ${String(type)} » inconnu (types permis : none, linear, multiplier).`,
    );
  }
  rejectUnknownFields(raw, PROGRESSION_FIELDS[type], path);
  if (type === "none") return { type };
  const key = type === "linear" ? "step" : "factor";
  if (raw[key] === undefined) {
    throw new PredictionScoringError(
      "missing_field",
      `${path}.${key}`,
      `${path}.${key} : obligatoire pour une progression « ${type} ».`,
    );
  }
  return type === "linear"
    ? { type, step: readInteger(raw.step, `${path}.step`) }
    : { type, factor: readInteger(raw.factor, `${path}.factor`, 1) };
}

/**
 * Valide et complète le barème lu dans `Stage.settings.predictionScoring` (JSON inconnu).
 * Absent (`undefined` ou `null`) : barème par défaut. Champ absent : sa valeur par défaut.
 * Champ inconnu : refusé, comme pour tous les réglages d'étape (une faute de frappe ne doit pas
 * appliquer en silence la valeur par défaut). `step` et `factor` sont obligatoires avec leur type.
 *
 * @throws PredictionScoringError
 */
export function parsePredictionScoring(raw: unknown): PredictionScoringSettings {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_PREDICTION_SCORING, progression: parseProgression(undefined) };
  }
  if (!isRecord(raw)) {
    throw new PredictionScoringError(
      "invalid_type",
      ROOT,
      `${ROOT} : objet attendu, par exemple { "winnerPoints": 10, "exactScoreBonus": 5 }.`,
    );
  }
  rejectUnknownFields(raw, SETTINGS_FIELDS, ROOT);
  const settings: PredictionScoringSettings = {
    winnerPoints:
      raw.winnerPoints === undefined
        ? DEFAULT_PREDICTION_SCORING.winnerPoints
        : readInteger(raw.winnerPoints, `${ROOT}.winnerPoints`),
    exactScoreBonus:
      raw.exactScoreBonus === undefined
        ? DEFAULT_PREDICTION_SCORING.exactScoreBonus
        : readInteger(raw.exactScoreBonus, `${ROOT}.exactScoreBonus`),
    progression: parseProgression(raw.progression),
  };
  const top = roundPointsOrNull(settings, MAX_PREDICTION_ROUND_INDEX);
  if (top === null || !Number.isSafeInteger(top + settings.exactScoreBonus)) {
    throw new PredictionScoringError(
      "overflow",
      `${ROOT}.progression`,
      `${ROOT} : au tour ${MAX_PREDICTION_ROUND_INDEX} (arbre de 1024 places), un pronostic ` +
        `dépasserait ${Number.MAX_SAFE_INTEGER} points ; réduis winnerPoints, le pas ou le facteur.`,
    );
  }
  return settings;
}

function assertRoundIndex(roundIndex: number, field = "roundIndex"): void {
  if (!Number.isSafeInteger(roundIndex) || roundIndex < 1) {
    throw new PredictionScoringError(
      "invalid_context",
      field,
      `${field} : entier ≥ 1 attendu (1 = premier tour), reçu ${String(roundIndex)}.`,
    );
  }
}

/** Points du tour, ou null s'ils dépassent `Number.MAX_SAFE_INTEGER`. */
function roundPointsOrNull(settings: PredictionScoringSettings, roundIndex: number): number | null {
  const { winnerPoints, progression } = settings;
  let points: number;
  switch (progression.type) {
    case "none":
      points = winnerPoints;
      break;
    case "linear":
      points = winnerPoints + progression.step * (roundIndex - 1);
      break;
    case "multiplier":
      // Multiplications successives : exactes tant que le résultat reste un entier sûr.
      points = winnerPoints;
      for (let r = 1; r < roundIndex && points !== 0 && progression.factor !== 1; r++) {
        points *= progression.factor;
        if (!Number.isSafeInteger(points)) return null;
      }
      break;
  }
  return Number.isSafeInteger(points) ? points : null;
}

/**
 * Points d'un bon vainqueur au tour effectif `roundIndex` (≥ 1) :
 * none → winnerPoints ; linear → winnerPoints + step × (tour − 1) ;
 * multiplier → winnerPoints × factor^(tour − 1).
 *
 * @throws PredictionScoringError tour invalide ou dépassement d'entier
 */
export function predictionRoundPoints(
  settings: PredictionScoringSettings,
  roundIndex: number,
): number {
  assertRoundIndex(roundIndex);
  const points = roundPointsOrNull(settings, roundIndex);
  if (points === null) {
    throw new PredictionScoringError(
      "overflow",
      "roundIndex",
      `Tour ${roundIndex} : les points dépasseraient ${Number.MAX_SAFE_INTEGER}.`,
    );
  }
  return points;
}

/** Ce que l'API connaît d'un match en base : format de l'étape, `Match.round`, taille de l'arbre. */
export interface PredictionRoundInput {
  format: StageFormat;
  /** `Match.round` (unique sur l'étape, voir « Numérotation des tours » en élimination double). */
  round: number;
  /** Nombre de tours du bracket des gagnants (k pour 2^k places) ; obligatoire en élimination. */
  winnersRoundCount?: number;
}

/**
 * Tour effectif d'un match pour le barème (1 = premier tour) :
 * - élimination simple : `round` ;
 * - élimination double (k tours de gagnants) : gagnants r → r ; perdants j (round k + j) →
 *   ⌈j/2⌉ + 1, le tour des gagnants qui compte autant de participants encore en lice ;
 *   grande finale et reset → k + 1 ;
 * - poules, ronde suisse, FFA : 1 (pas d'arbre, pas de progression).
 *
 * Les points ne baissent jamais en avançant : ni pour le vainqueur qui monte, ni pour le perdant
 * du tour r des gagnants, qui descend au tour 2r − 2 des perdants (tour effectif r).
 *
 * @throws PredictionScoringError
 */
export function predictionRoundIndex(input: PredictionRoundInput): number {
  const { format, round, winnersRoundCount } = input;
  assertRoundIndex(round, "round");
  if (format !== "single_elimination" && format !== "double_elimination") return 1;
  if (
    winnersRoundCount === undefined ||
    !Number.isSafeInteger(winnersRoundCount) ||
    winnersRoundCount < 1
  ) {
    throw new PredictionScoringError(
      "invalid_context",
      "winnersRoundCount",
      `winnersRoundCount : entier ≥ 1 attendu pour une élimination, reçu ${String(winnersRoundCount)}.`,
    );
  }
  const k = winnersRoundCount;
  const lastRound = format === "single_elimination" ? k : 3 * k;
  if (round > lastRound) {
    throw new PredictionScoringError(
      "invalid_context",
      "round",
      `round : le tour ${round} n'existe pas dans cet arbre (dernier tour : ${lastRound}).`,
    );
  }
  if (round <= k) return round;
  if (round >= 3 * k - 1) return k + 1;
  return Math.ceil((round - k) / 2) + 1;
}

export type ParsedPredictedScore =
  { ok: true; gamesWon: [number, number] } | { ok: false; error: string };

/**
 * Valide un score pronostiqué « A-B » dans l'ordre des emplacements du match (A : emplacement 0).
 * Exactement un côté a la majorité (⌈bestOf/2⌉ manches), l'autre moins. BO1 : « 1-0 » ou « 0-1 ».
 * Ne lève pas d'erreur : un score incohérent prive seulement du bonus.
 */
export function parsePredictedScore(score: string, bestOf: number): ParsedPredictedScore {
  const match = /^(\d+)-(\d+)$/.exec(score);
  if (!match) {
    return {
      ok: false,
      error: `Score « ${score} » mal formé : deux nombres séparés par un tiret attendus (ex. 2-1).`,
    };
  }
  const a = Number(match[1]);
  const b = Number(match[2]);
  const target = gamesToWin(bestOf);
  const valid = (a === target && b < target) || (b === target && a < target);
  if (!valid) {
    return {
      ok: false,
      error: `Score « ${score} » impossible en BO${bestOf} : un camp doit gagner ${target} manche${
        target > 1 ? "s" : ""
      } et l'autre moins.`,
    };
  }
  return { ok: true, gamesWon: [a, b] };
}

/** Un pronostic tel que stocké (`Prediction.winner`, `Prediction.score`). */
export interface PredictionPick {
  /** Identifiant du participant (joueur ou équipe) pronostiqué vainqueur. */
  winnerId: string;
  /** Score exact facultatif « A-B », dans l'ordre des emplacements. */
  score: string | null;
}

/** Issue du match : résultat effectif, en attente, annulé ou gagné par forfait. */
export type PredictionMatchResult =
  | {
      status: "resolved";
      winnerId: string;
      /** Manches gagnées par emplacement, comme `ResultPayload.gamesWon`. */
      gamesWon: readonly [number, number];
    }
  | { status: "pending" }
  | { status: "cancelled" }
  | { status: "forfeit" }
  /**
   * Match interne décidé sans jeu (#45) : forfait d'une équipe ou victoire d'office contre un
   * disqualifié. Le bon vainqueur rapporte les points du tour, jamais de bonus de score exact.
   * (`forfeit` ci-dessus reste le forfait d'un tournoi importé : aucun point.)
   */
  | { status: "walkover"; winnerId: string };

export interface PredictionScoringContext {
  /** BO du match (entier impair ≥ 1). */
  bestOf: number;
  /** Tour effectif (`predictionRoundIndex`). */
  roundIndex: number;
  /** Occupants des emplacements 0 et 1 au moment du résultat. */
  participants: readonly [string, string];
  result: PredictionMatchResult;
}

export interface PredictionScoreBreakdown {
  roundIndex: number;
  /** Points d'un bon vainqueur à ce tour (affichage : « ce match vaut 20 points »). */
  roundPoints: number;
  /** Points obtenus pour le vainqueur : roundPoints ou 0. */
  winnerPoints: number;
  /** Bonus obtenu pour le score exact : exactScoreBonus ou 0. */
  exactScoreBonus: number;
}

/**
 * `scored` : points calculés (0 compris). `pending` : match non résolu. `cancelled` : match
 * annulé ou forfait. Dans ces deux derniers cas, `points` vaut null (jamais 0).
 */
export type PredictionScore =
  | { status: "scored"; points: number; breakdown: PredictionScoreBreakdown }
  | { status: "pending" | "cancelled"; points: null; breakdown: null };

function assertContext(context: PredictionScoringContext): void {
  const { bestOf, participants, result } = context;
  if (!Number.isSafeInteger(bestOf) || bestOf < 1 || bestOf % 2 === 0) {
    throw new PredictionScoringError(
      "invalid_context",
      "bestOf",
      `bestOf : entier impair ≥ 1 attendu, reçu ${String(bestOf)}.`,
    );
  }
  assertRoundIndex(context.roundIndex);
  if (participants.length !== 2 || participants[0] === participants[1]) {
    throw new PredictionScoringError(
      "invalid_context",
      "participants",
      "participants : deux participants distincts attendus.",
    );
  }
  if (result.status === "walkover") {
    if (!participants.includes(result.winnerId)) {
      throw new PredictionScoringError(
        "invalid_context",
        "result.winnerId",
        `result.winnerId : « ${result.winnerId} » ne joue pas ce match.`,
      );
    }
    return;
  }
  if (result.status !== "resolved") return;
  if (!participants.includes(result.winnerId)) {
    throw new PredictionScoringError(
      "invalid_context",
      "result.winnerId",
      `result.winnerId : « ${result.winnerId} » ne joue pas ce match.`,
    );
  }
  if (
    result.gamesWon.length !== 2 ||
    !result.gamesWon.every((n) => Number.isSafeInteger(n) && n >= 0)
  ) {
    throw new PredictionScoringError(
      "invalid_context",
      "result.gamesWon",
      "result.gamesWon : deux entiers positifs ou nuls attendus.",
    );
  }
}

/**
 * Points d'un pronostic : 0 si le vainqueur est faux (score exact ignoré) ; sinon les points du
 * tour, plus le bonus si le score pronostiqué est valide pour le BO, donne bien la victoire au
 * vainqueur pronostiqué et égale le score réel. Pas de bonus en BO1 : le score s'y déduit du
 * vainqueur. Un score incohérent ne fait pas perdre les points du vainqueur.
 *
 * @throws PredictionScoringError contexte invalide (erreur de l'appelant)
 */
export function scorePrediction(
  prediction: PredictionPick,
  context: PredictionScoringContext,
  settings: PredictionScoringSettings,
): PredictionScore {
  assertContext(context);
  const { result, roundIndex, bestOf, participants } = context;
  if (result.status === "pending") return { status: "pending", points: null, breakdown: null };
  if (result.status === "walkover") {
    const roundPoints = predictionRoundPoints(settings, roundIndex);
    const winnerPoints = prediction.winnerId === result.winnerId ? roundPoints : 0;
    return {
      status: "scored",
      points: winnerPoints,
      breakdown: { roundIndex, roundPoints, winnerPoints, exactScoreBonus: 0 },
    };
  }
  if (result.status !== "resolved") return { status: "cancelled", points: null, breakdown: null };

  const roundPoints = predictionRoundPoints(settings, roundIndex);
  const breakdown: PredictionScoreBreakdown = {
    roundIndex,
    roundPoints,
    winnerPoints: 0,
    exactScoreBonus: 0,
  };
  if (prediction.winnerId !== result.winnerId) {
    return { status: "scored", points: 0, breakdown };
  }
  breakdown.winnerPoints = roundPoints;

  if (bestOf > 1 && prediction.score !== null) {
    const parsed = parsePredictedScore(prediction.score, bestOf);
    const winnerSlot = participants.indexOf(prediction.winnerId);
    if (
      parsed.ok &&
      parsed.gamesWon[winnerSlot] === gamesToWin(bestOf) &&
      parsed.gamesWon[0] === result.gamesWon[0] &&
      parsed.gamesWon[1] === result.gamesWon[1]
    ) {
      breakdown.exactScoreBonus = settings.exactScoreBonus;
    }
  }
  return {
    status: "scored",
    points: breakdown.winnerPoints + breakdown.exactScoreBonus,
    breakdown,
  };
}

/** Points maximum d'un pronostic à ce tour : points du tour, plus le bonus hors BO1. */
export function maxPredictionPoints(
  settings: PredictionScoringSettings,
  roundIndex: number,
  bestOf: number,
): number {
  const points = predictionRoundPoints(settings, roundIndex);
  return bestOf > 1 ? points + settings.exactScoreBonus : points;
}

/**
 * Total maximum d'une étape : somme de `maxPredictionPoints` sur ses matchs (un pronostic juste
 * partout, score exact compris).
 *
 * @throws PredictionScoringError dépassement d'entier
 */
export function maxStagePredictionPoints(
  settings: PredictionScoringSettings,
  matches: readonly { roundIndex: number; bestOf: number }[],
): number {
  let total = 0;
  for (const m of matches) {
    total += maxPredictionPoints(settings, m.roundIndex, m.bestOf);
    if (!Number.isSafeInteger(total)) {
      throw new PredictionScoringError(
        "overflow",
        "matches",
        `Total maximum de l'étape supérieur à ${Number.MAX_SAFE_INTEGER} points.`,
      );
    }
  }
  return total;
}
