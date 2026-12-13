/**
 * Saisie d'un résultat de duel : validation des statistiques de manche et issue d'un match en
 * BO (best of). Fonctions pures : pas de base, pas d'horloge, les entrées ne sont jamais modifiées.
 */

/** Types de statistique, comme l'enum `StatKind` du schéma Prisma. */
export type StatKind = "CHOICE" | "NUMBER" | "PLAYER";

/** Statistique relevée à chaque manche (sous-ensemble de `StatDefinition`). */
export interface StatDefinitionInput {
  key: string;
  label: string;
  kind: StatKind;
  /** Valeurs permises pour une statistique CHOICE ; vide sinon. */
  choices: readonly string[];
}

/**
 * Vérifie les statistiques d'une manche (clé de la statistique → valeur) :
 * - clé inconnue du jeu : refusée ;
 * - NUMBER : nombre fini ≥ 0 ;
 * - CHOICE : l'une des valeurs de `choices` ;
 * - PLAYER : identifiant d'un joueur du match (`playerIds`).
 *
 * Des statistiques vides sont acceptées (aucune n'est obligatoire). Renvoie la liste des erreurs,
 * en français, vide si tout est valide.
 */
export function validateMatchGameStats(
  definitions: readonly StatDefinitionInput[],
  stats: Readonly<Record<string, unknown>>,
  playerIds: readonly string[],
): string[] {
  const byKey = new Map(definitions.map((d) => [d.key, d]));
  const players = new Set(playerIds);
  const known = definitions.map((d) => d.key).join(", ") || "aucune";
  const errors: string[] = [];

  for (const [key, value] of Object.entries(stats)) {
    const definition = byKey.get(key);
    if (!definition) {
      errors.push(`Statistique inconnue : « ${key} » (statistiques du jeu : ${known}).`);
      continue;
    }
    const { label } = definition;
    switch (definition.kind) {
      case "NUMBER":
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          errors.push(`${label} : nombre positif ou nul attendu (ex. 12).`);
        }
        break;
      case "CHOICE":
        if (typeof value !== "string" || !definition.choices.includes(value)) {
          errors.push(
            `${label} : « ${String(value)} » n'est pas dans la liste (${definition.choices.join(", ")}).`,
          );
        }
        break;
      case "PLAYER":
        if (typeof value !== "string" || !players.has(value)) {
          errors.push(`${label} : ce joueur ne participe pas à ce match.`);
        }
        break;
    }
  }
  return errors;
}

/** Une manche d'un duel : score de chaque emplacement (buts, rounds, points…). */
export interface GameScore {
  scores: readonly [number, number];
}

export interface MatchOutcome {
  /** Manches gagnées par chaque emplacement. */
  gamesWon: [number, number];
  /** Emplacement vainqueur de chaque manche, dans l'ordre. */
  gameWinners: (0 | 1)[];
  /** Emplacement vainqueur du match ; null tant que personne n'a la majorité. */
  winnerSlot: 0 | 1 | null;
  /** Vrai dès qu'un emplacement a gagné ceil(bestOf / 2) manches. */
  complete: boolean;
}

export type MatchResultErrorCode =
  "invalid_best_of" | "invalid_score" | "drawn_game" | "too_many_games" | "game_after_decided";

/** Liste de manches impossible pour ce BO. `gameIndex` : manche fautive (à partir de 0), si connue. */
export class MatchResultError extends Error {
  constructor(
    readonly code: MatchResultErrorCode,
    message: string,
    readonly gameIndex: number | null = null,
  ) {
    super(message);
    this.name = "MatchResultError";
  }
}

/** Manches à gagner pour remporter un BO : 1 en BO1, 2 en BO3, 3 en BO5. */
export const gamesToWin = (bestOf: number): number => Math.ceil(bestOf / 2);

/**
 * Issue d'un duel à partir de ses manches, dans l'ordre où elles ont été jouées.
 * Un match est terminé dès qu'un participant atteint la majorité : aucune manche ne peut suivre.
 * Une manche à égalité est refusée (élimination : il faut un vainqueur par manche).
 * Une liste vide ou trop courte donne `complete: false` : à l'appelant de décider si c'est accepté.
 *
 * @throws MatchResultError
 */
export function computeMatchOutcome(bestOf: number, games: readonly GameScore[]): MatchOutcome {
  if (!Number.isInteger(bestOf) || bestOf < 1 || bestOf % 2 === 0) {
    throw new MatchResultError(
      "invalid_best_of",
      `Le format doit être un nombre impair de manches (1, 3, 5…), reçu : ${bestOf}.`,
    );
  }
  if (games.length > bestOf) {
    throw new MatchResultError(
      "too_many_games",
      `Un BO${bestOf} se joue en ${bestOf} manche${bestOf > 1 ? "s" : ""} au plus (reçu : ${games.length}).`,
      bestOf,
    );
  }

  const target = gamesToWin(bestOf);
  const gamesWon: [number, number] = [0, 0];
  const gameWinners: (0 | 1)[] = [];

  games.forEach((game, index) => {
    const n = index + 1;
    if (gamesWon[0] === target || gamesWon[1] === target) {
      throw new MatchResultError(
        "game_after_decided",
        `Manche ${n} : le match était déjà gagné ${gamesWon[0]}-${gamesWon[1]} ; retire les manches suivantes.`,
        index,
      );
    }
    const [a, b] = game.scores;
    if (![a, b].every((s) => Number.isInteger(s) && s >= 0)) {
      throw new MatchResultError(
        "invalid_score",
        `Manche ${n} : les scores sont des nombres entiers positifs ou nuls (reçu : ${a}-${b}).`,
        index,
      );
    }
    if (a === b) {
      throw new MatchResultError(
        "drawn_game",
        `Manche ${n} : égalité ${a}-${b} impossible en élimination, chaque manche a un vainqueur.`,
        index,
      );
    }
    const winner: 0 | 1 = a > b ? 0 : 1;
    gameWinners.push(winner);
    gamesWon[winner] += 1;
  });

  const winnerSlot = gamesWon[0] === target ? 0 : gamesWon[1] === target ? 1 : null;
  return { gamesWon, gameWinners, winnerSlot, complete: winnerSlot !== null };
}
