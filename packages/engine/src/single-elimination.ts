import type { Participant } from "@lislestart/shared";
import { bracketSize, seedOrder } from "./seeding.js";

/** Désigne un match par son tour et son numéro dans le tour (clé unique en base). */
export interface MatchRef {
  round: number;
  /** Numéro du match dans son tour, à partir de 1, de haut en bas de l'arbre. */
  number: number;
}

/** Un des deux emplacements d'un match. */
export interface EliminationSlot {
  /** null tant que le participant est à déterminer, ou pour un exempt. */
  participantId: string | null;
  /** Seed effectif (rang de 1 à n) du participant placé, null sinon. */
  seed: number | null;
  /** Place vide du premier tour : l'adversaire passe sans jouer. */
  isBye: boolean;
  /** Match dont le vainqueur vient occuper cet emplacement (tours ≥ 2), null au tour 1. */
  from: MatchRef | null;
  /**
   * Emplacement décidé vide (#45) : le match source s'est terminé sans vainqueur (double forfait,
   * deux équipes disqualifiées). L'adversaire gagne d'office. Absent sinon.
   */
  isVoid?: true;
}

/** Match de l'arbre, tel que généré avant tout résultat. */
export interface EliminationMatch extends MatchRef {
  slots: [EliminationSlot, EliminationSlot];
  /** Match et emplacement qu'occupera le vainqueur ; null pour la finale. */
  next: (MatchRef & { slot: 0 | 1 }) | null;
  /** Match d'exempt : jamais joué, le participant présent avance d'office. */
  isBye: boolean;
}

/** Arbre complet à élimination simple, du premier tour à la finale. */
export interface SingleEliminationBracket {
  /** Nombre de places (puissance de 2). */
  size: number;
  /** Nombre de tours, finale comprise. */
  roundCount: number;
  /** Participants dans l'ordre de seed effectif (1 = meilleure tête de série). */
  seeds: { participantId: string; seed: number }[];
  /** Tous les matchs (size - 1), triés par tour puis par numéro. */
  matches: EliminationMatch[];
}

/** Résultat d'un match : seul le vainqueur compte pour faire avancer l'arbre. */
export interface MatchResult {
  match: MatchRef;
  winnerId: string;
  /** Victoire par forfait de l'adversaire (#45) ; absent pour un match joué. */
  outcome?: "forfeit";
}

/** Double forfait (#45) : aucune des deux équipes ne gagne ce match. */
export interface DoubleForfeitResult {
  match: MatchRef;
  outcome: "double_forfeit";
  winnerId?: undefined;
}

/** Ce qu'accepte `applyResults` : un résultat (joué ou forfait) ou un double forfait. */
export type EliminationResultInput = MatchResult | DoubleForfeitResult;

/**
 * Façon dont un match terminé a été décidé, quand ce n'est pas un match joué (#45) :
 * - `forfeit` : forfait d'une équipe, l'autre gagne ;
 * - `double_forfeit` : aucune ne gagne (élimination double : la mieux classée avance) ;
 * - `walkover` : victoire d'office, l'adversaire est disqualifié ou son emplacement est vide.
 */
export type EliminationOutcomeKind = "forfeit" | "double_forfeit" | "walkover";

/** Options de résolution (#45). */
export interface EliminationOptions {
  /**
   * Équipes disqualifiées (politique CONSERVER) : leurs matchs joués restent, chacun de leurs
   * matchs non joués est gagné d'office par l'adversaire dès qu'il est connu.
   */
  disqualified?: ReadonlySet<string>;
}

/**
 * État logique d'un match :
 * - `bye` : exempt, jamais joué ;
 * - `pending` : au moins un emplacement encore à déterminer ;
 * - `ready` : deux participants, pas encore de vainqueur (jouable) ;
 * - `done` : vainqueur connu.
 */
export type MatchState = "bye" | "pending" | "ready" | "done";

export interface ResolvedMatch extends EliminationMatch {
  state: MatchState;
  winnerId: string | null;
  /** Décision sans jeu (#45) ; absent pour un match joué, un exempt ou un match à venir. */
  outcome?: EliminationOutcomeKind;
}

/** Résultat bien formé mais inapplicable dans l'état actuel de l'arbre (après une correction). */
export interface InvalidatedResult {
  result: EliminationResultInput;
  /** `decided_by_walkover` (#45) : le match est déjà gagné d'office. */
  code: "slot_empty" | "winner_not_in_match" | "decided_by_walkover";
  message: string;
}

export interface SingleEliminationState {
  matches: ResolvedMatch[];
  /** Matchs jouables (état `ready`), dans l'ordre de l'arbre. */
  playable: MatchRef[];
  /** Vainqueur du tournoi, une fois la finale jouée. */
  championId: string | null;
  /** Résultats non appliqués car devenus incohérents ; l'arbre est calculé sans eux. */
  invalidated: InvalidatedResult[];
}

export type BracketErrorCode =
  | "too_few_participants"
  | "duplicate_participant"
  | "duplicate_seed"
  | "invalid_seed"
  | "unknown_match"
  | "bye_match"
  | "duplicate_result"
  | "unknown_winner";

/** Entrée impossible à traiter, quel que soit l'état de l'arbre. */
export class BracketError extends Error {
  constructor(
    readonly code: BracketErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BracketError";
  }
}

const key = (ref: MatchRef): string => `${ref.round}:${ref.number}`;
const label = (ref: MatchRef): string => `le match ${ref.number} du tour ${ref.round}`;

/**
 * Ordre de seed effectif : d'abord les participants avec un seed manuel (croissant),
 * puis les autres dans l'ordre d'entrée.
 */
function orderBySeed(participants: readonly Participant[]): Participant[] {
  const ids = new Set<string>();
  const seeds = new Set<number>();
  for (const p of participants) {
    if (ids.has(p.id)) {
      throw new BracketError(
        "duplicate_participant",
        `Le participant « ${p.id} » apparaît plusieurs fois.`,
      );
    }
    ids.add(p.id);
    if (p.seed === null) continue;
    if (!Number.isInteger(p.seed) || p.seed < 1) {
      throw new BracketError(
        "invalid_seed",
        `La tête de série de « ${p.id} » doit être un entier ≥ 1 (reçu : ${p.seed}).`,
      );
    }
    if (seeds.has(p.seed)) {
      throw new BracketError(
        "duplicate_seed",
        `La tête de série ${p.seed} est attribuée à plusieurs participants : chaque seed doit être unique.`,
      );
    }
    seeds.add(p.seed);
  }
  const seeded = participants
    .filter((p) => p.seed !== null)
    .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0));
  const unseeded = participants.filter((p) => p.seed === null);
  return [...seeded, ...unseeded];
}

const emptySlot = (from: MatchRef | null): EliminationSlot => ({
  participantId: null,
  seed: null,
  isBye: false,
  from,
});

/**
 * Génère l'arbre complet à élimination simple : tous les tours, du premier à la finale.
 * Placement standard des têtes de série ; les exempts vont aux meilleures, et leur
 * bénéficiaire est déjà placé au tour 2.
 */
export function buildBracket(participants: readonly Participant[]): SingleEliminationBracket {
  if (participants.length < 2) {
    throw new BracketError(
      "too_few_participants",
      `Il faut au moins 2 participants pour générer un arbre (reçu : ${participants.length}).`,
    );
  }
  const ordered = orderBySeed(participants);
  const size = bracketSize(ordered.length);
  const roundCount = Math.log2(size);
  const order = seedOrder(size);

  const seedSlot = (rank: number): EliminationSlot => {
    const p = ordered[rank - 1];
    return p
      ? { participantId: p.id, seed: rank, isBye: false, from: null }
      : { participantId: null, seed: null, isBye: true, from: null };
  };

  const matches: EliminationMatch[] = [];
  for (let round = 1; round <= roundCount; round++) {
    const count = size / 2 ** round;
    for (let number = 1; number <= count; number++) {
      const slots: [EliminationSlot, EliminationSlot] =
        round === 1
          ? [seedSlot(order[2 * number - 2]!), seedSlot(order[2 * number - 1]!)]
          : [
              emptySlot({ round: round - 1, number: 2 * number - 1 }),
              emptySlot({ round: round - 1, number: 2 * number }),
            ];
      matches.push({
        round,
        number,
        slots,
        next:
          round < roundCount
            ? { round: round + 1, number: Math.ceil(number / 2), slot: ((number - 1) % 2) as 0 | 1 }
            : null,
        isBye: slots[0].isBye || slots[1].isBye,
      });
    }
  }

  // Les bénéficiaires d'un exempt avancent d'office au tour 2.
  const byKey = new Map(matches.map((m) => [key(m), m]));
  for (const match of matches) {
    if (!match.isBye || !match.next) continue;
    const present = match.slots[0].isBye ? match.slots[1] : match.slots[0];
    const target = byKey.get(key(match.next))!;
    target.slots[match.next.slot] = {
      ...present,
      from: { round: match.round, number: match.number },
    };
  }

  return {
    size,
    roundCount,
    seeds: ordered.map((p, i) => ({ participantId: p.id, seed: i + 1 })),
    matches,
  };
}

/**
 * Calcule l'état de l'arbre à partir de la liste complète des résultats (un par match au plus).
 * Fonction pure : le résultat ne dépend pas de l'ordre de la liste.
 *
 * Lève une `BracketError` pour une entrée impossible (match inconnu, exempt, doublon, vainqueur
 * étranger au tournoi). Un résultat devenu incohérent après une correction en amont n'est pas
 * appliqué et figure dans `invalidated`.
 */
export function applyResults(
  bracket: SingleEliminationBracket,
  results: readonly EliminationResultInput[],
  options: EliminationOptions = {},
): SingleEliminationState {
  const structure = new Map(bracket.matches.map((m) => [key(m), m]));
  const participantIds = new Set(bracket.seeds.map((s) => s.participantId));
  const seedOf = new Map(bracket.seeds.map((s) => [s.participantId, s.seed]));
  const disqualified = options.disqualified ?? new Set<string>();

  const resultByKey = new Map<string, EliminationResultInput>();
  for (const result of results) {
    const k = key(result.match);
    const match = structure.get(k);
    if (!match) {
      throw new BracketError(
        "unknown_match",
        `Résultat refusé : ${label(result.match)} n'existe pas dans cet arbre.`,
      );
    }
    if (match.isBye) {
      throw new BracketError(
        "bye_match",
        `Résultat refusé : ${label(result.match)} est un exempt, il ne se joue pas.`,
      );
    }
    if (resultByKey.has(k)) {
      throw new BracketError(
        "duplicate_result",
        `Résultat refusé : ${label(result.match)} a reçu deux résultats ; n'en garder qu'un (le plus récent).`,
      );
    }
    if (result.outcome !== "double_forfeit" && !participantIds.has(result.winnerId)) {
      throw new BracketError(
        "unknown_winner",
        `Résultat refusé : « ${result.winnerId} » ne participe pas à ce tournoi.`,
      );
    }
    resultByKey.set(k, result);
  }

  const resolved: ResolvedMatch[] = bracket.matches.map((m) => ({
    ...m,
    slots: [{ ...m.slots[0] }, { ...m.slots[1] }],
    state: "pending",
    winnerId: null,
  }));
  const resolvedByKey = new Map(resolved.map((m) => [key(m), m]));
  const invalidated: InvalidatedResult[] = [];

  /** Fin d'un match : vainqueur placé au tour suivant, ou emplacement vide décidé. */
  const finish = (
    match: ResolvedMatch,
    winnerId: string | null,
    outcome: EliminationOutcomeKind | undefined,
  ): void => {
    match.state = "done";
    match.winnerId = winnerId;
    if (outcome) match.outcome = outcome;
    if (!match.next) return;
    const target = resolvedByKey.get(key(match.next))!;
    const slot = target.slots[match.next.slot];
    target.slots[match.next.slot] =
      winnerId === null
        ? { ...slot, participantId: null, seed: null, isVoid: true }
        : { ...slot, participantId: winnerId, seed: seedOf.get(winnerId) ?? null };
  };

  // Les matchs sont triés par tour : un vainqueur n'est propagé que vers un tour déjà à venir.
  for (const match of resolved) {
    if (match.isBye) {
      match.state = "bye";
      match.winnerId = match.slots[0].participantId ?? match.slots[1].participantId;
      continue;
    }
    const [a, b] = match.slots;
    const result = resultByKey.get(key(match));

    // Emplacement vide décidé (#45) : l'adversaire gagne d'office dès qu'il est connu
    if (a.isVoid || b.isVoid) {
      const present = a.isVoid ? b : a;
      if (!a.isVoid || !b.isVoid) {
        if (present.participantId === null) {
          match.state = "pending";
          if (result) {
            invalidated.push({
              result,
              code: "slot_empty",
              message: `Résultat ignoré : ${label(match)} attend encore un participant.`,
            });
          }
          continue;
        }
      }
      const winner = a.isVoid && b.isVoid ? null : present.participantId;
      finish(match, winner, winner === null ? "double_forfeit" : "walkover");
      if (result) {
        invalidated.push({
          result,
          code: "decided_by_walkover",
          message: `Résultat ignoré : ${label(match)} est décidé d'office (adversaire forfait ou disqualifié).`,
        });
      }
      continue;
    }

    if (a.participantId === null || b.participantId === null) {
      match.state = "pending";
      if (result) {
        invalidated.push({
          result,
          code: "slot_empty",
          message: `Résultat ignoré : ${label(match)} attend encore un participant.`,
        });
      }
      continue;
    }
    if (!result) {
      // Disqualification (CONSERVER) : le match non joué est gagné d'office
      const outA = disqualified.has(a.participantId);
      const outB = disqualified.has(b.participantId);
      if (outA && outB) finish(match, null, "double_forfeit");
      else if (outA) finish(match, b.participantId, "walkover");
      else if (outB) finish(match, a.participantId, "walkover");
      else match.state = "ready";
      continue;
    }
    if (result.outcome === "double_forfeit") {
      // Élimination simple : les deux sont éliminées, l'équipe du match suivant avance d'office
      finish(match, null, "double_forfeit");
      continue;
    }
    if (result.winnerId !== a.participantId && result.winnerId !== b.participantId) {
      match.state = "ready";
      invalidated.push({
        result,
        code: "winner_not_in_match",
        message: `Résultat ignoré : « ${result.winnerId} » ne joue pas ${label(match)} (${a.participantId} contre ${b.participantId}).`,
      });
      continue;
    }
    finish(match, result.winnerId, result.outcome);
  }

  const final = resolved[resolved.length - 1]!;
  return {
    matches: resolved,
    playable: resolved
      .filter((m) => m.state === "ready")
      .map((m) => ({ round: m.round, number: m.number })),
    championId: final.state === "done" ? final.winnerId : null,
    invalidated,
  };
}
