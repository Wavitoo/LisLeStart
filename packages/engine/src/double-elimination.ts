import type { BracketSide, Participant } from "@lislestart/shared";
import {
  BracketError,
  buildBracket,
  type EliminationOptions,
  type EliminationOutcomeKind,
  type EliminationResultInput,
  type EliminationSlot,
  type MatchRef,
  type MatchState,
} from "./single-elimination.js";

/** Réglages d'une étape à élimination double. */
export interface DoubleEliminationSettings {
  /**
   * Reset de la grande finale : si le champion du bracket des perdants gagne la grande finale,
   * un second match décide du titre (chacun a alors une défaite). Sinon, une seule manche décisive.
   */
  grandFinalReset: boolean;
}

export const DEFAULT_DOUBLE_ELIMINATION_SETTINGS: Readonly<DoubleEliminationSettings> = {
  grandFinalReset: true,
};

/** Match et emplacement qu'occupe un participant à la sortie d'un match. */
export type DoubleEliminationTarget = MatchRef & { slot: 0 | 1 };

export interface DoubleEliminationSlot extends EliminationSlot {
  /**
   * Ce que l'emplacement reçoit du match `from` : son vainqueur ou son perdant. null au premier
   * tour, pour un exempt, et pour le reset (qui reprend les deux participants de la grande finale).
   */
  fromResult: "winner" | "loser" | null;
}

/** Match de l'arbre, tel que généré avant tout résultat. */
export interface DoubleEliminationMatch extends MatchRef {
  /** `round` est unique sur toute l'étape ; voir docs/tournament-formats.md pour la numérotation. */
  bracket: BracketSide;
  /** Tour à l'intérieur de son bracket, à partir de 1 (affichage : « Perdants – tour 3 »). */
  bracketRound: number;
  slots: [DoubleEliminationSlot, DoubleEliminationSlot];
  /** Où va le vainqueur ; null pour la grande finale et le reset (suite conditionnelle). */
  winnerNext: DoubleEliminationTarget | null;
  /** Où va le perdant ; null s'il est éliminé (ou pour un exempt, qui n'a pas de perdant). */
  loserNext: DoubleEliminationTarget | null;
  /** Exempt : un seul participant, qui avance sans jouer. */
  isBye: boolean;
}

/** Arbre complet à élimination double : gagnants, perdants, grande finale et reset éventuel. */
export interface DoubleEliminationBracket {
  /** Nombre de places du bracket des gagnants (puissance de 2). */
  size: number;
  winnersRoundCount: number;
  /** 2(k − 1) pour une taille 2^k ; 0 pour 2 participants. */
  losersRoundCount: number;
  settings: DoubleEliminationSettings;
  /** Participants dans l'ordre de seed effectif (1 = meilleure tête de série). */
  seeds: { participantId: string; seed: number }[];
  grandFinal: MatchRef;
  /** Match de reset, null si `grandFinalReset` est faux. */
  reset: MatchRef | null;
  /**
   * Tous les matchs, triés par tour puis numéro. Un match des perdants sans aucun participant
   * possible n'est pas généré (son numéro reste libre).
   */
  matches: DoubleEliminationMatch[];
}

/** États de l'élimination simple, plus `skipped` : reset inutile (le champion des gagnants a gagné). */
export type DoubleEliminationMatchState = MatchState | "skipped";

export interface DoubleEliminationResolvedMatch extends DoubleEliminationMatch {
  state: DoubleEliminationMatchState;
  winnerId: string | null;
  /** Perdant d'un match joué ; null sinon (exempt compris). */
  loserId: string | null;
  /** Décision sans jeu (#45) ; absent pour un match joué, un exempt ou un match à venir. */
  outcome?: EliminationOutcomeKind;
}

export interface DoubleEliminationStanding {
  participantId: string;
  seed: number;
  losses: number;
  /** Plus aucun match à jouer : 2 défaites, ou tournoi terminé sans être champion. */
  eliminated: boolean;
  /** Disqualifié (#45) : éliminé des deux arbres. Absent sinon. */
  disqualified?: true;
}

/** Résultat bien formé mais inapplicable dans l'état actuel de l'arbre (après une correction). */
export interface DoubleEliminationInvalidatedResult {
  result: EliminationResultInput;
  code: "slot_empty" | "winner_not_in_match" | "reset_not_needed" | "decided_by_walkover";
  message: string;
}

export interface DoubleEliminationState {
  matches: DoubleEliminationResolvedMatch[];
  /** Matchs jouables (état `ready`), dans l'ordre de l'arbre. */
  playable: MatchRef[];
  championId: string | null;
  /** Défaites et élimination de chaque participant, dans l'ordre des seeds. */
  standings: DoubleEliminationStanding[];
  /** Résultats non appliqués car devenus incohérents ; l'arbre est calculé sans eux. */
  invalidated: DoubleEliminationInvalidatedResult[];
}

const key = (ref: MatchRef): string => `${ref.round}:${ref.number}`;
const ref = (round: number, number: number): MatchRef => ({ round, number });

const SIDE_LABEL: Record<BracketSide, string> = {
  winners: "bracket des gagnants",
  losers: "bracket des perdants",
  grand_final: "grande finale",
};

const label = (match: DoubleEliminationMatch): string =>
  `le match ${match.number} du tour ${match.round} (${
    match.bracket === "grand_final" && match.bracketRound === 2
      ? "reset de la grande finale"
      : SIDE_LABEL[match.bracket]
  })`;

const emptySlot = (
  from: MatchRef | null,
  fromResult: DoubleEliminationSlot["fromResult"],
): DoubleEliminationSlot => ({ participantId: null, seed: null, isBye: false, from, fromResult });

const pick = (
  slot: DoubleEliminationSlot,
): Pick<DoubleEliminationSlot, "participantId" | "seed" | "isVoid"> => ({
  participantId: slot.participantId,
  seed: slot.seed,
  ...(slot.isVoid ? { isVoid: true as const } : {}),
});

const byeSlot = (): DoubleEliminationSlot => ({ ...emptySlot(null, null), isBye: true });

/**
 * Match des perdants (tour `round` du bracket des gagnants, `count` matchs) qui reçoit le perdant
 * du match `number`. Inversion pour les tours pairs, demi-rotation pour les impairs : celui qui
 * descend évite le plus longtemps possible les adversaires déjà croisés. Les deux permutations sont
 * leur propre inverse.
 */
function dropTarget(round: number, number: number, count: number): number {
  if (count === 1) return 1;
  return round % 2 === 0 ? count + 1 - number : ((number - 1 + count / 2) % count) + 1;
}

/**
 * Génère l'arbre complet à élimination double. Le bracket des gagnants est celui de
 * l'élimination simple (`buildBracket` : même seeding, mêmes exempts, mêmes validations).
 */
export function buildDoubleBracket(
  participants: readonly Participant[],
  settings: DoubleEliminationSettings = DEFAULT_DOUBLE_ELIMINATION_SETTINGS,
): DoubleEliminationBracket {
  const winners = buildBracket(participants);
  const { size, roundCount: k } = winners;
  const losersRoundCount = 2 * (k - 1);
  const losersRound = (j: number): number => k + j;
  const losersCount = (j: number): number => size / 2 ** (Math.ceil(j / 2) + 1);
  const grandFinal = ref(3 * k - 1, 1);
  const reset = settings.grandFinalReset ? ref(3 * k, 1) : null;
  const winnersByNumber = (round: number, number: number) =>
    winners.matches.find((m) => m.round === round && m.number === number)!;

  // Matchs du tour 1 des perdants sans aucune source réelle : non générés.
  const emptyLosersR1 = new Set<number>();
  for (let m = 1; m <= (k > 1 ? losersCount(1) : 0); m++) {
    if (winnersByNumber(1, 2 * m - 1).isBye && winnersByNumber(1, 2 * m).isBye) {
      emptyLosersR1.add(m);
    }
  }

  const matches: DoubleEliminationMatch[] = [];

  // Bracket des gagnants.
  for (const m of winners.matches) {
    let loserNext: DoubleEliminationTarget | null = null;
    if (!m.isBye) {
      if (k === 1) loserNext = { ...grandFinal, slot: 1 };
      else if (m.round === 1) {
        loserNext = {
          ...ref(losersRound(1), Math.ceil(m.number / 2)),
          slot: ((m.number - 1) % 2) as 0 | 1,
        };
      } else {
        const count = size / 2 ** m.round;
        loserNext = {
          ...ref(losersRound(2 * (m.round - 1)), dropTarget(m.round, m.number, count)),
          slot: 1,
        };
      }
    }
    matches.push({
      round: m.round,
      number: m.number,
      bracket: "winners",
      bracketRound: m.round,
      slots: [
        { ...m.slots[0], fromResult: m.slots[0].from ? "winner" : null },
        { ...m.slots[1], fromResult: m.slots[1].from ? "winner" : null },
      ],
      winnerNext: m.next ?? { ...grandFinal, slot: 0 },
      loserNext,
      isBye: m.isBye,
    });
  }

  // Bracket des perdants.
  for (let j = 1; j <= losersRoundCount; j++) {
    const count = losersCount(j);
    for (let number = 1; number <= count; number++) {
      let slots: [DoubleEliminationSlot, DoubleEliminationSlot];
      if (j === 1) {
        if (emptyLosersR1.has(number)) continue;
        const source = (n: number): DoubleEliminationSlot =>
          winnersByNumber(1, n).isBye ? byeSlot() : emptySlot(ref(1, n), "loser");
        slots = [source(2 * number - 1), source(2 * number)];
      } else if (j % 2 === 0) {
        const wbRound = j / 2 + 1;
        const survivor =
          j === 2 && emptyLosersR1.has(number)
            ? byeSlot()
            : emptySlot(ref(losersRound(j - 1), number), "winner");
        slots = [survivor, emptySlot(ref(wbRound, dropTarget(wbRound, number, count)), "loser")];
      } else {
        slots = [
          emptySlot(ref(losersRound(j - 1), 2 * number - 1), "winner"),
          emptySlot(ref(losersRound(j - 1), 2 * number), "winner"),
        ];
      }
      let winnerNext: DoubleEliminationTarget;
      if (j === losersRoundCount) winnerNext = { ...grandFinal, slot: 1 };
      else if (j % 2 === 1) winnerNext = { ...ref(losersRound(j + 1), number), slot: 0 };
      else {
        winnerNext = {
          ...ref(losersRound(j + 1), Math.ceil(number / 2)),
          slot: ((number - 1) % 2) as 0 | 1,
        };
      }
      matches.push({
        round: losersRound(j),
        number,
        bracket: "losers",
        bracketRound: j,
        slots,
        winnerNext,
        loserNext: null,
        isBye: slots[0].isBye || slots[1].isBye,
      });
    }
  }

  // Grande finale : champion des gagnants (emplacement 0) contre champion des perdants (1).
  const winnersFinal = ref(k, 1);
  matches.push({
    ...grandFinal,
    bracket: "grand_final",
    bracketRound: 1,
    slots: [
      emptySlot(winnersFinal, "winner"),
      k === 1
        ? emptySlot(winnersFinal, "loser")
        : emptySlot(ref(losersRound(losersRoundCount), 1), "winner"),
    ],
    winnerNext: null,
    loserNext: null,
    isBye: false,
  });
  if (reset) {
    matches.push({
      ...reset,
      bracket: "grand_final",
      bracketRound: 2,
      slots: [emptySlot(grandFinal, null), emptySlot(grandFinal, null)],
      winnerNext: null,
      loserNext: null,
      isBye: false,
    });
  }

  return {
    size,
    winnersRoundCount: k,
    losersRoundCount,
    settings: { grandFinalReset: settings.grandFinalReset },
    seeds: winners.seeds,
    grandFinal,
    reset,
    matches,
  };
}

/**
 * Calcule l'état de l'arbre à partir de la liste complète des résultats (un par match au plus).
 * Fonction pure : le résultat ne dépend pas de l'ordre de la liste (ADR 0005).
 *
 * Lève une `BracketError` pour une entrée impossible (match inconnu, exempt, doublon, vainqueur
 * étranger au tournoi). Un résultat devenu incohérent après une correction en amont, ou un résultat
 * de reset alors que le reset n'a pas lieu, n'est pas appliqué et figure dans `invalidated`.
 */
export function applyDoubleResults(
  bracket: DoubleEliminationBracket,
  results: readonly EliminationResultInput[],
  options: EliminationOptions = {},
): DoubleEliminationState {
  const structure = new Map(bracket.matches.map((m) => [key(m), m]));
  const seedOf = new Map(bracket.seeds.map((s) => [s.participantId, s.seed]));
  const disqualified = options.disqualified ?? new Set<string>();

  const resultByKey = new Map<string, EliminationResultInput>();
  for (const result of results) {
    const k = key(result.match);
    const match = structure.get(k);
    if (!match) {
      throw new BracketError(
        "unknown_match",
        `Résultat refusé : le match ${result.match.number} du tour ${result.match.round} n'existe pas dans cet arbre.`,
      );
    }
    if (match.isBye) {
      throw new BracketError(
        "bye_match",
        `Résultat refusé : ${label(match)} est un exempt, il ne se joue pas.`,
      );
    }
    if (resultByKey.has(k)) {
      throw new BracketError(
        "duplicate_result",
        `Résultat refusé : ${label(match)} a reçu deux résultats ; n'en garder qu'un (le plus récent).`,
      );
    }
    if (result.outcome !== "double_forfeit" && !seedOf.has(result.winnerId)) {
      throw new BracketError(
        "unknown_winner",
        `Résultat refusé : « ${result.winnerId} » ne participe pas à ce tournoi.`,
      );
    }
    resultByKey.set(k, result);
  }

  const resolved: DoubleEliminationResolvedMatch[] = bracket.matches.map((m) => ({
    ...m,
    slots: [{ ...m.slots[0] }, { ...m.slots[1] }],
    state: "pending",
    winnerId: null,
    loserId: null,
  }));
  const resolvedByKey = new Map(resolved.map((m) => [key(m), m]));
  const losses = new Map(bracket.seeds.map((s) => [s.participantId, 0]));
  const invalidated: DoubleEliminationInvalidatedResult[] = [];

  /**
   * Place un participant à la sortie d'un match ; null : emplacement décidé vide (#45). Un
   * disqualifié qui perd descend comme les autres : ses matchs déjà joués chez les perdants
   * restent (CONSERVER), et son premier match non joué y est gagné d'office par l'adversaire,
   * ce qui l'élimine aussi de l'arbre des perdants.
   */
  const place = (target: DoubleEliminationTarget | null, participantId: string | null): void => {
    if (!target) return;
    const match = resolvedByKey.get(key(target))!;
    const slot = match.slots[target.slot];
    match.slots[target.slot] =
      participantId === null
        ? { ...slot, participantId: null, seed: null, isVoid: true }
        : { ...slot, participantId, seed: seedOf.get(participantId) ?? null };
  };

  /** Fin d'un match : vainqueur et perdant placés, défaite comptée. */
  const finish = (
    match: DoubleEliminationResolvedMatch,
    winnerId: string | null,
    loserId: string | null,
    outcome: EliminationOutcomeKind | undefined,
  ): void => {
    match.state = "done";
    match.winnerId = winnerId;
    match.loserId = loserId;
    if (outcome) match.outcome = outcome;
    if (loserId !== null) losses.set(loserId, (losses.get(loserId) ?? 0) + 1);
    place(match.winnerNext, winnerId);
    place(match.loserNext, loserId);
  };

  /** Mieux classé des deux (plus petit seed) : il avance sur un double forfait. */
  const better = (x: string, y: string): [string, string] =>
    (seedOf.get(x) ?? Infinity) <= (seedOf.get(y) ?? Infinity) ? [x, y] : [y, x];

  const slotEmpty = (match: DoubleEliminationResolvedMatch, result: EliminationResultInput) =>
    invalidated.push({
      result,
      code: "slot_empty",
      message: `Résultat ignoré : ${label(match)} attend encore un participant.`,
    });

  // Tri par tour = ordre topologique : un match n'alimente que des tours plus élevés.
  for (const match of resolved) {
    const result = resultByKey.get(key(match));

    if (match.isBye) {
      match.state = "bye";
      match.winnerId = match.slots[0].participantId ?? match.slots[1].participantId;
      if (match.winnerId) place(match.winnerNext, match.winnerId);
      continue;
    }

    if (bracket.reset && key(match) === key(bracket.reset)) {
      const final = resolvedByKey.get(key(bracket.grandFinal))!;
      if (final.state === "done" && final.winnerId === final.slots[0].participantId) {
        match.state = "skipped";
        if (result) {
          invalidated.push({
            result,
            code: "reset_not_needed",
            message: `Résultat ignoré : ${label(match)} n'a pas lieu, le champion du bracket des gagnants a remporté la grande finale.`,
          });
        }
        continue;
      }
      if (final.state === "done") {
        match.slots[0] = { ...match.slots[0], ...pick(final.slots[0]) };
        match.slots[1] = { ...match.slots[1], ...pick(final.slots[1]) };
      }
    }

    const [a, b] = match.slots;

    // Emplacement vide décidé (#45) : l'adversaire gagne d'office dès qu'il est connu
    if (a.isVoid || b.isVoid) {
      const present = a.isVoid ? b : a;
      if (!(a.isVoid && b.isVoid) && present.participantId === null) {
        match.state = "pending";
        if (result) slotEmpty(match, result);
        continue;
      }
      const winner = a.isVoid && b.isVoid ? null : present.participantId;
      finish(match, winner, null, winner === null ? "double_forfeit" : "walkover");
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
      if (result) slotEmpty(match, result);
      continue;
    }
    if (!result) {
      // Disqualification (CONSERVER) : le match non joué est gagné d'office
      const outA = disqualified.has(a.participantId);
      const outB = disqualified.has(b.participantId);
      if (outA && outB) finish(match, null, null, "double_forfeit");
      else if (outA) finish(match, b.participantId, a.participantId, "walkover");
      else if (outB) finish(match, a.participantId, b.participantId, "walkover");
      else match.state = "ready";
      continue;
    }
    if (result.outcome === "double_forfeit") {
      // Élimination double : la mieux classée avance, l'autre suit le chemin d'un perdant
      const [winnerId, loserId] = better(a.participantId, b.participantId);
      finish(match, winnerId, loserId, "double_forfeit");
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
    const loserId = result.winnerId === a.participantId ? b.participantId : a.participantId;
    finish(match, result.winnerId, loserId, result.outcome);
  }

  const final = resolvedByKey.get(key(bracket.grandFinal))!;
  const resetMatch = bracket.reset ? resolvedByKey.get(key(bracket.reset))! : null;
  let championId: string | null = null;
  if (final.state === "done") {
    if (final.winnerId === final.slots[0].participantId || !resetMatch) championId = final.winnerId;
    else if (resetMatch.state === "done") championId = resetMatch.winnerId;
  }

  return {
    matches: resolved,
    playable: resolved.filter((m) => m.state === "ready").map((m) => ref(m.round, m.number)),
    championId,
    standings: bracket.seeds.map(({ participantId, seed }) => {
      const count = losses.get(participantId) ?? 0;
      const out = disqualified.has(participantId);
      return {
        participantId,
        seed,
        losses: count,
        eliminated: out || count >= 2 || (championId !== null && participantId !== championId),
        ...(out ? { disqualified: true as const } : {}),
      };
    }),
    invalidated,
  };
}
