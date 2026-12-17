import type { BracketSide } from "@lislestart/shared";
import type { FfaStandings } from "./ffa.js";
import type { RoundRobinStandings } from "./round-robin.js";
import type { SwissStanding } from "./swiss.js";

/**
 * Classement final d'une phase, quel que soit son format, sous une forme commune : des groupes
 * (poules, lobbies, ou un seul classement), et dans chaque groupe des lignes rangées.
 *
 * `rank` ne tient compte QUE des critères sportifs écrits : deux équipes que seule la tête de
 * série (ou l'identifiant) sépare partagent le même rang. C'est ce qui permet aux qualifications
 * (#43) de ne jamais départager arbitrairement à la limite. Fonctions pures, entrées non mutées.
 */

/** Statistiques communes, comparables d'une poule à l'autre (moyennes par match). */
export interface RankedStats {
  played: number;
  points: number;
  gameDifference: number;
  gamesFor: number;
}

export interface RankedRow {
  participantId: string;
  /** Rang sportif : des ex æquo non départagés par les règles écrites partagent le rang. */
  rank: number;
  /** Tête de série dans la phase source ; null sans seed. */
  seed: number | null;
  stats: RankedStats;
}

export interface RankedGroup {
  /** « A », « B »… dans l'ordre des poules ou des lobbies. */
  id: string;
  /** Triées par rang, puis tête de série (null en dernier), puis identifiant. */
  rows: RankedRow[];
}

export interface SourceRanking {
  groups: RankedGroup[];
  /** Tous les matchs de la phase source sont joués. */
  complete: boolean;
  /**
   * Le classement partiel a un sens (poules, suisse, FFA : classement provisoire). Faux pour
   * l'élimination : tant que la phase n'est pas finie, les rangs ne sont pas connus.
   */
  provisional: boolean;
}

/** Nom d'un groupe à partir de son index : A…Z, puis AA, AB… */
export function groupName(index: number): string {
  let name = "";
  let n = index;
  do {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return name;
}

const compareSeedThenId = (a: RankedRow, b: RankedRow): number => {
  const sa = a.seed ?? Number.POSITIVE_INFINITY;
  const sb = b.seed ?? Number.POSITIVE_INFINITY;
  if (sa !== sb) return sa - sb;
  return a.participantId < b.participantId ? -1 : a.participantId > b.participantId ? 1 : 0;
};

/** Trie par rang puis seed puis identifiant (copie). */
export function sortRows(rows: readonly RankedRow[]): RankedRow[] {
  return [...rows].sort((a, b) => a.rank - b.rank || compareSeedThenId(a, b));
}

const sameKey = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Rangs partagés à partir d'une liste déjà triée par le format et d'une clé sportive : deux lignes
 * voisines de même clé ont le même rang (1, 2, 2, 4).
 */
function shareRanks<T>(sorted: readonly T[], key: (row: T) => number[]): number[] {
  const ranks: number[] = [];
  sorted.forEach((row, i) => {
    const previous = sorted[i - 1];
    ranks.push(previous !== undefined && sameKey(key(previous), key(row)) ? ranks[i - 1]! : i + 1);
  });
  return ranks;
}

/** Poules : une poule par classement, dans l'ordre (A, B…). Le rang partagé vient de `exAequo`. */
export function rankRoundRobin(groups: readonly RoundRobinStandings[]): SourceRanking {
  return {
    groups: groups.map((standings, index) => ({
      id: groupName(index),
      rows: sortRows(
        standings.rows.map((row) => ({
          participantId: row.participant.id,
          rank: row.rank,
          seed: row.participant.seed,
          stats: {
            played: row.played,
            points: row.points,
            gameDifference: row.gameDifference,
            gamesFor: row.gamesFor,
          },
        })),
      ),
    })),
    complete: groups.length > 0 && groups.every((g) => g.complete),
    provisional: true,
  };
}

/**
 * Ronde suisse : un seul classement. Critères sportifs : points, Buchholz, différence de manches.
 * La tête de série, dernier critère du format, ne sépare pas deux équipes pour une qualification.
 */
export function rankSwiss(standings: readonly SwissStanding[], complete: boolean): SourceRanking {
  const sorted = [...standings].sort((a, b) => a.rank - b.rank);
  const key = (s: SwissStanding) => [s.points, s.buchholz, s.gameDifference];
  const ranks = shareRanks(sorted, key);
  return {
    groups: [
      {
        id: groupName(0),
        rows: sortRows(
          sorted.map((s, i) => ({
            participantId: s.participant.id,
            rank: ranks[i]!,
            seed: s.participant.seed,
            stats: {
              played: s.wins + s.draws + s.losses,
              points: s.points,
              gameDifference: s.gameDifference,
              gamesFor: s.gamesFor,
            },
          })),
        ),
      },
    ],
    complete,
    provisional: true,
  };
}

/**
 * FFA : un groupe par lobby. Critères sportifs : points, puis nombre de 1res, 2es… places, puis
 * place dans la dernière manche (ceux de `computeFfaStandings`, sans la tête de série).
 * Statistiques communes : points et nombre de 1res places (dans `gamesFor`).
 */
export function rankFfa(lobbies: readonly FfaStandings[]): SourceRanking {
  return {
    groups: lobbies.map((standings, index) => {
      const key = (r: FfaStandings["rows"][number]) => [
        r.points,
        ...r.placementCounts,
        -(r.lastGamePlace ?? 0),
      ];
      const ranks = shareRanks(standings.rows, key);
      return {
        id: groupName(index),
        rows: sortRows(
          standings.rows.map((r, i) => ({
            participantId: r.participant.id,
            rank: ranks[i]!,
            seed: r.participant.seed,
            stats: {
              played: r.gamesPlayed,
              points: r.points,
              gameDifference: 0,
              gamesFor: r.placementCounts[0] ?? 0,
            },
          })),
        ),
      };
    }),
    complete: lobbies.length > 0 && lobbies.every((l) => l.isComplete),
    provisional: true,
  };
}

/** Un match résolu d'une phase à élimination (forme commune au moteur et à l'API). */
export interface EliminationOutcomeMatch {
  /** null en élimination simple. */
  bracket: BracketSide | null;
  /** Tour dans son bracket (élimination simple : le tour). */
  bracketRound: number;
  /** "done" pour un match joué ; les autres états sont ignorés. */
  state: string;
  isBye: boolean;
  winnerId: string | null;
  participants: readonly (string | null)[];
}

export interface EliminationOutcome {
  format: "single_elimination" | "double_elimination";
  participants: readonly { id: string; seed: number | null }[];
  matches: readonly EliminationOutcomeMatch[];
  championId: string | null;
}

/**
 * Élimination simple ou double : rang selon le moment de l'élimination, sans autre critère.
 * - simple : champion 1, finaliste 2, demi-finalistes 3, quarts 5… ;
 * - double : champion 1, perdant de la grande finale 2, puis par tour du bracket des perdants
 *   (le plus tardif d'abord : 3, 4, 5-6, 7-8…).
 * Les éliminés d'un même tour sont ex æquo. Phase non terminée : aucun rang (`provisional` faux).
 */
export function rankElimination(outcome: EliminationOutcome): SourceRanking {
  const complete = outcome.championId !== null;
  if (!complete) return { groups: [{ id: groupName(0), rows: [] }], complete, provisional: false };

  // « Profondeur » de l'élimination : plus elle est grande, mieux l'équipe est classée.
  const depth = new Map<string, number>();
  const loserOf = (m: EliminationOutcomeMatch): string | null => {
    if (m.state !== "done" || m.isBye || m.winnerId === null) return null;
    return m.participants.find((p) => p !== null && p !== m.winnerId) ?? null;
  };
  let maxDepth = 0;
  for (const m of outcome.matches) {
    const loser = loserOf(m);
    if (!loser) continue;
    let d: number | null = null;
    if (outcome.format === "single_elimination") d = m.bracketRound;
    else if (m.bracket === "losers") d = m.bracketRound;
    if (d !== null) {
      depth.set(loser, d);
      maxDepth = Math.max(maxDepth, d);
    }
  }
  if (outcome.format === "double_elimination") {
    // Perdant de la grande finale (ou du reset) : juste après le champion.
    const grandFinalists = new Set<string>();
    for (const m of outcome.matches) {
      if (m.bracket !== "grand_final") continue;
      for (const p of m.participants) if (p !== null) grandFinalists.add(p);
    }
    const runnerUp = [...grandFinalists].find((p) => p !== outcome.championId);
    for (const m of outcome.matches) {
      if (m.bracket === "losers") maxDepth = Math.max(maxDepth, m.bracketRound);
    }
    if (runnerUp) depth.set(runnerUp, maxDepth + 1);
    maxDepth += 1;
  }
  depth.set(outcome.championId!, maxDepth + 1);

  const rows = outcome.participants.map((p) => {
    const d = depth.get(p.id) ?? 0;
    const better = outcome.participants.filter((q) => (depth.get(q.id) ?? 0) > d).length;
    return {
      participantId: p.id,
      rank: better + 1,
      seed: p.seed,
      stats: { played: 0, points: 0, gameDifference: 0, gamesFor: 0 },
    };
  });
  return { groups: [{ id: groupName(0), rows: sortRows(rows) }], complete, provisional: false };
}

/**
 * Classement sans les équipes disqualifiées (#45) : leurs lignes sont retirées et les rangs
 * recalculés (rang = 1 + nombre de lignes strictement devant ; des ex æquo le restent). Utilisé
 * avant les qualifications (#43) : un disqualifié n'est jamais qualifié, le suivant prend sa
 * place. Pure, entrée non mutée.
 */
export function excludeFromRanking(
  ranking: SourceRanking,
  excluded: ReadonlySet<string>,
): SourceRanking {
  if (excluded.size === 0) return structuredClone(ranking);
  return {
    ...ranking,
    groups: ranking.groups.map((group) => {
      const kept = group.rows.filter((r) => !excluded.has(r.participantId));
      const rows: RankedRow[] = [];
      let rank = 0;
      kept.forEach((row, index) => {
        if (index === 0 || row.rank !== kept[index - 1]!.rank) rank = index + 1;
        rows.push({ ...row, stats: { ...row.stats }, rank });
      });
      return { id: group.id, rows };
    }),
  };
}
