import type { Participant } from "@lislestart/shared";
import type { DisqualificationPolicy } from "./sanctions.js";

/**
 * Format FFA (free for all) : plusieurs participants par lobby, des points selon la place
 * obtenue à chaque manche, un classement cumulé sur toutes les manches.
 *
 * Toutes les fonctions sont pures : elles ne modifient jamais leurs entrées et recalculent
 * tout depuis la liste complète des manches. Voir docs/tournament-formats.md, section FFA.
 */

/** Un lobby : un match à N emplacements (`Match.slots`). */
export interface FfaLobby {
  /** Numéro du lobby, à partir de 1. */
  number: number;
  /** Participants dans l'ordre de seed effectif (seeds croissants, puis seeds null). */
  participants: Participant[];
}

/** Réglages d'une étape FFA, stockés tels quels dans `Stage.settings`. */
export interface FfaSettings {
  /** Nombre de manches prévues (entier ≥ 1). */
  plannedGames: number;
  /** Points par place, index 0 = 1re place. Absent : barème linéaire (n, n-1, …, 1). */
  placementPoints?: readonly number[];
}

/** Résultat d'une manche, correspond à `MatchGame { number, result: { ranking } }`. */
export interface FfaGameResult {
  /** Numéro de la manche, à partir de 1. */
  number: number;
  /** Identifiants des participants, du 1er au dernier. */
  ranking: readonly string[];
}

export interface FfaPlacement {
  participantId: string;
  /** Place obtenue, à partir de 1. */
  place: number;
  points: number;
}

/** Détail des points d'une manche. */
export interface FfaGameBreakdown {
  number: number;
  /** Dans l'ordre du classement de la manche. */
  placements: FfaPlacement[];
}

export interface FfaStandingRow {
  /** Rang dans le lobby, toujours distinct (1, 2, 3…). */
  rank: number;
  participant: Participant;
  points: number;
  gamesPlayed: number;
  /** Nombre de 1res, 2es, 3es… places ; longueur = taille du lobby. */
  placementCounts: number[];
  /** Place dans la dernière manche jouée ; null avant la première manche. */
  lastGamePlace: number | null;
  /**
   * Vrai seulement si la tête de série a dû départager ce participant d'un voisin
   * (égalité sur tous les autres critères).
   */
  exAequo: boolean;
  /** Disqualifié (#45) : classé dernier. Absent sinon. */
  disqualified?: true;
}

/** Options du classement d'un lobby (#45). */
export interface FfaOptions {
  /**
   * Participants disqualifiés et politique. ANNULER (`void`) : retiré du classement de toutes
   * les manches, les suivants remontent d'une place et leurs points sont recalculés ; CONSERVER
   * (`keep`) : ses manches jouées restent, il peut manquer au classement des manches suivantes.
   * Dans les deux cas, il est classé dernier du lobby.
   */
  disqualified?: ReadonlyMap<string, DisqualificationPolicy>;
}

export interface FfaStandings {
  rows: FfaStandingRow[];
  /** Détail par manche, trié par numéro. */
  games: FfaGameBreakdown[];
  gamesPlayed: number;
  plannedGames: number;
  /** Vrai quand toutes les manches prévues sont jouées. */
  isComplete: boolean;
}

export type FfaErrorCode =
  | "LOBBY_SIZE_INVALID"
  | "NOT_ENOUGH_PARTICIPANTS"
  | "DUPLICATE_PARTICIPANT"
  | "DUPLICATE_SEED"
  | "INVALID_SEED"
  | "LOBBY_TOO_SMALL"
  | "PLANNED_GAMES_INVALID"
  | "POINTS_TOO_SHORT"
  | "POINTS_INVALID_VALUE"
  | "POINTS_INCREASING"
  | "GAME_NUMBER_INVALID"
  | "DUPLICATE_GAME_NUMBER"
  | "INCOMPLETE_GAME"
  | "UNKNOWN_PARTICIPANT"
  | "DUPLICATE_IN_RANKING"
  | "MISSING_FROM_RANKING";

/** Erreur de validation des entrées du format FFA ; `code` est stable, le message est en français. */
export class FfaValidationError extends Error {
  readonly code: FfaErrorCode;

  constructor(code: FfaErrorCode, message: string) {
    super(message);
    this.name = "FfaValidationError";
    this.code = code;
  }
}

function fail(code: FfaErrorCode, message: string): never {
  throw new FfaValidationError(code, message);
}

const isNonNegativeInteger = (value: number): boolean => Number.isInteger(value) && value >= 0;

/**
 * Vérifie identifiants et têtes de série uniques, puis renvoie une copie dans l'ordre de seed
 * effectif : d'abord les participants avec un seed manuel (croissant), puis les autres
 * (seed null) dans l'ordre d'entrée. Même règle que l'élimination simple et les poules.
 */
function validateParticipants(participants: readonly Participant[]): Participant[] {
  if (participants.length < 2) {
    fail(
      "NOT_ENOUGH_PARTICIPANTS",
      `Il faut au moins 2 participants (reçu : ${participants.length}).`,
    );
  }
  const ids = new Set<string>();
  const seeds = new Set<number>();
  for (const p of participants) {
    if (ids.has(p.id))
      fail("DUPLICATE_PARTICIPANT", `Le participant « ${p.id} » apparaît deux fois.`);
    ids.add(p.id);
    if (p.seed === null) continue;
    if (!Number.isInteger(p.seed) || p.seed < 1) {
      fail(
        "INVALID_SEED",
        `La tête de série de « ${p.id} » doit être un entier ≥ 1 (reçu : ${p.seed}).`,
      );
    }
    if (seeds.has(p.seed)) {
      fail("DUPLICATE_SEED", `La tête de série ${p.seed} est attribuée à plusieurs participants.`);
    }
    seeds.add(p.seed);
  }
  const seeded = participants
    .filter((p) => p.seed !== null)
    .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0));
  const unseeded = participants.filter((p) => p.seed === null);
  return [...seeded, ...unseeded];
}

/**
 * Répartit les participants en `ceil(n / lobbySize)` lobbies par serpentin :
 * têtes de série 1 → k dans les lobbies 1 → k, puis k+1 → 2k dans les lobbies k → 1, etc.
 * Les tailles des lobbies diffèrent d'au plus 1.
 */
export function buildLobbies(participants: readonly Participant[], lobbySize: number): FfaLobby[] {
  if (!Number.isInteger(lobbySize) || lobbySize < 2) {
    fail(
      "LOBBY_SIZE_INVALID",
      `La taille de lobby doit être un entier supérieur ou égal à 2 (reçu : ${lobbySize}).`,
    );
  }
  const sorted = validateParticipants(participants);
  const count = Math.ceil(sorted.length / lobbySize);
  if (Math.floor(sorted.length / count) < 2) {
    fail(
      "LOBBY_TOO_SMALL",
      `Répartir ${sorted.length} participants en lobbies de ${lobbySize} laisserait un lobby ` +
        `d'un seul participant : choisissez une taille de lobby plus grande.`,
    );
  }

  const lobbies: FfaLobby[] = Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    participants: [],
  }));
  sorted.forEach((participant, index) => {
    const row = Math.floor(index / count);
    const column = index % count;
    const lobbyIndex = row % 2 === 0 ? column : count - 1 - column;
    lobbies[lobbyIndex]!.participants.push(participant);
  });
  return lobbies;
}

/**
 * Barème effectif d'un lobby de `lobbySize` participants (index 0 = 1re place).
 * Sans barème : linéaire, n points pour le 1er, 1 point pour le dernier.
 */
export function resolvePlacementPoints(
  lobbySize: number,
  placementPoints?: readonly number[],
): number[] {
  if (placementPoints === undefined) {
    return Array.from({ length: lobbySize }, (_, i) => lobbySize - i);
  }
  if (placementPoints.length < lobbySize) {
    fail(
      "POINTS_TOO_SHORT",
      `Le barème donne des points pour ${placementPoints.length} places, ` +
        `mais le lobby compte ${lobbySize} participants.`,
    );
  }
  const points = placementPoints.slice(0, lobbySize);
  points.forEach((value, i) => {
    if (!isNonNegativeInteger(value)) {
      fail(
        "POINTS_INVALID_VALUE",
        `Les points de la place ${i + 1} doivent être un entier positif ou nul (reçu : ${value}).`,
      );
    }
    const previous = points[i - 1];
    if (previous !== undefined && value > previous) {
      fail(
        "POINTS_INCREASING",
        `La place ${i + 1} ne peut pas rapporter plus de points que la place ${i} ` +
          `(${value} > ${previous}).`,
      );
    }
  });
  return points;
}

function validateGames(
  ids: ReadonlySet<string>,
  games: readonly FfaGameResult[],
  plannedGames: number,
  mayBeMissing: ReadonlySet<string> = new Set(),
): void {
  const numbers = new Set<number>();
  for (const game of games) {
    if (!Number.isInteger(game.number) || game.number < 1 || game.number > plannedGames) {
      fail(
        "GAME_NUMBER_INVALID",
        `Le numéro de manche doit être un entier entre 1 et ${plannedGames} (reçu : ${game.number}).`,
      );
    }
    if (numbers.has(game.number)) {
      fail("DUPLICATE_GAME_NUMBER", `La manche ${game.number} est fournie deux fois.`);
    }
    numbers.add(game.number);
  }

  // Ordre de vérification fixe (par numéro de manche) : le message d'erreur est déterministe.
  for (const game of [...games].sort((a, b) => a.number - b.number)) {
    if (game.ranking.length === 0) {
      fail(
        "INCOMPLETE_GAME",
        `La manche ${game.number} n'a pas encore de classement : elle n'est pas terminée.`,
      );
    }
    const seen = new Set<string>();
    for (const id of game.ranking) {
      if (!ids.has(id)) {
        fail(
          "UNKNOWN_PARTICIPANT",
          `Manche ${game.number} : le participant « ${id} » ne fait pas partie du lobby.`,
        );
      }
      if (seen.has(id)) {
        fail(
          "DUPLICATE_IN_RANKING",
          `Manche ${game.number} : le participant « ${id} » est classé plusieurs fois.`,
        );
      }
      seen.add(id);
    }
    const missing = [...ids].filter((id) => !seen.has(id) && !mayBeMissing.has(id));
    if (missing.length > 0) {
      fail(
        "MISSING_FROM_RANKING",
        `Manche ${game.number} : ${missing.length} participant(s) absent(s) du classement ` +
          `(${missing.join(", ")}). Chaque participant du lobby doit être classé.`,
      );
    }
  }
}

/** Compare deux lignes sans la tête de série : négatif si `a` est devant `b`. */
function compareOnResults(a: FfaStandingRow, b: FfaStandingRow): number {
  if (a.points !== b.points) return b.points - a.points;
  for (let i = 0; i < a.placementCounts.length; i++) {
    const diff = (b.placementCounts[i] ?? 0) - (a.placementCounts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (a.lastGamePlace !== b.lastGamePlace) {
    // Sans manche jouée, les deux valent null : ce cas est traité par l'égalité ci-dessus.
    return (a.lastGamePlace ?? Infinity) - (b.lastGamePlace ?? Infinity);
  }
  return 0;
}

/**
 * Classement d'un lobby recalculé depuis la liste complète des manches.
 *
 * Départage, dans l'ordre : points cumulés, puis plus grand nombre de 1res places, puis de
 * 2es places (et ainsi de suite), puis meilleure place dans la dernière manche jouée, puis
 * tête de série. Seul ce dernier critère marque les lignes concernées `exAequo`.
 */
export function computeFfaStandings(
  lobby: FfaLobby,
  inputGames: readonly FfaGameResult[],
  settings: FfaSettings,
  options: FfaOptions = {},
): FfaStandings {
  const { plannedGames } = settings;
  if (!Number.isInteger(plannedGames) || plannedGames < 1) {
    fail(
      "PLANNED_GAMES_INVALID",
      `Le nombre de manches prévues doit être un entier supérieur ou égal à 1 (reçu : ${plannedGames}).`,
    );
  }
  const seedRank = new Map(validateParticipants(lobby.participants).map((p, i) => [p.id, i]));
  const size = lobby.participants.length;
  const scale = resolvePlacementPoints(size, settings.placementPoints);
  const ids = new Set(lobby.participants.map((p) => p.id));
  const dq = options.disqualified ?? new Map<string, DisqualificationPolicy>();
  validateGames(ids, inputGames, plannedGames, new Set(dq.keys()));
  // ANNULER : le disqualifié disparaît du classement de chaque manche (#45)
  const games: FfaGameResult[] = inputGames.map((g) => ({
    number: g.number,
    ranking: g.ranking.filter((id) => dq.get(id) !== "void"),
  }));

  const ordered = [...games].sort((a, b) => a.number - b.number);
  const rowsById = new Map<string, FfaStandingRow>(
    lobby.participants.map((participant) => [
      participant.id,
      {
        rank: 0,
        participant,
        points: 0,
        gamesPlayed: 0,
        placementCounts: Array.from({ length: size }, () => 0),
        lastGamePlace: null,
        exAequo: false,
      },
    ]),
  );

  const breakdown: FfaGameBreakdown[] = ordered.map((game) => ({
    number: game.number,
    placements: game.ranking.map((participantId, index) => {
      const points = scale[index]!;
      const row = rowsById.get(participantId)!;
      row.points += points;
      row.gamesPlayed += 1;
      row.placementCounts[index]! += 1;
      row.lastGamePlace = index + 1;
      return { participantId, place: index + 1, points };
    }),
  }));

  const out = (row: FfaStandingRow) => Number(dq.has(row.participant.id));
  const rows = [...rowsById.values()].sort(
    (a, b) =>
      out(a) - out(b) ||
      compareOnResults(a, b) ||
      seedRank.get(a.participant.id)! - seedRank.get(b.participant.id)!,
  );
  rows.forEach((row, index) => {
    row.rank = index + 1;
    if (dq.has(row.participant.id)) {
      row.disqualified = true;
      return;
    }
    const previous = rows[index - 1];
    if (previous !== undefined && compareOnResults(previous, row) === 0) {
      previous.exAequo = true;
      row.exAequo = true;
    }
  });

  return {
    rows,
    games: breakdown,
    gamesPlayed: ordered.length,
    plannedGames,
    isComplete: ordered.length === plannedGames,
  };
}
