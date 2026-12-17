import type { Participant, RoundRobinSettings, Tiebreaker } from "@lislestart/shared";
import type { DisqualificationPolicy } from "./sanctions.js";

/** Match d'une poule. `a` est toujours la meilleure tête de série des deux. */
export interface RoundRobinMatch {
  /** Tour, à partir de 1. */
  round: number;
  /** Numéro du match dans le tour, à partir de 1. */
  number: number;
  a: Participant;
  b: Participant;
}

export interface RoundRobinRound {
  round: number;
  matches: RoundRobinMatch[];
  /** Participant au repos à ce tour (poule impaire), sinon null. */
  bye: Participant | null;
}

/** Résultat d'un match de poule, en manches gagnées par chacun des deux participants. */
export interface RoundRobinResult {
  /** Identifiants des deux participants. */
  participants: readonly [string, string];
  /** Manches gagnées, dans l'ordre de `participants`. */
  scores: readonly [number, number];
  /**
   * Forfait (#45) : victoire de l'adversaire de `forfeitingId`, comptée pour les points mais
   * exclue des manches (différence et confrontation directe) ; double forfait : une défaite
   * pour chacun. Absent pour un match joué.
   */
  outcome?: "forfeit" | "double_forfeit";
  forfeitingId?: string;
}

/** Options du classement (#45). */
export interface RoundRobinOptions {
  /**
   * Équipes disqualifiées et politique : CONSERVER (`keep`) garde leurs matchs joués et donne
   * leurs matchs non joués à l'adversaire (victoire d'office) ; ANNULER (`void`) ignore tous
   * leurs matchs. Elles sont classées dernières et marquées `disqualified`.
   */
  disqualified?: ReadonlyMap<string, DisqualificationPolicy>;
}

/** Réglages utiles au classement ; tout champ absent prend sa valeur par défaut. */
export type RoundRobinStandingsSettings = Partial<
  Pick<RoundRobinSettings, "points" | "tiebreakers">
>;

export interface RoundRobinStandingRow {
  /** Rang : des ex æquo parfaits partagent le même rang (1, 2, 2, 4). */
  rank: number;
  participant: Participant;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  gamesFor: number;
  gamesAgainst: number;
  gameDifference: number;
  points: number;
  /** Vrai si l'égalité subsiste après tous les critères de départage. */
  exAequo: boolean;
  /** Disqualifié (#45) : classé dernier, exclu des qualifiés. Absent sinon. */
  disqualified?: true;
}

export interface RoundRobinStandings {
  rows: RoundRobinStandingRow[];
  /**
   * Victoires d'office dues à une disqualification (CONSERVER), en [vainqueur, disqualifié] ;
   * présent seulement si l'option `disqualified` est fournie.
   */
  walkovers?: [string, string][];
  playedMatches: number;
  totalMatches: number;
  /** Vrai quand tous les matchs de la poule ont un résultat. */
  complete: boolean;
}

export const DEFAULT_ROUND_ROBIN_POINTS = { win: 3, draw: 1, loss: 0 } as const;
export const DEFAULT_ROUND_ROBIN_TIEBREAKERS: readonly Tiebreaker[] = [
  "head_to_head",
  "game_difference",
];

const SUPPORTED_TIEBREAKERS: ReadonlySet<Tiebreaker> = new Set(["head_to_head", "game_difference"]);

/** Clé non ordonnée d'une paire d'identifiants. */
const pairKey = (x: string, y: string): string => (x < y ? `${x}\u0000${y}` : `${y}\u0000${x}`);

/**
 * Vérifie identifiants et têtes de série uniques, puis renvoie une copie dans l'ordre de seed
 * effectif : d'abord les participants avec un seed manuel (croissant), puis les autres
 * (seed null) dans l'ordre d'entrée. Même règle que l'élimination simple.
 */
function sortedUnique(participants: readonly Participant[]): Participant[] {
  const ids = new Set<string>();
  const seeds = new Set<number>();
  for (const p of participants) {
    if (ids.has(p.id)) {
      throw new Error(`Identifiant de participant en double : ${p.id}.`);
    }
    ids.add(p.id);
    if (p.seed === null) continue;
    if (!Number.isInteger(p.seed) || p.seed < 1) {
      throw new RangeError(
        `La tête de série de « ${p.id} » doit être un entier ≥ 1 (reçu : ${p.seed}).`,
      );
    }
    if (seeds.has(p.seed)) {
      throw new Error(
        `Chaque participant doit avoir une tête de série unique (doublon : ${p.seed}).`,
      );
    }
    seeds.add(p.seed);
  }
  const seeded = participants
    .filter((p) => p.seed !== null)
    .sort((x, y) => (x.seed ?? 0) - (y.seed ?? 0));
  const unseeded = participants.filter((p) => p.seed === null);
  return [...seeded, ...unseeded];
}

/**
 * Répartit les participants dans `groupCount` poules en serpentin, par tête de série :
 * avec 3 poules, les têtes 1, 2, 3 vont dans A, B, C, puis 4, 5, 6 dans C, B, A, etc.
 * Les tailles des poules diffèrent d'au plus 1. Chaque poule est triée par tête de série.
 */
export function buildGroups(
  participants: readonly Participant[],
  groupCount: number,
): Participant[][] {
  if (!Number.isInteger(groupCount) || groupCount < 1) {
    throw new RangeError(
      `Le nombre de poules doit être un entier supérieur ou égal à 1 (reçu : ${groupCount}).`,
    );
  }
  const sorted = sortedUnique(participants);
  if (Math.floor(sorted.length / groupCount) < 2) {
    throw new RangeError(
      `Il faut au moins 2 participants par poule : ${sorted.length} participant(s) pour ${groupCount} poule(s).`,
    );
  }

  const groups: Participant[][] = Array.from({ length: groupCount }, () => []);
  sorted.forEach((participant, i) => {
    const line = Math.floor(i / groupCount);
    const column = i % groupCount;
    const target = line % 2 === 0 ? column : groupCount - 1 - column;
    groups[target]!.push(participant);
  });
  return groups;
}

/**
 * Calendrier d'une poule par la méthode du cercle : chaque paire se rencontre exactement une fois.
 * Poule paire : n − 1 tours, tout le monde joue à chaque tour.
 * Poule impaire : n tours, un participant au repos par tour (indiqué dans `bye`).
 */
export function buildSchedule(groupParticipants: readonly Participant[]): RoundRobinRound[] {
  const sorted = sortedUnique(groupParticipants);
  if (sorted.length < 2) {
    throw new RangeError("Il faut au moins 2 participants dans une poule.");
  }
  // Rang dans l'ordre de seed effectif (0 = meilleure tête de série), seed null compris.
  const rank = new Map(sorted.map((p, i) => [p.id, i]));

  // Un emplacement vide (null) complète une poule impaire : l'adversaire du vide est au repos.
  const circle: (Participant | null)[] = sorted.length % 2 === 0 ? [...sorted] : [...sorted, null];
  const size = circle.length;
  const rounds: RoundRobinRound[] = [];

  for (let r = 0; r < size - 1; r++) {
    const matches: RoundRobinMatch[] = [];
    let bye: Participant | null = null;
    for (let i = 0; i < size / 2; i++) {
      const x = circle[i]!;
      const y = circle[size - 1 - i]!;
      if (x === null || y === null) {
        bye = x ?? y;
        continue;
      }
      const [a, b] = rank.get(x.id)! < rank.get(y.id)! ? [x, y] : [y, x];
      matches.push({ round: r + 1, number: matches.length + 1, a, b });
    }
    rounds.push({ round: r + 1, matches, bye });
    // Rotation : le premier reste fixe, le dernier passe en deuxième position.
    circle.splice(1, 0, circle.pop()!);
  }
  return rounds;
}

interface Tally {
  wins: number;
  draws: number;
  losses: number;
  gamesFor: number;
  gamesAgainst: number;
}

const emptyTally = (): Tally => ({ wins: 0, draws: 0, losses: 0, gamesFor: 0, gamesAgainst: 0 });

/**
 * Ajoute un résultat au bilan de `self` : forfait et double forfait comptent une victoire ou
 * une défaite sans aucune manche (#45) ; un match joué compte ses manches.
 */
function addOutcome(tally: Tally, result: RoundRobinResult, self: string): void {
  if (result.outcome === "double_forfeit") {
    tally.losses++;
    return;
  }
  if (result.outcome === "forfeit") {
    if (result.forfeitingId === self) tally.losses++;
    else tally.wins++;
    return;
  }
  const mine = result.participants[0] === self ? 0 : 1;
  addResult(tally, result.scores[mine]!, result.scores[1 - mine]!);
}

function addResult(tally: Tally, own: number, other: number): void {
  if (own > other) tally.wins++;
  else if (own < other) tally.losses++;
  else tally.draws++;
  tally.gamesFor += own;
  tally.gamesAgainst += other;
}

/** Vérifie les résultats d'une poule ; lève une erreur en français au premier problème. */
function validateResults(ids: ReadonlySet<string>, results: readonly RoundRobinResult[]): void {
  const seen = new Set<string>();
  for (const { participants, scores, outcome, forfeitingId } of results) {
    const [x, y] = participants;
    if (x === y || !ids.has(x) || !ids.has(y)) {
      throw new Error(`Le résultat ${x} contre ${y} ne correspond à aucune paire de la poule.`);
    }
    const key = pairKey(x, y);
    if (seen.has(key)) {
      throw new Error(`Deux résultats pour la même paire : ${x} contre ${y}.`);
    }
    seen.add(key);
    if (outcome !== undefined && outcome !== "forfeit" && outcome !== "double_forfeit") {
      throw new Error(`Nature de résultat inconnue pour ${x} contre ${y} : ${String(outcome)}.`);
    }
    if (outcome === "forfeit" && forfeitingId !== x && forfeitingId !== y) {
      throw new Error(`Forfait ${x} contre ${y} : l'équipe forfait doit être l'une des deux.`);
    }
    for (const score of scores) {
      if (!Number.isInteger(score) || score < 0) {
        throw new RangeError(
          `Les scores doivent être des entiers positifs ou nuls (reçu : ${score} pour ${x} contre ${y}).`,
        );
      }
    }
  }
}

/** Points d'un bilan, calculés depuis les compteurs : le résultat ne dépend pas de l'ordre des matchs. */
const pointsOf = (t: Tally, p: RoundRobinSettings["points"]): number =>
  t.wins * p.win + t.draws * p.draw + t.losses * p.loss;

/**
 * Découpe `ids` en sous-groupes de clé égale, triés par clé décroissante (comparaison
 * lexicographique des tableaux de nombres). L'ordre interne d'un sous-groupe est conservé.
 */
function splitByKey(ids: readonly string[], key: (id: string) => number[]): string[][] {
  const keyed = ids.map((id) => ({ id, k: key(id) }));
  const compare = (x: number[], y: number[]): number => {
    for (let i = 0; i < x.length; i++) {
      const d = (y[i] ?? 0) - (x[i] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  };
  const ordered = [...keyed].sort((x, y) => compare(x.k, y.k));
  const tiers: string[][] = [];
  let previous: number[] | null = null;
  for (const { id, k } of ordered) {
    if (previous !== null && compare(previous, k) === 0) tiers[tiers.length - 1]!.push(id);
    else tiers.push([id]);
    previous = k;
  }
  return tiers;
}

/**
 * Classement d'une poule, recalculé depuis la liste complète des résultats (éventuellement
 * partielle : le classement porte alors sur les matchs joués, et `complete` vaut false).
 *
 * Départage, dans l'ordre :
 * 1. Tri par points.
 * 2. Pour chaque groupe d'ex æquo, application des critères dans l'ordre configuré :
 *    - `head_to_head` : mini-classement limité aux matchs joués entre les ex æquo
 *      (points, puis différence de manches dans ces seuls matchs) ;
 *    - `game_difference` : différence de manches sur tous les matchs de la poule.
 *    Dès qu'un critère sépare le groupe, on recommence depuis le premier critère sur chaque
 *    sous-groupe encore à égalité.
 * 3. Égalité parfaite après tous les critères : même rang, `exAequo` vrai, ordre des têtes de série.
 */
export function computeStandings(
  group: readonly Participant[],
  inputResults: readonly RoundRobinResult[],
  settings: RoundRobinStandingsSettings = {},
  options: RoundRobinOptions = {},
): RoundRobinStandings {
  const sorted = sortedUnique(group);
  if (sorted.length < 2) {
    throw new RangeError("Il faut au moins 2 participants dans une poule.");
  }
  const points = settings.points ?? DEFAULT_ROUND_ROBIN_POINTS;
  for (const [label, value] of [
    ["victoire", points.win],
    ["nul", points.draw],
    ["défaite", points.loss],
  ] as const) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`Les points de ${label} doivent être un nombre (reçu : ${value}).`);
    }
  }
  const tiebreakers = settings.tiebreakers ?? DEFAULT_ROUND_ROBIN_TIEBREAKERS;
  for (const criterion of tiebreakers) {
    if (!SUPPORTED_TIEBREAKERS.has(criterion)) {
      throw new Error(`Critère de départage non pris en charge par les poules : ${criterion}.`);
    }
  }

  const ids = new Set(sorted.map((p) => p.id));
  validateResults(ids, inputResults);

  // Disqualifications (#45) : matchs annulés (ANNULER) retirés, victoires d'office (CONSERVER)
  const dq = options.disqualified ?? new Map<string, DisqualificationPolicy>();
  const voided = (x: string, y: string) => dq.get(x) === "void" || dq.get(y) === "void";
  const results: RoundRobinResult[] = inputResults.filter(
    (r) => !voided(r.participants[0], r.participants[1]),
  );
  const walkovers: [string, string][] = [];
  const decided = new Set(inputResults.map((r) => pairKey(r.participants[0], r.participants[1])));
  let totalMatches = 0;
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const x = sorted[i]!.id;
      const y = sorted[j]!.id;
      if (voided(x, y)) continue;
      totalMatches++;
      if (decided.has(pairKey(x, y)) || (!dq.has(x) && !dq.has(y))) continue;
      if (dq.has(x) && dq.has(y)) {
        results.push({ participants: [x, y], scores: [0, 0], outcome: "double_forfeit" });
      } else {
        const out = dq.has(x) ? x : y;
        walkovers.push([out === x ? y : x, out]);
        results.push({
          participants: [x, y],
          scores: [0, 0],
          outcome: "forfeit",
          forfeitingId: out,
        });
      }
    }
  }

  const tallies = new Map(sorted.map((p) => [p.id, emptyTally()]));
  for (const result of results) {
    addOutcome(tallies.get(result.participants[0])!, result, result.participants[0]);
    addOutcome(tallies.get(result.participants[1])!, result, result.participants[1]);
  }
  const tallyOf = (id: string): Tally => tallies.get(id)!;

  /** Mini-classement limité aux matchs joués entre les membres de `tied`. */
  const headToHead = (tied: readonly string[]): Map<string, Tally> => {
    const members = new Set(tied);
    const mini = new Map(tied.map((id) => [id, emptyTally()]));
    for (const result of results) {
      const [x, y] = result.participants;
      if (members.has(x) && members.has(y)) {
        addOutcome(mini.get(x)!, result, x);
        addOutcome(mini.get(y)!, result, y);
      }
    }
    return mini;
  };

  const criterionKey = (
    criterion: Tiebreaker,
    tied: readonly string[],
  ): ((id: string) => number[]) => {
    if (criterion === "head_to_head") {
      const mini = headToHead(tied);
      return (id) => {
        const t = mini.get(id)!;
        return [pointsOf(t, points), t.gamesFor - t.gamesAgainst];
      };
    }
    return (id) => [tallyOf(id).gamesFor - tallyOf(id).gamesAgainst];
  };

  /** Départage un groupe d'ex æquo ; renvoie des sous-groupes ordonnés (taille > 1 = égalité parfaite). */
  const breakTie = (tied: string[]): string[][] => {
    for (const criterion of tiebreakers) {
      const tiers = splitByKey(tied, criterionKey(criterion, tied));
      if (tiers.length > 1) {
        return tiers.flatMap((tier) => (tier.length > 1 ? breakTie(tier) : [tier]));
      }
    }
    return [tied];
  };

  // `sorted` est par tête de série et les tris sont stables : l'ordre final des ex æquo suit le seed.
  // Disqualifiés : hors du classement sportif, classés derniers dans l'ordre des têtes de série
  const tiers = splitByKey(
    sorted.map((p) => p.id).filter((id) => !dq.has(id)),
    (id) => [pointsOf(tallyOf(id), points)],
  ).flatMap((tier) => (tier.length > 1 ? breakTie(tier) : [tier]));
  const last = sorted.map((p) => p.id).filter((id) => dq.has(id));

  const byId = new Map(sorted.map((p) => [p.id, p]));
  const rows: RoundRobinStandingRow[] = [];
  for (const tier of tiers) {
    const rank = rows.length + 1;
    for (const id of tier) {
      const t = tallyOf(id);
      rows.push({
        rank,
        participant: byId.get(id)!,
        played: t.wins + t.draws + t.losses,
        wins: t.wins,
        draws: t.draws,
        losses: t.losses,
        gamesFor: t.gamesFor,
        gamesAgainst: t.gamesAgainst,
        gameDifference: t.gamesFor - t.gamesAgainst,
        points: pointsOf(t, points),
        exAequo: tier.length > 1,
      });
    }
  }
  for (const id of last) {
    const t = tallyOf(id);
    rows.push({
      rank: rows.length + 1,
      participant: byId.get(id)!,
      played: t.wins + t.draws + t.losses,
      wins: t.wins,
      draws: t.draws,
      losses: t.losses,
      gamesFor: t.gamesFor,
      gamesAgainst: t.gamesAgainst,
      gameDifference: t.gamesFor - t.gamesAgainst,
      points: pointsOf(t, points),
      exAequo: false,
      disqualified: true,
    });
  }

  return {
    rows,
    ...(options.disqualified ? { walkovers } : {}),
    playedMatches: results.length,
    totalMatches,
    complete: results.length === totalMatches,
  };
}
