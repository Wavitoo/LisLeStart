/**
 * Pronostic d'arbre complet (#53) : l'utilisateur choisit, avant le début d'une phase à
 * élimination, le vainqueur de chaque match. Fonctions pures : pas de base, pas d'horloge, pas
 * de hasard ; les entrées ne sont jamais modifiées. Voir docs/predictions.md, « Pronostic d'arbre
 * complet ».
 *
 * - Simulation : les choix sont rejoués comme des résultats hypothétiques. Arbre généré par le
 *   moteur : `applyResults` / `applyDoubleResults` (exempts, chutes vers les perdants, grande
 *   finale et reset). Arbre importé (structure de la source) : propagation par les liens
 *   `from` / `fromResult` des emplacements, mêmes règles.
 * - Validation : une erreur par choix fautif, d'après la simulation des choix précédents.
 * - Notation : un choix est juste si l'équipe choisie est le vainqueur RÉEL de ce match ; points
 *   du tour selon le barème de #55, sans bonus de score.
 */
import type { StageFormat } from "@lislestart/shared";
import {
  applyDoubleResults,
  type DoubleEliminationBracket,
  type DoubleEliminationInvalidatedResult,
} from "./double-elimination.js";
import {
  predictionRoundIndex,
  predictionRoundPoints,
  type PredictionScoringSettings,
} from "./prediction-scoring.js";
import {
  applyResults,
  type InvalidatedResult,
  type MatchRef,
  type MatchResult,
  type SingleEliminationBracket,
} from "./single-elimination.js";

/** Formats qui ont un arbre, donc un pronostic d'arbre complet. */
export type BracketPredictionFormat = "single_elimination" | "double_elimination";

/** Poules, ronde suisse et FFA n'ont pas d'arbre : pas de pronostic d'arbre complet. */
export function isBracketPredictable(format: StageFormat): format is BracketPredictionFormat {
  return format === "single_elimination" || format === "double_elimination";
}

/** Emplacement d'un match d'arbre importé : participant connu, exempt ou lien vers un match. */
export interface LinkedSlot {
  participantId: string | null;
  isBye: boolean;
  /** Match qui alimente cet emplacement ; null au premier tour. */
  from: MatchRef | null;
  /** Vainqueur ou perdant de `from` ; null pour le reset (reprend les deux finalistes). */
  fromResult: "winner" | "loser" | null;
}

export interface LinkedMatch extends MatchRef {
  slots: readonly [LinkedSlot, LinkedSlot];
}

/** Structure d'une phase à pronostiquer. */
export type PredictableBracket =
  | { kind: "single_elimination"; bracket: SingleEliminationBracket }
  | { kind: "double_elimination"; bracket: DoubleEliminationBracket }
  | {
      /** Arbre importé : jamais régénéré par le moteur, simulé par ses liens. */
      kind: "linked";
      format: BracketPredictionFormat;
      /** k (tours du bracket des gagnants), pour le tour effectif du barème. */
      winnersRoundCount: number;
      matches: readonly LinkedMatch[];
    };

/** Un choix : le vainqueur pronostiqué d'un match. */
export interface BracketPick {
  match: MatchRef;
  winnerId: string;
}

export type BracketPickErrorCode =
  | "unknown_match"
  | "bye_match"
  | "duplicate_pick"
  | "team_not_in_match"
  | "participants_unknown"
  | "reset_not_reached";

/** Choix refusé ; `index` est sa position dans la liste reçue. */
export interface BracketPickError {
  index: number;
  match: MatchRef;
  winnerId: string;
  code: BracketPickErrorCode;
  message: string;
}

/**
 * État d'un match dans l'arbre simulé :
 * - `bye` : exempt, ne se pronostique pas ;
 * - `skipped` : reset qui n'a pas lieu (le vainqueur choisi de la grande finale vient des gagnants) ;
 * - `pending` : un participant dépend d'un choix manquant (ou reset sans grande finale choisie) ;
 * - `open` : deux participants hypothétiques, pas encore de choix ;
 * - `picked` : choix valide.
 */
export type SimulatedMatchState = "bye" | "skipped" | "pending" | "open" | "picked";

export interface SimulatedMatch extends MatchRef {
  /** Participants hypothétiques, dans l'ordre des emplacements. */
  participants: [string | null, string | null];
  state: SimulatedMatchState;
  pickedWinnerId: string | null;
  isBye: boolean;
  /** Reset de grande finale. */
  isReset: boolean;
  /** Tour effectif du barème (`predictionRoundIndex`). */
  roundIndex: number;
}

export interface BracketSimulation {
  /** Tous les matchs de la structure, triés par tour puis numéro. */
  matches: SimulatedMatch[];
  /** Choix refusés, dans l'ordre de la liste reçue ; ils ne participent pas à la simulation. */
  errors: BracketPickError[];
  /** Matchs qui attendent un choix pour un arbre complet. */
  expected: MatchRef[];
  /** Matchs attendus sans choix valide. */
  missing: MatchRef[];
  complete: boolean;
  /** Champion pronostiqué, si l'arbre le désigne. */
  championId: string | null;
}

export type BracketPredictionErrorCode = "invalid_structure";

/** Structure d'arbre inexploitable (lien circulaire, tour hors de l'arbre) : erreur de l'appelant. */
export class BracketPredictionError extends Error {
  constructor(
    readonly code: BracketPredictionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BracketPredictionError";
  }
}

const key = (ref: MatchRef): string => `${ref.round}:${ref.number}`;
const label = (ref: MatchRef): string => `le match ${ref.number} du tour ${ref.round}`;
const byRef = (a: MatchRef, b: MatchRef) => a.round - b.round || a.number - b.number;

const MESSAGES = {
  unknown_match: (m: MatchRef) => `Choix refusé : ${label(m)} n'existe pas dans cette phase.`,
  bye_match: (m: MatchRef) =>
    `Choix refusé : ${label(m)} est un exempt, le participant présent avance sans jouer.`,
  duplicate_pick: (m: MatchRef) =>
    `Choix refusé : ${label(m)} a déjà un choix ; un seul vainqueur par match.`,
  team_not_in_match: (m: MatchRef, winnerId: string, players: readonly (string | null)[]) =>
    players.every((p) => p !== null)
      ? `Choix refusé : « ${winnerId} » ne joue pas ${label(m)} d'après tes choix précédents ` +
        `(${players[0]} contre ${players[1]}).`
      : `Choix refusé : « ${winnerId} » ne participe pas à ${label(m)}.`,
  participants_unknown: (m: MatchRef) =>
    `Choix refusé : ${label(m)} attend encore un participant ; choisis d'abord les vainqueurs ` +
    "des matchs qui l'alimentent.",
  reset_needs_final: (m: MatchRef) =>
    `Choix refusé : ${label(m)} est le reset de la grande finale ; choisis d'abord le vainqueur ` +
    "de la grande finale.",
  reset_not_needed: (m: MatchRef) =>
    `Choix refusé : ${label(m)} (reset) n'a pas lieu, car le vainqueur que tu as choisi pour la ` +
    "grande finale vient du bracket des gagnants.",
} as const;

interface StructureInfo {
  format: BracketPredictionFormat;
  winnersRoundCount: number;
}

function structureInfo(tree: PredictableBracket): StructureInfo {
  switch (tree.kind) {
    case "single_elimination":
      return { format: tree.kind, winnersRoundCount: tree.bracket.roundCount };
    case "double_elimination":
      return { format: tree.kind, winnersRoundCount: tree.bracket.winnersRoundCount };
    case "linked":
      return { format: tree.format, winnersRoundCount: tree.winnersRoundCount };
  }
}

function roundIndexOf(info: StructureInfo, round: number): number {
  try {
    return predictionRoundIndex({ ...info, round });
  } catch (error) {
    throw new BracketPredictionError(
      "invalid_structure",
      `Structure de l'arbre invalide : ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Pré-contrôle commun : match inconnu, exempt, doublon, équipe étrangère à la phase. */
function precheck(
  picks: readonly BracketPick[],
  exists: (k: string) => { isBye: boolean } | undefined,
  participants: ReadonlySet<string>,
): { accepted: Map<string, { index: number; pick: BracketPick }>; errors: BracketPickError[] } {
  const accepted = new Map<string, { index: number; pick: BracketPick }>();
  const errors: BracketPickError[] = [];
  picks.forEach((pick, index) => {
    const k = key(pick.match);
    const fail = (code: BracketPickErrorCode, message: string) =>
      errors.push({ index, match: { ...pick.match }, winnerId: pick.winnerId, code, message });
    const match = exists(k);
    if (!match) return fail("unknown_match", MESSAGES.unknown_match(pick.match));
    if (match.isBye) return fail("bye_match", MESSAGES.bye_match(pick.match));
    if (accepted.has(k)) return fail("duplicate_pick", MESSAGES.duplicate_pick(pick.match));
    if (!participants.has(pick.winnerId)) {
      return fail("team_not_in_match", MESSAGES.team_not_in_match(pick.match, pick.winnerId, []));
    }
    accepted.set(k, { index, pick });
  });
  return { accepted, errors };
}

/** Le reset est attendu seulement si le vainqueur choisi de la grande finale vient des perdants. */
function finishSimulation(
  matches: SimulatedMatch[],
  errors: BracketPickError[],
  resetNeeded: boolean,
  championId: string | null,
): BracketSimulation {
  matches.sort(byRef);
  errors.sort((a, b) => a.index - b.index);
  const expected = matches
    .filter((m) => !m.isBye && m.state !== "skipped" && (!m.isReset || resetNeeded))
    .map((m) => ({ round: m.round, number: m.number }));
  const pickedKeys = new Set(matches.filter((m) => m.state === "picked").map(key));
  const missing = expected.filter((m) => !pickedKeys.has(key(m)));
  return { matches, errors, expected, missing, complete: missing.length === 0, championId };
}

type Invalidation = InvalidatedResult | DoubleEliminationInvalidatedResult;

function simulateGenerated(
  tree: Extract<PredictableBracket, { kind: "single_elimination" | "double_elimination" }>,
  picks: readonly BracketPick[],
): BracketSimulation {
  const info = structureInfo(tree);
  const structure = new Map<string, { isBye: boolean }>(
    tree.bracket.matches.map((m) => [key(m), m]),
  );
  const participants = new Set(tree.bracket.seeds.map((s) => s.participantId));
  const { accepted, errors } = precheck(picks, (k) => structure.get(k), participants);
  const results: MatchResult[] = [...accepted.values()].map(({ pick }) => ({
    match: { round: pick.match.round, number: pick.match.number },
    winnerId: pick.winnerId,
  }));

  const resetKey =
    tree.kind === "double_elimination" && tree.bracket.reset ? key(tree.bracket.reset) : null;
  const state =
    tree.kind === "single_elimination"
      ? applyResults(tree.bracket, results)
      : applyDoubleResults(tree.bracket, results);

  const rejected = new Set<string>();
  for (const inv of state.invalidated as Invalidation[]) {
    const k = key(inv.result.match);
    const { index, pick } = accepted.get(k)!;
    rejected.add(k);
    const resolved = state.matches.find((m) => key(m) === k)!;
    const players = resolved.slots.map((s) => s.participantId);
    let code: BracketPickErrorCode;
    let message: string;
    if (inv.code === "reset_not_needed") {
      code = "reset_not_reached";
      message = MESSAGES.reset_not_needed(pick.match);
    } else if (inv.code === "slot_empty" && k === resetKey) {
      code = "reset_not_reached";
      message = MESSAGES.reset_needs_final(pick.match);
    } else if (inv.code === "slot_empty") {
      code = "participants_unknown";
      message = MESSAGES.participants_unknown(pick.match);
    } else {
      code = "team_not_in_match";
      message = MESSAGES.team_not_in_match(pick.match, pick.winnerId, players);
    }
    errors.push({ index, match: { ...pick.match }, winnerId: pick.winnerId, code, message });
  }

  let resetNeeded = false;
  if (tree.kind === "double_elimination") {
    const final = state.matches.find((m) => key(m) === key(tree.bracket.grandFinal))!;
    resetNeeded = final.state === "done" && final.winnerId === final.slots[1].participantId;
  }

  const matches: SimulatedMatch[] = state.matches.map((m) => {
    const isReset = key(m) === resetKey;
    const picked = m.state === "done" && !rejected.has(key(m));
    let simulated: SimulatedMatchState;
    if (m.state === "bye") simulated = "bye";
    else if (m.state === "skipped") simulated = "skipped";
    else if (picked) simulated = "picked";
    else if (m.state === "ready") simulated = "open";
    else simulated = "pending";
    return {
      round: m.round,
      number: m.number,
      participants: [m.slots[0].participantId, m.slots[1].participantId],
      state: simulated,
      pickedWinnerId: picked ? m.winnerId : null,
      isBye: m.isBye,
      isReset,
      roundIndex: roundIndexOf(info, m.round),
    };
  });
  return finishSimulation(matches, errors, resetNeeded, state.championId);
}

/** Emplacement du champion des perdants en grande finale (arbre importé). */
function losersSideSlot(final: LinkedMatch, k: number): 0 | 1 {
  const winnersSide = final.slots.findIndex(
    (s) => s.from !== null && s.fromResult === "winner" && s.from.round <= k,
  );
  return winnersSide === 0 ? 1 : winnersSide === 1 ? 0 : 1;
}

const isResetMatch = (m: LinkedMatch): boolean =>
  m.slots[0].from !== null &&
  m.slots[1].from !== null &&
  m.slots[0].fromResult === null &&
  m.slots[1].fromResult === null &&
  key(m.slots[0].from) === key(m.slots[1].from);

interface LinkedOutcome {
  participants: [string | null, string | null];
  state: SimulatedMatchState;
  winnerId: string | null;
  loserId: string | null;
}

function simulateLinked(
  tree: Extract<PredictableBracket, { kind: "linked" }>,
  picks: readonly BracketPick[],
): BracketSimulation {
  const info = structureInfo(tree);
  const structure = new Map(tree.matches.map((m) => [key(m), m]));
  const isBye = (m: LinkedMatch) => m.slots.some((s) => s.isBye);
  const participants = new Set(
    tree.matches.flatMap((m) => m.slots.flatMap((s) => (s.participantId ? [s.participantId] : []))),
  );
  const { accepted, errors } = precheck(
    picks,
    (k) => {
      const m = structure.get(k);
      return m ? { isBye: isBye(m) } : undefined;
    },
    participants,
  );

  const outcomes = new Map<string, LinkedOutcome>();
  const visiting = new Set<string>();
  let resetNeeded = false;

  const fail = (index: number, pick: BracketPick, code: BracketPickErrorCode, message: string) =>
    errors.push({ index, match: { ...pick.match }, winnerId: pick.winnerId, code, message });

  const compute = (match: LinkedMatch): LinkedOutcome => {
    const k = key(match);
    const done = outcomes.get(k);
    if (done) return done;
    if (visiting.has(k)) {
      throw new BracketPredictionError(
        "invalid_structure",
        `Structure de l'arbre invalide : ${label(match)} s'alimente lui-même (lien circulaire).`,
      );
    }
    visiting.add(k);
    const entry = accepted.get(k);
    let outcome: LinkedOutcome;

    if (isResetMatch(match)) {
      const final = structure.get(key(match.slots[0].from!));
      const gf = final ? compute(final) : null;
      const players: [string | null, string | null] = gf ? [...gf.participants] : [null, null];
      // Comme le moteur : emplacements remplis seulement si le reset a lieu
      const empty: [string | null, string | null] = [null, null];
      if (!gf || gf.winnerId === null || !final) {
        outcome = { participants: empty, state: "pending", winnerId: null, loserId: null };
        if (entry)
          fail(
            entry.index,
            entry.pick,
            "reset_not_reached",
            MESSAGES.reset_needs_final(entry.pick.match),
          );
      } else if (gf.winnerId !== gf.participants[losersSideSlot(final, info.winnersRoundCount)]) {
        outcome = { participants: empty, state: "skipped", winnerId: null, loserId: null };
        if (entry)
          fail(
            entry.index,
            entry.pick,
            "reset_not_reached",
            MESSAGES.reset_not_needed(entry.pick.match),
          );
      } else {
        resetNeeded = true;
        outcome = decide(match, players, entry);
      }
    } else {
      const players = match.slots.map((slot): string | null => {
        if (slot.isBye) return null;
        if (slot.from === null) return slot.participantId;
        const source = structure.get(key(slot.from));
        if (!source) return null;
        const src = compute(source);
        return slot.fromResult === "loser" ? src.loserId : src.winnerId;
      }) as [string | null, string | null];
      if (isBye(match)) {
        outcome = {
          participants: players,
          state: "bye",
          winnerId: players[0] ?? players[1],
          loserId: null,
        };
      } else {
        outcome = decide(match, players, entry);
      }
    }
    visiting.delete(k);
    outcomes.set(k, outcome);
    return outcome;
  };

  const decide = (
    match: LinkedMatch,
    players: [string | null, string | null],
    entry: { index: number; pick: BracketPick } | undefined,
  ): LinkedOutcome => {
    if (players[0] === null || players[1] === null) {
      if (entry) {
        fail(entry.index, entry.pick, "participants_unknown", MESSAGES.participants_unknown(match));
      }
      return { participants: players, state: "pending", winnerId: null, loserId: null };
    }
    if (!entry) return { participants: players, state: "open", winnerId: null, loserId: null };
    const winnerId = entry.pick.winnerId;
    if (!players.includes(winnerId)) {
      fail(
        entry.index,
        entry.pick,
        "team_not_in_match",
        MESSAGES.team_not_in_match(match, winnerId, players),
      );
      return { participants: players, state: "open", winnerId: null, loserId: null };
    }
    return {
      participants: players,
      state: "picked",
      winnerId,
      loserId: players[0] === winnerId ? players[1] : players[0],
    };
  };

  const ordered = [...tree.matches].sort(byRef);
  const matches: SimulatedMatch[] = ordered.map((m) => {
    const o = compute(m);
    return {
      round: m.round,
      number: m.number,
      participants: [...o.participants],
      state: o.state,
      pickedWinnerId: o.state === "picked" ? o.winnerId : null,
      isBye: isBye(m),
      isReset: isResetMatch(m),
      roundIndex: roundIndexOf(info, m.round),
    };
  });

  // Champion : vainqueur du dernier match ; reset qui n'a pas lieu → vainqueur de la grande finale
  let championId: string | null = null;
  const last = ordered.reduce<LinkedMatch | undefined>(
    (best, m) => (!best || m.round > best.round ? m : best),
    undefined,
  );
  if (last) {
    const o = outcomes.get(key(last))!;
    if (o.state === "picked") championId = o.winnerId;
    else if (o.state === "skipped" && isResetMatch(last)) {
      championId = outcomes.get(key(last.slots[0].from!))?.winnerId ?? null;
    }
  }
  return finishSimulation(matches, errors, resetNeeded, championId);
}

/**
 * Arbre hypothétique d'un utilisateur : participants de chaque match d'après ses choix, choix
 * refusés (un par choix fautif), complétude et champion pronostiqué. Une saisie incomplète est
 * permise : les matchs sans choix restent `open` ou `pending`.
 *
 * @throws BracketPredictionError structure inexploitable (jamais pour un choix fautif)
 */
export function simulateBracketPicks(
  tree: PredictableBracket,
  picks: readonly BracketPick[],
): BracketSimulation {
  return tree.kind === "linked" ? simulateLinked(tree, picks) : simulateGenerated(tree, picks);
}

/** Choix refusés (liste vide : tout est valide). Raccourci de `simulateBracketPicks`. */
export function validateBracketPicks(
  tree: PredictableBracket,
  picks: readonly BracketPick[],
): BracketPickError[] {
  return simulateBracketPicks(tree, picks).errors;
}

/** Issue réelle d'un match pour la notation. */
export type BracketMatchOutcome =
  | { status: "resolved"; winnerId: string }
  /** Pas encore joué, ou résultat invalidé par une correction. */
  | { status: "pending" }
  /** Forfait, match supprimé à la source, reset qui n'a pas lieu : ne rapporte rien. */
  | { status: "void" }
  /**
   * Match interne gagné par forfait ou d'office (#45) : noté comme un match joué (le choix du
   * vainqueur est juste, celui de l'autre équipe est faux).
   */
  | { status: "walkover"; winnerId: string };

export type BracketPickStatus = "correct" | "wrong" | "pending" | "void";

export interface BracketPickScore {
  match: MatchRef;
  winnerId: string;
  status: BracketPickStatus;
  /** Tour effectif ; null si le match n'existe plus dans la structure. */
  roundIndex: number | null;
  /** Valeur d'un choix juste sur ce match ; 0 si le match n'existe plus ou est un exempt. */
  roundPoints: number;
  points: number;
  /**
   * Choix d'une équipe disqualifiée (#45) : reste enregistré, mais ne rapporte plus rien sur un
   * match qu'elle ne joue pas. Absent sinon.
   */
  disqualified?: true;
}

export interface BracketScore {
  /** Somme des points ; null tant qu'aucun match choisi n'est résolu (juste ou faux). */
  points: number | null;
  /** Total si tous les choix étaient justes. */
  maxPoints: number;
  /** Un élément par choix, dans l'ordre de la liste reçue (doublons ignorés). */
  breakdown: BracketPickScore[];
}

/**
 * Points d'un pronostic d'arbre. Un choix est juste si l'équipe choisie est le vainqueur réel de
 * CE match (l'adversaire réel peut différer de celui de la simulation) : il vaut les points du
 * tour (`predictionRoundPoints` sur `predictionRoundIndex`, barème #55, sans bonus de score).
 * Faux : 0. Match non joué ou résultat invalidé : `pending`, 0. Forfait, match retiré, reset qui
 * n'a pas lieu, exempt, match inconnu : `void`, 0.
 *
 * Idempotente : ne dépend que de la structure, des choix et de la liste complète des issues.
 *
 * @throws BracketPredictionError structure inexploitable
 * @throws PredictionScoringError dépassement d'entier du barème
 */
export function scoreBracketPrediction(
  tree: PredictableBracket,
  picks: readonly BracketPick[],
  outcomes: readonly { match: MatchRef; outcome: BracketMatchOutcome }[],
  settings: PredictionScoringSettings,
  options: { disqualified?: ReadonlySet<string> } = {},
): BracketScore {
  const flag = (id: string) =>
    options.disqualified?.has(id) ? { disqualified: true as const } : {};
  const info = structureInfo(tree);
  const structure = new Map<string, { isBye: boolean }>(
    tree.kind === "linked"
      ? tree.matches.map((m) => [key(m), { isBye: m.slots.some((s) => s.isBye) }])
      : tree.bracket.matches.map((m) => [key(m), { isBye: m.isBye }]),
  );
  const outcomeByKey = new Map(outcomes.map((o) => [key(o.match), o.outcome]));
  const seen = new Set<string>();
  const breakdown: BracketPickScore[] = [];
  let points = 0;
  let maxPoints = 0;
  let resolved = false;

  for (const pick of picks) {
    const k = key(pick.match);
    if (seen.has(k)) continue;
    seen.add(k);
    const match = structure.get(k);
    const base = { match: { ...pick.match }, winnerId: pick.winnerId, ...flag(pick.winnerId) };
    if (!match || match.isBye) {
      breakdown.push({
        ...base,
        status: "void",
        roundIndex: match ? roundIndexOf(info, pick.match.round) : null,
        roundPoints: 0,
        points: 0,
      });
      continue;
    }
    const roundIndex = roundIndexOf(info, pick.match.round);
    const roundPoints = predictionRoundPoints(settings, roundIndex);
    maxPoints += roundPoints;
    const outcome = outcomeByKey.get(k) ?? { status: "pending" };
    let status: BracketPickStatus;
    let earned = 0;
    if (outcome.status === "resolved" || outcome.status === "walkover") {
      resolved = true;
      status = outcome.winnerId === pick.winnerId ? "correct" : "wrong";
      earned = status === "correct" ? roundPoints : 0;
    } else {
      status = outcome.status;
    }
    points += earned;
    breakdown.push({ ...base, status, roundIndex, roundPoints, points: earned });
  }
  return { points: resolved ? points : null, maxPoints, breakdown };
}
