import type { Participant } from "@lislestart/shared";
import type { DisqualificationPolicy } from "./sanctions.js";

/**
 * Ronde suisse sans rematch, avec départage Buchholz (voir docs/tournament-formats.md).
 *
 * Fonctions pures : tout est recalculé depuis la liste complète des tours joués, rien n'est muté.
 */

/** Barème de la ronde suisse. */
export interface SwissScoring {
  win: number;
  draw: number;
  loss: number;
  /** Points de l'exempt ; par défaut ceux d'une victoire. */
  bye: number;
}

/** Réglages facultatifs ; les valeurs absentes prennent leur valeur par défaut. */
export interface SwissOptions {
  /** Nombre de tours ; par défaut ceil(log2 n). */
  rounds?: number;
  /** Barème ; par défaut 3 / 1 / 0, exempt = victoire. */
  points?: Partial<SwissScoring>;
  /** Équipes disqualifiées en cours de route (#45) ; aucune par défaut. */
  withdrawals?: readonly SwissWithdrawal[];
}

/**
 * Disqualification d'un participant (#45). À partir de la ronde `fromRound`, il n'est plus
 * apparié (nombre impair : un exempt, règle habituelle) ; il reste dans l'historique des
 * rencontres, donc aucune revanche n'est possible. Ses matchs déjà appariés mais sans résultat
 * sont gagnés d'office par l'adversaire (sauf ANNULER). Politique :
 * - `keep` (CONSERVER) : ses résultats restent ; son score est figé (une victoire d'office ne lui
 *   rapporte rien) et compte dans le Buchholz de ses adversaires ;
 * - `void` (ANNULER) : tous ses matchs (et son exempt) sont ignorés : aucun point pour personne,
 *   et il ne compte pas comme adversaire dans le Buchholz.
 */
export interface SwissWithdrawal {
  participantId: string;
  /** Première ronde sans lui (≥ 1). */
  fromRound: number;
  policy: DisqualificationPolicy;
}

/** Réglages complets, après application des valeurs par défaut. */
export interface ResolvedSwissOptions {
  rounds: number;
  points: SwissScoring;
}

/** Un appariement, à recopier tel quel dans un Match (round, number, slots). */
export interface SwissPairing {
  round: number;
  /** Numéro du match dans le tour, à partir de 1. */
  number: number;
  /** Identifiants des deux participants, le mieux classé en premier. */
  slots: [string, string];
}

/** Un emplacement de résultat : le participant et ses manches gagnées. */
export interface SwissResultSlot {
  participantId: string;
  score: number;
}

/** Résultat d'un match : les deux participants (dans n'importe quel ordre) et leurs manches. */
export interface SwissResult {
  round: number;
  number: number;
  slots: [SwissResultSlot, SwissResultSlot];
  /**
   * Forfait (#45) : défaite de `forfeitingId`, victoire de l'autre, sans manche comptée ; double
   * forfait : une défaite pour chacun. Absent pour un match joué.
   */
  outcome?: "forfeit" | "double_forfeit";
  forfeitingId?: string;
}

/** Tour généré par `generateRound`. */
export interface SwissRound {
  round: number;
  pairings: SwissPairing[];
  /** Identifiant de l'exempt (nombre impair de participants), sinon null. */
  bye: string | null;
}

/** Tour joué, en entrée : le tour et ses résultats (dans n'importe quel ordre). */
export interface SwissPlayedRound extends SwissRound {
  results: SwissResult[];
}

/** Une ligne du classement. */
export interface SwissStanding {
  rank: number;
  participant: Participant;
  points: number;
  /** Victoires, exempt compris. */
  wins: number;
  draws: number;
  losses: number;
  gamesFor: number;
  gamesAgainst: number;
  gameDifference: number;
  /** Somme des points finaux des adversaires rencontrés (l'exempt n'est pas un adversaire). */
  buchholz: number;
  hadBye: boolean;
  /** Disqualifié (#45) : classé après tous les autres. Absent sinon. */
  disqualified?: true;
  /**
   * Toujours faux : la tête de série, dernier critère, est unique et sépare toujours deux
   * participants. Le champ est gardé pour le contrat du classement.
   */
  exAequo: boolean;
}

/** Budget de nœuds du retour arrière : protège contre une recherche anormalement longue. */
const SEARCH_BUDGET = 200_000;

/** Nombre maximal de tours sans rematch possible pour `n` participants. */
function maxRounds(n: number): number {
  return n % 2 === 0 ? n - 1 : n;
}

/** Applique les valeurs par défaut et valide les réglages. */
export function resolveSwissOptions(
  participantCount: number,
  options: SwissOptions = {},
): ResolvedSwissOptions {
  if (!Number.isInteger(participantCount) || participantCount < 2) {
    throw new RangeError(
      `Il faut au moins 2 participants pour une ronde suisse (reçu : ${participantCount}).`,
    );
  }
  const rounds = options.rounds ?? Math.ceil(Math.log2(participantCount));
  const max = maxRounds(participantCount);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > max) {
    throw new RangeError(
      `Nombre de tours invalide : ${rounds}. Il doit être un entier entre 1 et ${max} ` +
        `pour ${participantCount} participants.`,
    );
  }
  const win = options.points?.win ?? 3;
  const points: SwissScoring = {
    win,
    draw: options.points?.draw ?? 1,
    loss: options.points?.loss ?? 0,
    bye: options.points?.bye ?? win,
  };
  for (const [key, value] of Object.entries(points)) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`Les points « ${key} » doivent être un nombre fini (reçu : ${value}).`);
    }
  }
  return { rounds, points };
}

/** Clé d'une rencontre, indépendante de l'ordre des deux participants. */
function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function validateParticipants(participants: readonly Participant[]): Map<string, Participant> {
  if (participants.length < 2) {
    throw new RangeError(
      `Il faut au moins 2 participants pour une ronde suisse (reçu : ${participants.length}).`,
    );
  }
  const byId = new Map<string, Participant>();
  const seeds = new Set<number>();
  for (const p of participants) {
    if (byId.has(p.id)) {
      throw new Error(`Identifiant de participant en double : « ${p.id} ».`);
    }
    if (p.seed !== null && seeds.has(p.seed)) {
      throw new Error(
        `Chaque participant doit avoir une tête de série unique (doublon : ${p.seed}).`,
      );
    }
    byId.set(p.id, p);
    if (p.seed !== null) seeds.add(p.seed);
  }
  return byId;
}

/**
 * Rang de tête de série de chaque participant (0 = la meilleure) : les têtes de série
 * manuelles par ordre croissant, puis les participants sans seed dans l'ordre d'entrée.
 */
function seedRanks(participants: readonly Participant[]): Map<string, number> {
  const seeded = participants
    .filter((p) => p.seed !== null)
    .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0));
  const unseeded = participants.filter((p) => p.seed === null);
  return new Map([...seeded, ...unseeded].map((p, i) => [p.id, i]));
}

/** Score d'un match ramené à l'ordre des emplacements de l'appariement. */
interface PlayedMatch {
  a: string;
  b: string;
  scoreA: number;
  scoreB: number;
  /** Forfait, double forfait, ou victoire d'office contre un disqualifié (#45). */
  outcome?: "forfeit" | "double_forfeit" | "walkover";
  forfeitingId?: string;
  /** Match d'un disqualifié en ANNULER : gardé pour l'interdiction des revanches seulement. */
  voided?: true;
}

/** Historique validé : rencontres, exempts et matchs joués. */
interface History {
  met: Set<string>;
  byes: string[];
  played: PlayedMatch[];
  /** Vrai si un match d'un tour n'a pas encore de résultat. */
  incomplete: { round: number; number: number } | null;
  /** Disqualifiés (#45), par identifiant. */
  withdrawn: Map<string, SwissWithdrawal>;
}

/** Valide les retraits (#45) et les indexe par participant. */
function readWithdrawals(
  byId: ReadonlyMap<string, Participant>,
  withdrawals: readonly SwissWithdrawal[] = [],
): Map<string, SwissWithdrawal> {
  const out = new Map<string, SwissWithdrawal>();
  for (const w of withdrawals) {
    if (!byId.has(w.participantId)) {
      throw new Error(`Disqualification d'un participant inconnu : « ${w.participantId} ».`);
    }
    if (out.has(w.participantId)) {
      throw new Error(`« ${w.participantId} » est disqualifié deux fois.`);
    }
    if (!Number.isInteger(w.fromRound) || w.fromRound < 1) {
      throw new RangeError(
        `Ronde de disqualification invalide pour « ${w.participantId} » : ${w.fromRound}.`,
      );
    }
    if (w.policy !== "keep" && w.policy !== "void") {
      throw new Error(`Politique de disqualification inconnue : ${String(w.policy)}.`);
    }
    out.set(w.participantId, { ...w });
  }
  return out;
}

/** Participants appariés à la ronde `round` : sans les disqualifiés de cette ronde. */
const activeAt = (
  ids: Iterable<string>,
  withdrawn: ReadonlyMap<string, SwissWithdrawal>,
  round: number,
): Set<string> =>
  new Set([...ids].filter((id) => (withdrawn.get(id)?.fromRound ?? Infinity) > round));

function checkScore(score: number, round: number, number: number): void {
  if (!Number.isInteger(score) || score < 0) {
    throw new RangeError(
      `Score invalide pour le match ${number} du tour ${round} : ${score}. ` +
        `Un score est un nombre entier de manches, positif ou nul.`,
    );
  }
}

/** Valide les tours joués et en extrait l'historique, sans rien modifier. */
function readHistory(
  byId: ReadonlyMap<string, Participant>,
  rounds: readonly SwissPlayedRound[],
  options: ResolvedSwissOptions,
  withdrawn: ReadonlyMap<string, SwissWithdrawal> = new Map(),
): History {
  if (rounds.length > options.rounds) {
    throw new RangeError(
      `Trop de tours fournis : ${rounds.length} pour un tournoi en ${options.rounds} tours.`,
    );
  }
  const met = new Set<string>();
  const byes: string[] = [];
  const played: PlayedMatch[] = [];
  let incomplete: History["incomplete"] = null;

  rounds.forEach((r, index) => {
    const expectedRound = index + 1;
    if (r.round !== expectedRound) {
      throw new Error(
        `Les tours doivent être numérotés à partir de 1 : tour ${expectedRound} attendu, ${r.round} reçu.`,
      );
    }
    const seen = new Set<string>();
    const active = activeAt(byId.keys(), withdrawn, r.round);
    const odd = active.size % 2 === 1;
    const use = (id: string): void => {
      if (!byId.has(id)) {
        throw new Error(`Participant inconnu « ${id} » au tour ${r.round}.`);
      }
      if (!active.has(id)) {
        throw new Error(
          `« ${id} » est disqualifié depuis le tour ${withdrawn.get(id)!.fromRound} : il ne peut plus être apparié (tour ${r.round}).`,
        );
      }
      if (seen.has(id)) {
        throw new Error(`Le participant « ${id} » apparaît deux fois au tour ${r.round}.`);
      }
      seen.add(id);
    };

    const pairings = new Map<number, SwissPairing>();
    for (const pairing of r.pairings) {
      if (pairing.round !== r.round) {
        throw new Error(
          `Le match ${pairing.number} est rangé au tour ${r.round} mais indique le tour ${pairing.round}.`,
        );
      }
      if (pairings.has(pairing.number)) {
        throw new Error(`Numéro de match en double au tour ${r.round} : ${pairing.number}.`);
      }
      const [a, b] = pairing.slots;
      use(a);
      use(b);
      const key = pairKey(a, b);
      if (met.has(key)) {
        throw new Error(
          `Rematch interdit : « ${a} » et « ${b} » se sont déjà rencontrés (tour ${r.round}).`,
        );
      }
      met.add(key);
      pairings.set(pairing.number, pairing);
    }

    if (odd !== (r.bye !== null)) {
      throw new Error(
        odd
          ? `Le tour ${r.round} doit avoir exactement un exempt (nombre impair de participants).`
          : `Le tour ${r.round} ne peut pas avoir d'exempt (nombre pair de participants).`,
      );
    }
    if (r.bye !== null) {
      use(r.bye);
      if (byes.includes(r.bye)) {
        throw new Error(`« ${r.bye} » ne peut pas être exempté deux fois (tour ${r.round}).`);
      }
      byes.push(r.bye);
    }
    if (seen.size !== active.size) {
      throw new Error(
        `Au tour ${r.round}, chaque participant doit jouer un match ou être exempté.`,
      );
    }

    const resulted = new Set<number>();
    for (const result of r.results) {
      const pairing = result.round === r.round ? pairings.get(result.number) : undefined;
      if (pairing === undefined) {
        throw new Error(
          `Résultat pour un match inconnu : match ${result.number} du tour ${result.round}.`,
        );
      }
      if (resulted.has(result.number)) {
        throw new Error(`Deux résultats pour le match ${result.number} du tour ${r.round}.`);
      }
      resulted.add(result.number);
      const [a, b] = pairing.slots;
      const [s1, s2] = result.slots;
      for (const slot of result.slots) {
        if (!byId.has(slot.participantId)) {
          throw new Error(
            `Participant inconnu « ${slot.participantId} » dans le résultat du match ${result.number} du tour ${r.round}.`,
          );
        }
        checkScore(slot.score, r.round, result.number);
      }
      let scoreA: number;
      let scoreB: number;
      if (s1.participantId === a && s2.participantId === b) {
        [scoreA, scoreB] = [s1.score, s2.score];
      } else if (s1.participantId === b && s2.participantId === a) {
        [scoreA, scoreB] = [s2.score, s1.score];
      } else {
        throw new Error(
          `Le résultat du match ${result.number} du tour ${r.round} ne correspond pas à ses participants (« ${a} » contre « ${b} »).`,
        );
      }
      const { outcome, forfeitingId } = result;
      if (outcome !== undefined && outcome !== "forfeit" && outcome !== "double_forfeit") {
        throw new Error(
          `Nature de résultat inconnue pour le match ${result.number} du tour ${r.round}.`,
        );
      }
      if (outcome === "forfeit" && forfeitingId !== a && forfeitingId !== b) {
        throw new Error(
          `Forfait du match ${result.number} du tour ${r.round} : l'équipe forfait doit être l'une des deux.`,
        );
      }
      played.push({
        a,
        b,
        scoreA,
        scoreB,
        ...(outcome ? { outcome } : {}),
        ...(outcome === "forfeit" ? { forfeitingId: forfeitingId! } : {}),
        ...(withdrawn.get(a)?.policy === "void" || withdrawn.get(b)?.policy === "void"
          ? { voided: true as const }
          : {}),
      });
    }
    // Matchs sans résultat d'un disqualifié : gagnés d'office (CONSERVER) ou annulés (ANNULER)
    const pending: number[] = [];
    for (const number of [...pairings.keys()].sort((x, y) => x - y)) {
      if (resulted.has(number)) continue;
      const [a, b] = pairings.get(number)!.slots;
      const outA = withdrawn.get(a);
      const outB = withdrawn.get(b);
      if (!outA && !outB) {
        pending.push(number);
        continue;
      }
      if (outA?.policy === "void" || outB?.policy === "void" || (outA && outB)) {
        played.push({ a, b, scoreA: 0, scoreB: 0, voided: true });
        continue;
      }
      played.push({
        a,
        b,
        scoreA: 0,
        scoreB: 0,
        outcome: "walkover",
        forfeitingId: outA ? a : b,
      });
    }
    if (incomplete === null && pending.length > 0) {
      incomplete = { round: r.round, number: pending[0]! };
    }
  });

  return { met, byes, played, incomplete, withdrawn: new Map(withdrawn) };
}

interface Tally {
  points: number;
  wins: number;
  draws: number;
  losses: number;
  gamesFor: number;
  gamesAgainst: number;
  opponents: string[];
  hadBye: boolean;
}

function tally(
  participants: readonly Participant[],
  history: History,
  scoring: SwissScoring,
): Map<string, Tally> {
  const tallies = new Map<string, Tally>();
  for (const p of participants) {
    tallies.set(p.id, {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      gamesFor: 0,
      gamesAgainst: 0,
      opponents: [],
      hadBye: false,
    });
  }
  const get = (id: string): Tally => tallies.get(id)!;
  for (const id of history.byes) {
    if (history.withdrawn.get(id)?.policy === "void") continue;
    const t = get(id);
    t.points += scoring.bye;
    t.wins += 1;
    t.hadBye = true;
  }
  const record = (t: Tally, own: number, other: number, opponent: string): void => {
    t.gamesFor += own;
    t.gamesAgainst += other;
    t.opponents.push(opponent);
    if (own > other) {
      t.wins += 1;
      t.points += scoring.win;
    } else if (own < other) {
      t.losses += 1;
      t.points += scoring.loss;
    } else {
      t.draws += 1;
      t.points += scoring.draw;
    }
  };
  const decide = (t: Tally, won: boolean, opponent: string | null): void => {
    if (opponent !== null) t.opponents.push(opponent);
    if (won) {
      t.wins += 1;
      t.points += scoring.win;
    } else {
      t.losses += 1;
      t.points += scoring.loss;
    }
  };
  for (const m of history.played) {
    if (m.voided) continue;
    if (m.outcome === "walkover") {
      // Victoire d'office contre un disqualifié : son score reste figé, ce n'est pas un adversaire
      decide(get(m.forfeitingId === m.a ? m.b : m.a), true, null);
    } else if (m.outcome === "forfeit") {
      decide(get(m.a), m.forfeitingId !== m.a, m.b);
      decide(get(m.b), m.forfeitingId !== m.b, m.a);
    } else if (m.outcome === "double_forfeit") {
      decide(get(m.a), false, m.b);
      decide(get(m.b), false, m.a);
    } else {
      record(get(m.a), m.scoreA, m.scoreB, m.b);
      record(get(m.b), m.scoreB, m.scoreA, m.a);
    }
  }
  return tallies;
}

/**
 * Classement recalculé depuis tous les tours fournis (les matchs sans résultat ne comptent pas).
 * Départage : points, Buchholz, différence de manches, puis tête de série.
 */
export function computeSwissStandings(
  participants: readonly Participant[],
  rounds: readonly SwissPlayedRound[],
  options: SwissOptions = {},
): SwissStanding[] {
  const byId = validateParticipants(participants);
  const resolved = resolveSwissOptions(participants.length, options);
  const withdrawn = readWithdrawals(byId, options.withdrawals);
  const tallies = tally(
    participants,
    readHistory(byId, rounds, resolved, withdrawn),
    resolved.points,
  );
  const rank = seedRanks(participants);

  const rows = participants.map((participant) => {
    const t = tallies.get(participant.id)!;
    const buchholz = t.opponents.reduce((sum, id) => sum + tallies.get(id)!.points, 0);
    return {
      participant: { ...participant },
      points: t.points,
      wins: t.wins,
      draws: t.draws,
      losses: t.losses,
      gamesFor: t.gamesFor,
      gamesAgainst: t.gamesAgainst,
      gameDifference: t.gamesFor - t.gamesAgainst,
      buchholz,
      hadBye: t.hadBye,
      ...(withdrawn.has(participant.id) ? { disqualified: true as const } : {}),
      exAequo: false,
    };
  });
  // Disqualifiés après tous les autres (#45), puis l'ordre habituel
  rows.sort(
    (x, y) =>
      Number(withdrawn.has(x.participant.id)) - Number(withdrawn.has(y.participant.id)) ||
      y.points - x.points ||
      y.buchholz - x.buchholz ||
      y.gameDifference - x.gameDifference ||
      rank.get(x.participant.id)! - rank.get(y.participant.id)!,
  );
  return rows.map((row, index) => ({ rank: index + 1, ...row }));
}

/**
 * Génère les appariements du tour suivant : par groupe de score, sans rematch, avec retour
 * arrière si le choix préféré mène à une impasse. Un exempt par tour si le nombre est impair.
 */
export function generateRound(
  participants: readonly Participant[],
  previousRounds: readonly SwissPlayedRound[],
  options: SwissOptions = {},
): SwissRound {
  const byId = validateParticipants(participants);
  const resolved = resolveSwissOptions(participants.length, options);
  const withdrawn = readWithdrawals(byId, options.withdrawals);
  const history = readHistory(byId, previousRounds, resolved, withdrawn);
  const round = previousRounds.length + 1;

  if (history.incomplete !== null) {
    const { round: r, number } = history.incomplete;
    throw new Error(
      `Impossible de générer le tour ${round} : le match ${number} du tour ${r} n'a pas de résultat.`,
    );
  }
  if (previousRounds.length >= resolved.rounds) {
    throw new Error(`Le tournoi est terminé : les ${resolved.rounds} tours ont été joués.`);
  }

  // Classement de travail : points décroissants, puis tête de série.
  const tallies = tally(participants, history, resolved.points);
  const rank = seedRanks(participants);
  const active = activeAt(byId.keys(), withdrawn, round);
  const ranked = participants
    .filter((p) => active.has(p.id))
    .sort(
      (x, y) =>
        tallies.get(y.id)!.points - tallies.get(x.id)!.points || rank.get(x.id)! - rank.get(y.id)!,
    );
  const points = ranked.map((p) => tallies.get(p.id)!.points);
  const canMeet = (i: number, j: number): boolean =>
    !history.met.has(pairKey(ranked[i]!.id, ranked[j]!.id));

  const failed = new Set<string>();
  let nodes = 0;

  /** Adversaires de `p` (premier restant), dans l'ordre de préférence. */
  const candidates = (remaining: readonly number[]): number[] => {
    const p = remaining[0]!;
    const group = remaining.filter((i) => points[i] === points[p]);
    const half = Math.floor(group.length / 2);
    const inGroup = [...group.slice(half), ...group.slice(1, half).reverse()].filter(
      (i) => i !== p,
    );
    const below = remaining
      .filter((i) => points[i] !== points[p])
      .sort((x, y) => points[p]! - points[x]! - (points[p]! - points[y]!) || x - y);
    return [...inGroup, ...below].filter((i) => canMeet(p, i));
  };

  /** Apparie tous les restants (indices dans `ranked`, triés), ou renvoie null si impossible. */
  const search = (remaining: readonly number[]): [number, number][] | null => {
    if (remaining.length === 0) return [];
    const key = remaining.join(",");
    if (failed.has(key)) return null;
    nodes += 1;
    if (nodes > SEARCH_BUDGET) {
      throw new Error(
        `Recherche d'appariement trop longue pour le tour ${round} : abandon après ${SEARCH_BUDGET} essais.`,
      );
    }
    // Élagage : un restant sans aucun adversaire possible condamne la branche.
    const stuck = remaining.some((i) => !remaining.some((j) => j !== i && canMeet(i, j)));
    if (!stuck) {
      const p = remaining[0]!;
      for (const c of candidates(remaining)) {
        const rest = search(remaining.filter((i) => i !== p && i !== c));
        if (rest !== null) return [[p, c], ...rest];
      }
    }
    failed.add(key);
    return null;
  };

  const everyone = ranked.map((_, i) => i);
  // Candidats à l'exempt : du moins bien classé au mieux classé, sans exempt précédent.
  const byeCandidates: (number | null)[] =
    ranked.length % 2 === 0
      ? [null]
      : everyone.filter((i) => !history.byes.includes(ranked[i]!.id)).reverse();

  for (const bye of byeCandidates) {
    const pairs = search(everyone.filter((i) => i !== bye));
    if (pairs !== null) {
      return {
        round,
        pairings: pairs.map(([a, b], index) => ({
          round,
          number: index + 1,
          slots: [ranked[a]!.id, ranked[b]!.id],
        })),
        bye: bye === null ? null : ranked[bye]!.id,
      };
    }
  }
  throw new Error(`Aucun appariement sans rematch n'est possible pour le tour ${round}.`);
}
