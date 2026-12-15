import type {
  GroupRankRef,
  PlacementRef,
  PlacementRule,
  QualificationRule,
  QualificationStatus,
  QualificationTie,
  QualificationTiebreak,
  QualificationWarning,
  QualifiedTeam,
} from "@lislestart/shared";
import { sortRows, type RankedRow, type SourceRanking } from "./final-standings.js";
import { bracketSize, seedOrder } from "./seeding.js";

/**
 * Qualifications entre étapes et seeding (#43). Fonctions pures et déterministes : aucun aléa,
 * aucune date. Voir docs/tournament-formats.md, section « Qualifications et seeding ».
 *
 * Chaîne complète : classement final de la phase source (`final-standings.ts`) → sélection des
 * qualifiés (`computeQualification`) → placement dans l'arbre → têtes de série. Le placement est
 * traduit en têtes de série grâce à `seedOrder` : la position p de l'arbre reçoit le seed
 * `seedOrder(S)[p]`, donc `buildBracket` (#33) et `buildDoubleBracket` (#34) reproduisent
 * exactement le placement voulu sans être modifiés.
 */

export type QualificationIssueCode =
  | "invalid_count"
  | "unknown_group"
  | "rank_out_of_range"
  | "duplicate_ref"
  | "best_of_rank_conflict"
  | "pair_count"
  | "duplicate_team"
  | "missing_qualifier"
  | "not_qualified_ref"
  | "bye_misplaced"
  | "bye_count";

/** Erreur de règle, avec le chemin du champ fautif (relatif au réglage de qualification). */
export interface QualificationIssue {
  code: QualificationIssueCode;
  path: (string | number)[];
  message: string;
}

/** Règle inapplicable au classement de la phase source. */
export class QualificationError extends Error {
  constructor(readonly issues: QualificationIssue[]) {
    super(issues.map((i) => i.message).join(" "));
    this.name = "QualificationError";
  }
}

/** Forme du classement source : poules (ou lobbies) et leur taille. */
export interface RankingShape {
  groups: readonly { id: string; size: number }[];
}

export interface QualificationInput {
  rule: QualificationRule;
  placement: PlacementRule;
  tiebreaks?: readonly QualificationTiebreak[];
}

/** Placement final dans l'arbre de la phase cible. */
export interface BracketPlacement {
  /** Nombre de places de l'arbre (puissance de 2). */
  size: number;
  /** Positions de l'arbre de haut en bas ; null = exempt. */
  positions: (string | null)[];
  /** Têtes de série, de 1 à n : à passer telles quelles à `buildBracket`. */
  seeds: { participantId: string; seed: number }[];
}

export interface QualificationOutcome {
  status: QualificationStatus;
  /** Qualifiés certains, dans l'ordre des têtes de série (ordre de classement si bloqué). */
  qualifiers: QualifiedTeam[];
  /** null tant qu'une égalité bloque ou que la source n'a pas de classement. */
  placement: BracketPlacement | null;
  ties: QualificationTie[];
  warnings: QualificationWarning[];
}

const ordinal = (n: number): string => (n === 1 ? "1er" : `${n}e`);

const refLabel = (ref: PlacementRef): string =>
  ref === "bye"
    ? "exempt"
    : "group" in ref
      ? `${ordinal(ref.rank)} de ${ref.group}`
      : `meilleur ${ordinal(ref.bestOfRank)} n° ${ref.index}`;

/** Nombre de qualifiés d'une règle pour une forme de classement donnée. */
export function qualifierCount(rule: QualificationRule, shape: RankingShape): number {
  const extra = "bestOfRank" in rule && rule.bestOfRank ? rule.bestOfRank.count : 0;
  if (rule.kind === "top_per_group") return rule.perGroup * shape.groups.length + extra;
  if (rule.kind === "top_overall") return rule.count;
  return rule.refs.length + extra;
}

/** Matchs du premier tour (index à partir de 0) qui contiennent un exempt, pour n qualifiés. */
export function byeMatches(n: number): number[] {
  const size = bracketSize(n);
  const order = seedOrder(size);
  const out: number[] = [];
  for (let m = 0; m < size / 2; m++) {
    if (order[2 * m]! > n || order[2 * m + 1]! > n) out.push(m);
  }
  return out;
}

/**
 * Vérifie une règle contre la forme du classement source, sans les résultats : poules, rangs,
 * doublons, nombre de paires et exempts. Renvoie toutes les erreurs (liste vide : valide).
 */
export function validateQualification(
  input: QualificationInput,
  shape: RankingShape,
): QualificationIssue[] {
  const issues: QualificationIssue[] = [];
  const add = (code: QualificationIssueCode, path: (string | number)[], message: string) =>
    issues.push({ code, path, message });
  const sizeOf = new Map(shape.groups.map((g) => [g.id, g.size]));
  const total = shape.groups.reduce((sum, g) => sum + g.size, 0);
  const groupList = shape.groups.map((g) => g.id).join(", ");
  const { rule, placement } = input;

  const checkBestOf = (bestOf: { rank: number; count: number }, minRank: number) => {
    const eligible = shape.groups.filter((g) => g.size >= bestOf.rank).length;
    if (bestOf.rank <= minRank) {
      add(
        "best_of_rank_conflict",
        ["rule", "bestOfRank", "rank"],
        `Les meilleurs ${ordinal(bestOf.rank)}s sont déjà qualifiés directement : choisis un rang supérieur à ${minRank}.`,
      );
    } else if (bestOf.count > eligible) {
      add(
        "rank_out_of_range",
        ["rule", "bestOfRank", "count"],
        `Seules ${eligible} poule(s) ont un ${ordinal(bestOf.rank)} : impossible d'en qualifier ${bestOf.count}.`,
      );
    }
  };

  if (rule.kind === "top_per_group") {
    for (const g of shape.groups) {
      if (rule.perGroup > g.size) {
        add(
          "rank_out_of_range",
          ["rule", "perGroup"],
          `La poule ${g.id} n'a que ${g.size} équipe(s) : impossible d'en qualifier ${rule.perGroup}.`,
        );
      }
    }
    if (rule.bestOfRank) checkBestOf(rule.bestOfRank, rule.perGroup);
  } else if (rule.kind === "top_overall") {
    if (rule.count > total) {
      add(
        "invalid_count",
        ["rule", "count"],
        `La phase source compte ${total} équipe(s) : impossible d'en qualifier ${rule.count}.`,
      );
    }
  } else {
    const seen = new Set<string>();
    rule.refs.forEach((ref, i) => {
      const size = sizeOf.get(ref.group);
      if (size === undefined) {
        add(
          "unknown_group",
          ["rule", "refs", i, "group"],
          `La poule « ${ref.group} » n'existe pas (poules : ${groupList}).`,
        );
      } else if (ref.rank > size) {
        add(
          "rank_out_of_range",
          ["rule", "refs", i, "rank"],
          `La poule ${ref.group} n'a que ${size} équipe(s) : pas de ${ordinal(ref.rank)}.`,
        );
      }
      const key = `${ref.group}:${ref.rank}`;
      if (seen.has(key)) {
        add(
          "duplicate_ref",
          ["rule", "refs", i],
          `« ${refLabel(ref)} » figure deux fois dans les qualifiés.`,
        );
      }
      seen.add(key);
    });
    if (rule.bestOfRank) {
      checkBestOf(rule.bestOfRank, Math.max(0, ...rule.refs.map((r) => r.rank)));
    }
  }

  const count = qualifierCount(rule, shape);
  if (count < 2) {
    add("invalid_count", ["rule"], `Il faut au moins 2 qualifiés (règle actuelle : ${count}).`);
  }

  if (placement.kind === "explicit_pairs" && count >= 2) {
    const size = bracketSize(count);
    if (placement.pairs.length !== size / 2) {
      add(
        "pair_count",
        ["placement", "pairs"],
        `${count} qualifiés donnent un arbre de ${size} places : il faut ${size / 2} paires (reçu : ${placement.pairs.length}).`,
      );
    } else {
      const expectedByes = new Set(byeMatches(count));
      const seen = new Set<string>();
      placement.pairs.forEach((pair, m) => {
        const byes = pair.filter((r) => r === "bye").length;
        if (byes === 2) {
          add("bye_count", ["placement", "pairs", m], `Le match ${m + 1} n'a que des exempts.`);
        } else if (byes === 1 && !expectedByes.has(m)) {
          add(
            "bye_misplaced",
            ["placement", "pairs", m],
            `Le match ${m + 1} ne peut pas avoir d'exempt : avec ${count} qualifiés, les exempts vont aux matchs ${[
              ...expectedByes,
            ]
              .map((x) => x + 1)
              .join(", ")} (face aux têtes de série).`,
          );
        } else if (byes === 0 && expectedByes.has(m)) {
          add(
            "bye_misplaced",
            ["placement", "pairs", m],
            `Le match ${m + 1} doit avoir un exempt (« bye ») : il fait face à une tête de série.`,
          );
        }
        pair.forEach((ref, side) => {
          if (ref === "bye") return;
          const path = ["placement", "pairs", m, side];
          if ("group" in ref) {
            const sizeOfGroup = sizeOf.get(ref.group);
            if (sizeOfGroup === undefined) {
              add(
                "unknown_group",
                path,
                `La poule « ${ref.group} » n'existe pas (poules : ${groupList}).`,
              );
              return;
            }
            const qualified =
              rule.kind === "top_per_group"
                ? ref.rank <= rule.perGroup
                : rule.kind === "explicit"
                  ? rule.refs.some((r) => r.group === ref.group && r.rank === ref.rank)
                  : shape.groups.length > 1 || ref.rank <= rule.count;
            if (!qualified) {
              add(
                "not_qualified_ref",
                path,
                `« ${refLabel(ref)} » n'est pas qualifié par la règle.`,
              );
              return;
            }
          } else {
            const bestOf = "bestOfRank" in rule ? rule.bestOfRank : undefined;
            if (
              !bestOf ||
              bestOf.rank !== ref.bestOfRank ||
              ref.index < 1 ||
              ref.index > bestOf.count
            ) {
              add(
                "not_qualified_ref",
                path,
                `« ${refLabel(ref)} » n'est pas qualifié par la règle.`,
              );
              return;
            }
          }
          const key = JSON.stringify(ref);
          if (seen.has(key)) {
            add("duplicate_team", path, `« ${refLabel(ref)} » est placé deux fois.`);
          }
          seen.add(key);
        });
      });
      // Couverture : chaque qualifié connu d'avance doit être placé.
      const required: PlacementRef[] = [];
      if (rule.kind === "top_per_group") {
        for (const g of shape.groups) {
          for (let r = 1; r <= rule.perGroup; r++) required.push({ group: g.id, rank: r });
        }
      } else if (rule.kind === "explicit") {
        required.push(...rule.refs.map((r) => ({ group: r.group, rank: r.rank })));
      } else if (shape.groups.length === 1) {
        for (let r = 1; r <= rule.count; r++)
          required.push({ group: shape.groups[0]!.id, rank: r });
      }
      if ("bestOfRank" in rule && rule.bestOfRank) {
        for (let i = 1; i <= rule.bestOfRank.count; i++) {
          required.push({ bestOfRank: rule.bestOfRank.rank, index: i });
        }
      }
      const missing = required.filter((r) => !seen.has(JSON.stringify(r)));
      if (missing.length > 0) {
        add(
          "missing_qualifier",
          ["placement", "pairs"],
          `Qualifié(s) absent(s) du croisement : ${missing.map(refLabel).join(", ")}.`,
        );
      }
    }
  }
  return issues;
}

/** Un qualifié (ou candidat), avec ce qu'il faut pour le classer et le placer. */
interface Candidate {
  row: RankedRow;
  group: string;
  groupIndex: number;
  /** Place dans la poule après départage (1 = premier). */
  position: number;
  /** Rang effectif : rang sportif, ou rang décidé par l'administrateur. */
  effRank: number;
  crossKey: number[];
  /** Rang parmi les meilleurs d'un rang (1 = le meilleur) ; null pour un qualifié direct. */
  bestIndex: number | null;
  /** La phase source n'a qu'un classement (suisse, élimination, poule unique). */
  single: boolean;
}

/** Statistiques communes, en moyenne par match : comparables entre poules de tailles différentes. */
const crossKeyOf = ({ stats }: RankedRow): number[] =>
  stats.played > 0
    ? [
        stats.points / stats.played,
        stats.gameDifference / stats.played,
        stats.gamesFor / stats.played,
      ]
    : [0, 0, 0];

const compareKeysDesc = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < a.length; i++) {
    const d = (b[i] ?? 0) - (a[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

const compareSeedId = (a: Candidate, b: Candidate): number => {
  const sa = a.row.seed ?? Number.POSITIVE_INFINITY;
  const sb = b.row.seed ?? Number.POSITIVE_INFINITY;
  if (sa !== sb) return sa - sb;
  const x = a.row.participantId;
  const y = b.row.participantId;
  return x < y ? -1 : x > y ? 1 : 0;
};

const setKey = (ids: readonly string[]): string => [...ids].sort().join("\u0000");

/** Candidats d'une poule, dans l'ordre de classement, décisions de l'administrateur appliquées. */
function orderGroup(
  rows: readonly RankedRow[],
  group: string,
  groupIndex: number,
  decisions: ReadonlyMap<string, readonly string[]>,
  single: boolean,
): Candidate[] {
  const sorted = sortRows(rows);
  const out: Candidate[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1]!.rank === sorted[i]!.rank) j++;
    let block = sorted.slice(i, j + 1);
    const decision =
      block.length > 1 ? decisions.get(setKey(block.map((r) => r.participantId))) : undefined;
    if (decision) {
      block = decision.map((id) => block.find((r) => r.participantId === id)!);
    }
    block.forEach((row, k) => {
      out.push({
        row,
        group,
        groupIndex,
        position: i + k + 1,
        effRank: decision ? row.rank + k : row.rank,
        crossKey: crossKeyOf(row),
        bestIndex: null,
        single,
      });
    });
    i = j + 1;
  }
  return out;
}

const plural = (n: number, one: string, many: string) => (n > 1 ? many : one);

function tieMessage(teams: number, places: number, group: string | null): string {
  const where = group === null ? "entre les poules" : `dans la poule ${group}`;
  return (
    `${teams} équipes sont à égalité ${where} pour ${places} ${plural(places, "place", "places")} ` +
    "qualificative(s), et aucune règle écrite ne les départage : un administrateur doit trancher " +
    "(champ « tiebreaks » de la règle de qualification)."
  );
}

/**
 * Égalités d'une poule à cheval sur une limite. `category(position)` : 0 qualifié direct,
 * 1 candidat (meilleurs d'un rang), 2 non qualifié. Une égalité n'est bloquante que si ses
 * membres ne sont pas tous dans la même catégorie.
 */
function groupTies(
  candidates: readonly Candidate[],
  category: (position: number) => number,
): QualificationTie[] {
  const ties: QualificationTie[] = [];
  const blocks = new Map<number, Candidate[]>();
  for (const c of candidates) {
    const list = blocks.get(c.effRank) ?? [];
    list.push(c);
    blocks.set(c.effRank, list);
  }
  for (const block of blocks.values()) {
    if (block.length < 2) continue;
    const categories = new Set(block.map((c) => category(c.position)));
    if (categories.size < 2) continue;
    const best = Math.min(...categories);
    const places = block.filter((c) => category(c.position) === best).length;
    ties.push({
      teams: [...block].sort(compareSeedId).map((c) => c.row.participantId),
      places,
      group: block[0]!.group,
      message: tieMessage(block.length, places, block[0]!.group),
    });
  }
  return ties;
}

/**
 * Coupe une liste triée de candidats après `count` éléments. `tied(a, b)` : égalité que les règles
 * écrites ne tranchent pas. Une décision de l'administrateur sur exactement l'ensemble à égalité
 * fixe leur ordre. Renvoie la liste (réordonnée si décision) et l'égalité éventuelle.
 */
function cut(
  sorted: Candidate[],
  count: number,
  tied: (a: Candidate, b: Candidate) => boolean,
  decisions: ReadonlyMap<string, readonly string[]>,
  group: string | null,
): { list: Candidate[]; tie: QualificationTie | null } {
  if (count <= 0 || count >= sorted.length) return { list: sorted, tie: null };
  if (!tied(sorted[count - 1]!, sorted[count]!)) return { list: sorted, tie: null };
  let lo = count - 1;
  let hi = count;
  while (lo > 0 && tied(sorted[lo - 1]!, sorted[lo]!)) lo--;
  while (hi + 1 < sorted.length && tied(sorted[hi]!, sorted[hi + 1]!)) hi++;
  const block = sorted.slice(lo, hi + 1);
  const decision = decisions.get(setKey(block.map((c) => c.row.participantId)));
  if (decision) {
    const reordered = decision.map((id) => block.find((c) => c.row.participantId === id)!);
    return { list: [...sorted.slice(0, lo), ...reordered, ...sorted.slice(hi + 1)], tie: null };
  }
  const places = count - lo;
  return {
    list: sorted,
    tie: {
      teams: [...block].sort(compareSeedId).map((c) => c.row.participantId),
      places,
      group,
      message: tieMessage(block.length, places, group),
    },
  };
}

/** Tour (à partir de 1) où deux positions de l'arbre peuvent se rencontrer au plus tôt. */
const meetingRound = (p: number, q: number): number => 32 - Math.clz32(p ^ q);

const bitReverse = (value: number, bits: number): number => {
  let out = 0;
  for (let i = 0; i < bits; i++) if (value & (1 << i)) out |= 1 << (bits - 1 - i);
  return out;
};

interface Placed {
  id: string;
  groupIndex: number;
  seed: number;
}

/** Score d'un placement : (tour de rencontre le plus précoce ↑, nombre à ce tour ↓, somme ↑). */
type Score = [number, number, number];

function score(placed: readonly Placed[], posOf: (seed: number) => number): Score {
  let min = Number.POSITIVE_INFINITY;
  let atMin = 0;
  let sum = 0;
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i]!;
      const b = placed[j]!;
      if (a.groupIndex !== b.groupIndex) continue;
      const r = meetingRound(posOf(a.seed), posOf(b.seed));
      sum += r;
      if (r < min) {
        min = r;
        atMin = 1;
      } else if (r === min) atMin++;
    }
  }
  return [min, atMin, sum];
}

const better = (a: Score, b: Score): boolean =>
  a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] > b[2];

function* permutations<T>(items: readonly T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield [...items];
    return;
  }
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) yield [items[i]!, ...perm];
  }
}

/** Au-delà, la recherche exhaustive d'un niveau (n! placements) laisse place au glouton. */
const EXHAUSTIVE_TIER = 8;

/**
 * Croisement automatique. Les qualifiés sont pris par niveau (tous les 1ers, puis les 2es…, puis
 * les meilleurs d'un rang) ; chaque niveau prend les têtes de série suivantes, donc les 1ers ont
 * les meilleures et les exempts. Dans un niveau :
 * 1. placement classique : les 1ers en ordre « bits inversés » (A et C en haut, B et D en bas),
 *    puis chaque suivant au plus loin de sa poule, de préférence face à la poule associée
 *    (A↔B, C↔D) ;
 * 2. recherche exhaustive des affectations du niveau : une autre n'est retenue que si elle est
 *    strictement meilleure (rencontre d'une même poule plus tardive).
 */
function crossPlacement(
  tiers: readonly Candidate[][],
  n: number,
  groupCount: number,
): { seeds: Map<string, number>; warnings: QualificationWarning[] } {
  const size = bracketSize(n);
  const order = seedOrder(size);
  const posOfSeed = new Map(order.map((s, p) => [s, p]));
  const posOf = (seed: number) => posOfSeed.get(seed)!;
  const warnings: QualificationWarning[] = [];
  const placed: Placed[] = [];
  let nextSeed = 1;

  tiers.forEach((tier, tierIndex) => {
    const seeds = tier.map((_, i) => nextSeed + i);
    nextSeed += tier.length;
    const members = [...tier].sort((a, b) => a.groupIndex - b.groupIndex);
    let assignment: number[]; // seed de chaque membre, même ordre que `members`

    if (tierIndex === 0) {
      const slots = [...seeds].sort((a, b) => posOf(a) - posOf(b));
      const bits = Math.ceil(Math.log2(Math.max(1, bracketSize(Math.max(2, members.length)))));
      const sequence = Array.from({ length: 2 ** bits }, (_, j) => bitReverse(j, bits)).filter(
        (g) => g < members.length,
      );
      assignment = new Array<number>(members.length);
      sequence.forEach((memberIndex, slotIndex) => {
        assignment[memberIndex] = slots[slotIndex]!;
      });
    } else {
      const free = new Set(seeds);
      const local: Placed[] = [];
      assignment = members.map((member) => {
        let bestSeed = -1;
        let bestKey: [number, number, number] = [-1, -1, 0];
        for (const seed of [...free].sort((a, b) => a - b)) {
          const mates = [...placed, ...local].filter((p) => p.groupIndex === member.groupIndex);
          const meet = Math.min(
            Number.POSITIVE_INFINITY,
            ...mates.map((m) => meetingRound(posOf(seed), posOf(m.seed))),
          );
          const opponentSeed = order[posOf(seed) ^ 1]!;
          const opponent = [...placed, ...local].find((p) => p.seed === opponentSeed);
          const partner = member.groupIndex ^ 1;
          const partnerBonus =
            opponent !== undefined && partner < groupCount && opponent.groupIndex === partner
              ? 1
              : 0;
          const key: [number, number, number] = [meet, partnerBonus, -seed];
          if (
            key[0] > bestKey[0] ||
            (key[0] === bestKey[0] &&
              (key[1] > bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))
          ) {
            bestKey = key;
            bestSeed = seed;
          }
        }
        free.delete(bestSeed);
        local.push({ id: member.row.participantId, groupIndex: member.groupIndex, seed: bestSeed });
        return bestSeed;
      });
    }

    const withAssignment = (a: readonly number[]): Placed[] => [
      ...placed,
      ...members.map((m, i) => ({
        id: m.row.participantId,
        groupIndex: m.groupIndex,
        seed: a[i]!,
      })),
    ];
    let bestScore = score(withAssignment(assignment), posOf);
    if (members.length <= EXHAUSTIVE_TIER) {
      for (const perm of permutations(seeds)) {
        const s = score(withAssignment(perm), posOf);
        if (better(s, bestScore)) {
          bestScore = s;
          assignment = perm;
        }
      }
    } else {
      warnings.push({
        code: "large_group_count",
        message: `Plus de ${EXHAUSTIVE_TIER} poules : le croisement des ${ordinal(tierIndex + 1)}s est calculé par une méthode gloutonne, sans garantie d'optimalité.`,
      });
    }
    placed.push(...withAssignment(assignment).slice(placed.length));
  });

  return { seeds: new Map(placed.map((p) => [p.id, p.seed])), warnings };
}

/** Avertissements sur les rencontres précoces entre équipes d'une même poule. */
function sameGroupWarnings(
  qualifiers: readonly Candidate[],
  seedOf: ReadonlyMap<string, number>,
  n: number,
): QualificationWarning[] {
  const size = bracketSize(n);
  const rounds = Math.log2(size);
  const posOfSeed = new Map(seedOrder(size).map((s, p) => [s, p]));
  const byGroup = new Map<string, Candidate[]>();
  for (const q of qualifiers) {
    const list = byGroup.get(q.group) ?? [];
    list.push(q);
    byGroup.set(q.group, list);
  }
  const warnings: QualificationWarning[] = [];
  for (const [group, members] of byGroup) {
    if (members.length < 2) continue;
    const ideal = rounds - Math.ceil(Math.log2(members.length)) + 1;
    let earliest: { round: number; a: Candidate; b: Candidate } | null = null;
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i]!;
        const b = members[j]!;
        const round = meetingRound(
          posOfSeed.get(seedOf.get(a.row.participantId)!)!,
          posOfSeed.get(seedOf.get(b.row.participantId)!)!,
        );
        if (!earliest || round < earliest.round) earliest = { round, a, b };
      }
    }
    if (!earliest || earliest.round >= ideal) continue;
    const pair = `${originLabel(earliest.a)} et ${originLabel(earliest.b)}`;
    warnings.push(
      earliest.round === 1
        ? {
            code: "same_group_first_round",
            message: `Impossible d'éviter une rencontre de la poule ${group} au premier tour : ${pair} s'affrontent d'entrée.`,
          }
        : {
            code: "same_group_early",
            message: `${pair} (poule ${group}) peuvent se rencontrer dès le tour ${earliest.round} sur ${rounds} : le placement ne permet pas mieux.`,
          },
    );
  }
  return warnings;
}

/** « du groupe A » quand la source a plusieurs poules, « du classement » sinon. */
const placeOf = (c: Candidate): string =>
  c.single ? `${ordinal(c.position)} du classement` : `${ordinal(c.position)} du groupe ${c.group}`;

function originLabel(c: Candidate): string {
  if (c.bestIndex !== null) return `meilleur ${ordinal(c.position)} n° ${c.bestIndex}`;
  return placeOf(c);
}

/** Têtes de série 1..n (dans l'ordre donné) → placement standard de `buildBracket`. */
export function placementFromOrder(order: readonly string[]): BracketPlacement {
  const size = bracketSize(Math.max(2, order.length));
  return {
    size,
    positions: seedOrder(size).map((seed) => order[seed - 1] ?? null),
    seeds: order.map((participantId, i) => ({ participantId, seed: i + 1 })),
  };
}

function placementFromSeeds(seedOf: ReadonlyMap<string, number>): BracketPlacement {
  const order = [...seedOf.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  return placementFromOrder(order);
}

const toQualified = (c: Candidate, seed: number | null): QualifiedTeam => ({
  teamId: c.row.participantId,
  origin: {
    group: c.group,
    rank: c.position,
    bestOfRankIndex: c.bestIndex,
    label:
      c.bestIndex !== null
        ? `meilleur ${ordinal(c.position)} n° ${c.bestIndex} (${placeOf(c)})`
        : placeOf(c),
  },
  seed,
});

/**
 * Qualifiés d'une phase source, leur origine, leur placement dans l'arbre de la phase cible et
 * les avertissements.
 *
 * Égalité à la limite de qualification (aucune règle écrite ne départage) : statut
 * `manual_decision_required`, avec les équipes concernées ; jamais de départage par la tête de
 * série ou l'identifiant. Une égalité sans effet sur la qualification ne bloque rien : l'ordre
 * entre qualifiés suit alors les statistiques, puis la tête de série, puis l'identifiant.
 *
 * @throws QualificationError si la règle ne s'applique pas à ce classement.
 */
export function computeQualification(
  ranking: SourceRanking,
  input: QualificationInput,
): QualificationOutcome {
  const shape: RankingShape = {
    groups: ranking.groups.map((g) => ({ id: g.id, size: g.rows.length })),
  };
  const warnings: QualificationWarning[] = [];
  if (!ranking.complete) {
    warnings.push({
      code: "source_incomplete",
      message: ranking.provisional
        ? "La phase source n'est pas terminée : qualifiés provisoires, d'après les matchs joués."
        : "La phase source n'est pas terminée : les qualifiés ne sont pas encore connus.",
    });
  }
  if (!ranking.complete && !ranking.provisional) {
    return { status: "incomplete", qualifiers: [], placement: null, ties: [], warnings };
  }
  const issues = validateQualification(input, shape);
  if (issues.length > 0) throw new QualificationError(issues);

  const { rule, placement } = input;
  const decisions = new Map(
    (input.tiebreaks ?? []).map((t) => [setKey(t.teams), t.teams] as const),
  );
  const single = ranking.groups.length === 1;
  const groups = ranking.groups.map((g, index) =>
    orderGroup(g.rows, g.id, index, decisions, single),
  );
  const ties: QualificationTie[] = [];
  const addTie = (tie: QualificationTie | null) => {
    if (tie && !ties.some((t) => setKey(t.teams) === setKey(tie.teams))) ties.push(tie);
  };
  const bestOf = "bestOfRank" in rule ? rule.bestOfRank : undefined;
  const sizes = new Set(shape.groups.map((g) => g.size));
  const multi = groups.length > 1;
  if (multi && sizes.size > 1 && (bestOf || rule.kind === "top_overall")) {
    warnings.push({
      code: "groups_unequal_size",
      message: `Les poules n'ont pas la même taille (${shape.groups
        .map((g) => `${g.id} : ${g.size}`)
        .join(
          ", ",
        )}) : la comparaison entre poules se fait sur des moyennes par match (points, différence, manches gagnées).`,
    });
  }

  let direct: Candidate[] = [];
  if (rule.kind === "top_overall" && multi) {
    const all = groups
      .flat()
      .sort(
        (a, b) =>
          a.effRank - b.effRank || compareKeysDesc(a.crossKey, b.crossKey) || compareSeedId(a, b),
      );
    const tied = (a: Candidate, b: Candidate) =>
      a.effRank === b.effRank &&
      (a.group === b.group || compareKeysDesc(a.crossKey, b.crossKey) === 0);
    const { list, tie } = cut(all, rule.count, tied, decisions, null);
    addTie(tie);
    direct = list.slice(0, rule.count);
  } else {
    const selected = groups.map((candidates, gi) => {
      const group = shape.groups[gi]!.id;
      const positions = new Set<number>();
      if (rule.kind === "top_per_group") for (let p = 1; p <= rule.perGroup; p++) positions.add(p);
      else if (rule.kind === "top_overall") for (let p = 1; p <= rule.count; p++) positions.add(p);
      else for (const r of rule.refs) if (r.group === group) positions.add(r.rank);
      return positions;
    });
    groups.forEach((candidates, gi) => {
      const category = (p: number) =>
        selected[gi]!.has(p) ? 0 : bestOf && p === bestOf.rank ? 1 : 2;
      for (const tie of groupTies(candidates, category)) addTie(tie);
      direct.push(...candidates.filter((c) => selected[gi]!.has(c.position)));
    });
  }

  let extras: Candidate[] = [];
  if (bestOf) {
    const pool = groups
      .flatMap((candidates) => candidates.filter((c) => c.position === bestOf.rank))
      .sort((a, b) => compareKeysDesc(a.crossKey, b.crossKey) || compareSeedId(a, b));
    const tied = (a: Candidate, b: Candidate) => compareKeysDesc(a.crossKey, b.crossKey) === 0;
    const { list, tie } = cut(pool, bestOf.count, tied, decisions, null);
    addTie(tie);
    extras = list.slice(0, bestOf.count).map((c, i) => ({ ...c, bestIndex: i + 1 }));
  }

  // Ordre de classement des qualifiés : rang, statistiques, seed, identifiant.
  const ranked = [...direct, ...extras].sort(
    (a, b) =>
      (a.bestIndex === null ? 0 : 1) - (b.bestIndex === null ? 0 : 1) ||
      a.position - b.position ||
      (a.bestIndex ?? 0) - (b.bestIndex ?? 0) ||
      compareKeysDesc(a.crossKey, b.crossKey) ||
      compareSeedId(a, b),
  );

  if (ties.length > 0) {
    const blocked = new Set(ties.flatMap((t) => t.teams));
    return {
      status: "manual_decision_required",
      qualifiers: ranked
        .filter((c) => !blocked.has(c.row.participantId))
        .map((c) => toQualified(c, null)),
      placement: null,
      ties,
      warnings,
    };
  }

  const n = ranked.length;
  let seedOf: Map<string, number>;
  if (placement.kind === "seeded") {
    seedOf = new Map(ranked.map((c, i) => [c.row.participantId, i + 1]));
  } else if (placement.kind === "cross_groups") {
    if (!multi) {
      warnings.push({
        code: "single_group_crossing",
        message:
          "La phase source n'a qu'un classement : le croisement revient à l'ordre des têtes de série.",
      });
      seedOf = new Map(ranked.map((c, i) => [c.row.participantId, i + 1]));
    } else {
      const tiers = new Map<number, Candidate[]>();
      for (const c of ranked) {
        const key = c.bestIndex === null ? c.position : Number.MAX_SAFE_INTEGER;
        const list = tiers.get(key) ?? [];
        list.push(c);
        tiers.set(key, list);
      }
      const ordered = [...tiers.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
      const result = crossPlacement(ordered, n, groups.length);
      seedOf = result.seeds;
      warnings.push(...result.warnings);
    }
  } else {
    seedOf = explicitSeeds(placement.pairs, ranked, n);
  }

  if (multi) warnings.push(...sameGroupWarnings(ranked, seedOf, n));
  const final = placementFromSeeds(seedOf);
  const byId = new Map(ranked.map((c) => [c.row.participantId, c]));
  return {
    status: ranking.complete ? "ready" : "incomplete",
    qualifiers: final.seeds.map((s) => toQualified(byId.get(s.participantId)!, s.seed)),
    placement: final,
    ties: [],
    warnings,
  };
}

/** Croisement explicite → têtes de série (la position p reçoit `seedOrder(S)[p]`). */
function explicitSeeds(
  pairs: readonly (readonly [PlacementRef, PlacementRef])[],
  qualifiers: readonly Candidate[],
  n: number,
): Map<string, number> {
  const size = bracketSize(n);
  const order = seedOrder(size);
  const find = (ref: PlacementRef): Candidate | undefined =>
    ref === "bye"
      ? undefined
      : "group" in ref
        ? qualifiers.find(
            (c) => c.bestIndex === null && c.group === ref.group && c.position === ref.rank,
          )
        : qualifiers.find((c) => c.bestIndex === ref.index && c.position === ref.bestOfRank);
  const issues: QualificationIssue[] = [];
  const seedOf = new Map<string, number>();
  pairs.forEach((pair, m) => {
    let refs = [...pair];
    // L'exempt occupe toujours la place de la tête de série la plus faible du match.
    if (pair[0] === "bye" || pair[1] === "bye") {
      const byeSide = order[2 * m]! > n ? 0 : 1;
      const other = pair[0] === "bye" ? pair[1] : pair[0];
      refs = byeSide === 0 ? ["bye", other] : [other, "bye"];
    }
    refs.forEach((ref, side) => {
      if (ref === "bye") return;
      const c = find(ref);
      if (!c) {
        issues.push({
          code: "not_qualified_ref",
          path: ["placement", "pairs", m, side],
          message: `« ${refLabel(ref)} » ne correspond à aucun qualifié.`,
        });
        return;
      }
      if (seedOf.has(c.row.participantId)) {
        issues.push({
          code: "duplicate_team",
          path: ["placement", "pairs", m, side],
          message: `« ${refLabel(ref)} » est placé deux fois.`,
        });
        return;
      }
      seedOf.set(c.row.participantId, order[2 * m + side]!);
    });
  });
  const missing = qualifiers.filter((c) => !seedOf.has(c.row.participantId));
  if (missing.length > 0) {
    issues.push({
      code: "missing_qualifier",
      path: ["placement", "pairs"],
      message: `Qualifié(s) absent(s) du croisement : ${missing.map(originLabel).join(", ")}.`,
    });
  }
  if (issues.length > 0) throw new QualificationError(issues);
  return seedOf;
}

/** Erreurs d'un seeding manuel. */
export type ManualSeedingIssueCode =
  "duplicate" | "unknown" | "foreign_tournament" | "not_qualified" | "missing";

export interface ManualSeedingIssue {
  code: ManualSeedingIssueCode;
  teamId: string;
  /** Position dans la liste ; null pour une équipe absente de la liste. */
  index: number | null;
  message: string;
}

export interface ManualSeedingContext {
  /** Équipes attendues : les qualifiés (ou, pour la première phase, les inscrits). */
  expected: readonly string[];
  /** Équipes du tournoi (inscrites mais pas forcément qualifiées). */
  tournamentTeams: ReadonlySet<string>;
  /** Équipes connues d'autres tournois. */
  otherTournamentTeams: ReadonlySet<string>;
}

/**
 * Vérifie un seeding manuel : exactement les équipes attendues, sans doublon, sans inconnu,
 * sans absent. Renvoie toutes les erreurs, en français (liste vide : valide). Pure.
 */
export function validateManualSeeding(
  order: readonly string[],
  context: ManualSeedingContext,
): ManualSeedingIssue[] {
  const issues: ManualSeedingIssue[] = [];
  const expected = new Set(context.expected);
  const seen = new Set<string>();
  order.forEach((teamId, index) => {
    const at = `(position ${index + 1})`;
    if (seen.has(teamId)) {
      issues.push({
        code: "duplicate",
        teamId,
        index,
        message: `L'équipe « ${teamId} » figure deux fois ${at}.`,
      });
      return;
    }
    seen.add(teamId);
    if (expected.has(teamId)) return;
    if (context.tournamentTeams.has(teamId)) {
      issues.push({
        code: "not_qualified",
        teamId,
        index,
        message: `L'équipe « ${teamId} » ${at} n'est pas qualifiée pour cette phase : retire-la.`,
      });
    } else if (context.otherTournamentTeams.has(teamId)) {
      issues.push({
        code: "foreign_tournament",
        teamId,
        index,
        message: `L'équipe « ${teamId} » ${at} appartient à un autre tournoi.`,
      });
    } else {
      issues.push({
        code: "unknown",
        teamId,
        index,
        message: `Équipe inconnue « ${teamId} » ${at}.`,
      });
    }
  });
  for (const teamId of context.expected) {
    if (!seen.has(teamId)) {
      issues.push({
        code: "missing",
        teamId,
        index: null,
        message: `L'équipe qualifiée « ${teamId} » manque dans l'ordre : ajoute-la.`,
      });
    }
  }
  return issues;
}

/** Identifiant de place lisible (pour les messages de l'API). */
export const placementRefLabel = refLabel;

/** Référence de poule lisible : « 2e de B ». */
export const groupRankLabel = (ref: GroupRankRef): string => refLabel(ref);
