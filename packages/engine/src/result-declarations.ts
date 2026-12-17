/**
 * Réconciliation des déclarations de résultat (issue #44) : chaque camp d'un match déclare le
 * résultat ; le moteur dit s'il manque des déclarations, si elles concordent ou en quoi elles
 * diffèrent. Fonctions pures : pas de base, pas d'horloge, entrées jamais modifiées, résultat
 * indépendant de l'ordre des déclarations fournies.
 *
 * Règles du score : celles de la saisie par l'administrateur (#35), via `computeMatchOutcome` ;
 * aucune règle n'est recopiée ici.
 */
import { computeMatchOutcome, MatchResultError } from "./match-result.js";

/** Valeur d'une statistique de manche, comme dans un `ResultEvent`. */
export type DeclaredStatValue = string | number;

/** Une manche de duel déclarée : scores dans l'ordre des emplacements du match. */
export interface DeclaredDuelGame {
  scores: readonly [number, number];
  stats?: Readonly<Record<string, DeclaredStatValue>>;
}

/** Une manche FFA déclarée : identifiants des camps du 1er au dernier. */
export interface DeclaredFfaGame {
  ranking: readonly string[];
  stats?: Readonly<Record<string, DeclaredStatValue>>;
}

export type DeclaredResult =
  | { kind: "duel"; games: readonly DeclaredDuelGame[] }
  | { kind: "ffa"; games: readonly DeclaredFfaGame[] };

/** Déclaration ACTIVE d'un camp. */
export interface DeclarationInput {
  /** Identifiant de la déclaration (référencé par le résultat enregistré). */
  id: string;
  /** Camp (équipe) qui déclare. */
  sideId: string;
  result: DeclaredResult;
}

/** Ce que la réconciliation doit savoir du match. */
export interface ReconcileSpec {
  /** Duel (2 camps, scores par manche) ou FFA (N camps, classement par manche). */
  kind: "duel" | "ffa";
  /** Camps du match, dans l'ordre des emplacements. */
  sides: readonly string[];
  /** Duel : nombre impair de manches (BO1, BO3, BO5…). FFA : nombre exact de manches. */
  bestOf: number;
}

/** Résultat commun, normalisé : manches dans l'ordre, vainqueur recalculé. */
export interface AgreedDuelGame {
  number: number;
  scores: [number, number];
  winnerSlot: 0 | 1;
  /** Seulement les statistiques fournies par TOUS les camps, avec la même valeur. */
  stats: Record<string, DeclaredStatValue>;
}

export interface AgreedFfaGame {
  number: number;
  ranking: string[];
  stats: Record<string, DeclaredStatValue>;
}

export type AgreedResult =
  | {
      kind: "duel";
      winnerId: string;
      gamesWon: [number, number];
      games: AgreedDuelGame[];
    }
  | { kind: "ffa"; games: AgreedFfaGame[] };

/** Une différence entre les camps, champ par champ. `values` : valeur de chaque camp. */
export interface DeclarationDifference {
  /** Chemin du champ : `winnerId`, `games.length`, `games.1.scores`, `games.0.stats.kills`… */
  field: string;
  /** Par camp ; null si ce camp n'a pas de valeur pour ce champ (manche absente). */
  values: Record<string, string | number | null>;
}

export type Reconciliation =
  | { status: "pending"; declaredSides: string[]; missingSides: string[] }
  | { status: "agreement"; result: AgreedResult; declarationIds: string[] }
  | { status: "conflict"; differences: DeclarationDifference[]; declarationIds: string[] };

export type DeclarationErrorCode =
  "invalid_spec" | "unknown_side" | "duplicate_side" | "kind_mismatch" | "invalid_result";

export class DeclarationError extends Error {
  constructor(
    readonly code: DeclarationErrorCode,
    message: string,
    /** Champ fautif (`games.1.ranking`…), si connu. */
    readonly field: string | null = null,
  ) {
    super(message);
    this.name = "DeclarationError";
  }
}

const isStatValue = (v: unknown): v is DeclaredStatValue =>
  (typeof v === "number" && Number.isFinite(v)) || typeof v === "string";

function assertSpec(spec: ReconcileSpec): void {
  const unique = new Set(spec.sides);
  if (unique.size !== spec.sides.length || spec.sides.some((s) => s.length === 0)) {
    throw new DeclarationError("invalid_spec", "Camps du match invalides (vides ou en double).");
  }
  if (spec.kind === "duel" && spec.sides.length !== 2) {
    throw new DeclarationError("invalid_spec", "Un duel se joue à 2 camps exactement.");
  }
  if (spec.kind === "ffa" && spec.sides.length < 2) {
    throw new DeclarationError("invalid_spec", "Un match FFA réunit au moins 2 camps.");
  }
  if (!Number.isInteger(spec.bestOf) || spec.bestOf < 1) {
    throw new DeclarationError("invalid_spec", "Nombre de manches invalide.");
  }
}

function normalizeStats(
  stats: Readonly<Record<string, DeclaredStatValue>> | undefined,
  field: string,
): Record<string, DeclaredStatValue> {
  const out: Record<string, DeclaredStatValue> = {};
  for (const key of Object.keys(stats ?? {}).sort()) {
    const value = stats![key];
    if (!isStatValue(value)) {
      throw new DeclarationError(
        "invalid_result",
        "Une statistique est un nombre ou un texte.",
        `${field}.${key}`,
      );
    }
    out[key] = typeof value === "string" ? value.trim() : value;
  }
  return out;
}

interface NormalizedDuel {
  kind: "duel";
  winnerSlot: 0 | 1;
  gamesWon: [number, number];
  games: {
    scores: [number, number];
    winnerSlot: 0 | 1;
    stats: Record<string, DeclaredStatValue>;
  }[];
}

interface NormalizedFfa {
  kind: "ffa";
  games: { ranking: string[]; stats: Record<string, DeclaredStatValue> }[];
}

type Normalized = NormalizedDuel | NormalizedFfa;

/**
 * Vérifie et normalise un résultat déclaré. Duel : mêmes règles que la saisie de #35
 * (`computeMatchOutcome` : BO impair, scores entiers, pas d'égalité, match terminé, aucune manche
 * de trop). FFA : chaque manche classe tous les camps une seule fois, nombre de manches exact.
 * @throws DeclarationError (`invalid_result`, `kind_mismatch`)
 */
export function normalizeDeclaredResult(spec: ReconcileSpec, result: DeclaredResult): Normalized {
  assertSpec(spec);
  if (result.kind !== spec.kind) {
    throw new DeclarationError(
      "kind_mismatch",
      spec.kind === "duel"
        ? "Ce match est un duel : donne les scores de chaque manche."
        : "Ce match est un FFA : donne le classement de chaque manche.",
      "games",
    );
  }
  if (result.games.length === 0) {
    throw new DeclarationError("invalid_result", "Ajoute au moins une manche.", "games");
  }
  if (result.kind === "duel") {
    let outcome;
    try {
      outcome = computeMatchOutcome(
        spec.bestOf,
        result.games.map((g) => ({ scores: g.scores })),
      );
    } catch (error) {
      if (error instanceof MatchResultError) {
        throw new DeclarationError(
          "invalid_result",
          error.message,
          error.gameIndex === null ? "games" : `games.${error.gameIndex}`,
        );
      }
      throw error;
    }
    if (outcome.winnerSlot === null) {
      const [a, b] = outcome.gamesWon;
      throw new DeclarationError(
        "invalid_result",
        `Match incomplet : ${a}-${b} en BO${spec.bestOf}, il faut ${Math.ceil(spec.bestOf / 2)} ` +
          "manche(s) gagnée(s) pour terminer le match.",
        "games",
      );
    }
    return {
      kind: "duel",
      winnerSlot: outcome.winnerSlot,
      gamesWon: [outcome.gamesWon[0], outcome.gamesWon[1]],
      games: result.games.map((g, i) => ({
        scores: [g.scores[0], g.scores[1]],
        winnerSlot: outcome.gameWinners[i]!,
        stats: normalizeStats(g.stats, `games.${i}.stats`),
      })),
    };
  }

  if (result.games.length !== spec.bestOf) {
    throw new DeclarationError(
      "invalid_result",
      `Ce match FFA se joue en ${spec.bestOf} manche(s) (reçu : ${result.games.length}).`,
      "games",
    );
  }
  const sides = new Set(spec.sides);
  return {
    kind: "ffa",
    games: result.games.map((g, i) => {
      const ranking = [...g.ranking];
      const seen = new Set(ranking);
      if (
        ranking.length !== spec.sides.length ||
        seen.size !== ranking.length ||
        ranking.some((id) => !sides.has(id))
      ) {
        throw new DeclarationError(
          "invalid_result",
          `Manche ${i + 1} : le classement doit contenir chaque camp du match une seule fois.`,
          `games.${i}.ranking`,
        );
      }
      return { ranking, stats: normalizeStats(g.stats, `games.${i}.stats`) };
    }),
  };
}

const sortedIds = (ids: Iterable<string>) => [...ids].sort();

/**
 * État des déclarations ACTIVES d'un match :
 * - `pending` : au moins un camp n'a pas déclaré ;
 * - `agreement` : toutes concordent (vainqueur, scores ou classement de chaque manche, et chaque
 *   statistique fournie par TOUS les camps) ; une statistique fournie par une partie des camps
 *   seulement n'est pas comparée et n'entre pas dans le résultat commun ;
 * - `conflict` : liste des différences, champ par champ, dans un ordre stable.
 * @throws DeclarationError si une déclaration vient d'un camp étranger, est en double ou invalide.
 */
export function reconcileDeclarations(
  spec: ReconcileSpec,
  declarations: readonly DeclarationInput[],
): Reconciliation {
  assertSpec(spec);
  const bySide = new Map<string, DeclarationInput>();
  for (const d of declarations) {
    if (!spec.sides.includes(d.sideId)) {
      throw new DeclarationError("unknown_side", `Le camp ${d.sideId} ne joue pas ce match.`);
    }
    if (bySide.has(d.sideId)) {
      throw new DeclarationError(
        "duplicate_side",
        `Le camp ${d.sideId} a plusieurs déclarations actives.`,
      );
    }
    bySide.set(d.sideId, d);
  }
  const missing = spec.sides.filter((s) => !bySide.has(s));
  if (missing.length > 0) {
    return {
      status: "pending",
      declaredSides: sortedIds(bySide.keys()),
      missingSides: [...missing],
    };
  }

  // Ordre des camps du match : différences et résultat ne dépendent pas de l'ordre fourni
  const entries = spec.sides.map((side) => ({
    side,
    declaration: bySide.get(side)!,
    normalized: normalizeDeclaredResult(spec, bySide.get(side)!.result),
  }));
  const declarationIds = sortedIds(entries.map((e) => e.declaration.id));
  const differences: DeclarationDifference[] = [];
  const diff = (field: string, pick: (n: Normalized) => string | number | null) => {
    const values = Object.fromEntries(entries.map((e) => [e.side, pick(e.normalized)]));
    if (new Set(Object.values(values)).size > 1) differences.push({ field, values });
  };

  const games = Math.max(...entries.map((e) => e.normalized.games.length));
  if (spec.kind === "duel") {
    const duel = (n: Normalized) => n as NormalizedDuel;
    diff("winnerId", (n) => spec.sides[duel(n).winnerSlot]!);
    diff("gamesWon", (n) => duel(n).gamesWon.join("-"));
    diff("games.length", (n) => n.games.length);
    for (let i = 0; i < games; i++) {
      diff(`games.${i}.scores`, (n) => duel(n).games[i]?.scores.join("-") ?? null);
    }
  } else {
    const ffa = (n: Normalized) => n as NormalizedFfa;
    diff("games.length", (n) => n.games.length);
    for (let i = 0; i < games; i++) {
      diff(`games.${i}.ranking`, (n) => ffa(n).games[i]?.ranking.join(",") ?? null);
    }
  }

  // Statistiques : comparées seulement quand tous les camps les donnent pour cette manche
  const agreedStats: Record<string, DeclaredStatValue>[] = [];
  for (let i = 0; i < games; i++) {
    const perSide = entries.map((e) => e.normalized.games[i]?.stats);
    const common: Record<string, DeclaredStatValue> = {};
    if (perSide.every((s) => s !== undefined)) {
      const keys = sortedIds(new Set(perSide.flatMap((s) => Object.keys(s!))));
      for (const key of keys) {
        if (!perSide.every((s) => Object.hasOwn(s!, key))) continue;
        const values = new Set(perSide.map((s) => s![key]));
        if (values.size === 1) common[key] = perSide[0]![key]!;
        else diff(`games.${i}.stats.${key}`, (n) => n.games[i]!.stats[key]!);
      }
    }
    agreedStats.push(common);
  }

  if (differences.length > 0) return { status: "conflict", differences, declarationIds };

  const first = entries[0]!.normalized;
  if (first.kind === "duel") {
    return {
      status: "agreement",
      declarationIds,
      result: {
        kind: "duel",
        winnerId: spec.sides[first.winnerSlot]!,
        gamesWon: [...first.gamesWon],
        games: first.games.map((g, i) => ({
          number: i + 1,
          scores: [...g.scores],
          winnerSlot: g.winnerSlot,
          stats: agreedStats[i]!,
        })),
      },
    };
  }
  return {
    status: "agreement",
    declarationIds,
    result: {
      kind: "ffa",
      games: first.games.map((g, i) => ({
        number: i + 1,
        ranking: [...g.ranking],
        stats: agreedStats[i]!,
      })),
    },
  };
}
