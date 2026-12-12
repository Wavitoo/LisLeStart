import type { BracketMatch, BracketRound, BracketSlot } from "@lislestart/shared";
import { slotKind } from "./format";

/** Vainqueur pronostiqué par match : identifiant du match → identifiant du participant. */
export type Picks = Record<string, string>;

export interface PickableMatch {
  round: BracketRound;
  match: BracketMatch;
  /** Emplacements complétés par les vainqueurs pronostiqués aux tours précédents. */
  slots: BracketSlot[];
  /** Vainqueur connu (résultat ou exempt) ou pronostiqué ; null tant qu'il manque. */
  winnerId: string | null;
  /** Le vainqueur dépend du pronostic (pas de résultat ni d'exempt). */
  open: boolean;
}

const fromWinner = (feeder: PickableMatch | undefined, slot: BracketSlot): BracketSlot => {
  const winner = feeder?.slots.find((s) => s.participantId && s.participantId === feeder.winnerId);
  return winner ? { ...winner, score: null } : slot;
};

/**
 * Propage les pronostics d'un arbre à élimination simple : le match n d'un tour alimente le match
 * ⌈n/2⌉ du tour suivant. Un pronostic qui ne correspond plus aux participants du match est écarté,
 * ce qui efface en cascade les tours suivants quand on change d'avis.
 */
export function resolvePicks(
  rounds: BracketRound[],
  picks: Picks,
): { rounds: PickableMatch[][]; picks: Picks } {
  const kept: Picks = {};
  const resolved: PickableMatch[][] = [];
  rounds.forEach((round, index) => {
    const previous = resolved[index - 1];
    resolved.push(
      round.matches.map((match) => {
        const slots = match.slots.map((slot, i) =>
          previous && slotKind(slot) === "tbd"
            ? fromWinner(
                previous.find((m) => m.match.number === 2 * match.number - 1 + i),
                slot,
              )
            : slot,
        );
        const ids = slots.map((s) => (slotKind(s) === "participant" ? s.participantId : null));
        const bye = slots.some((s) => s.isBye);
        if (match.winnerId || bye) {
          const winnerId = match.winnerId ?? ids.find((id) => id !== null) ?? null;
          return { round, match, slots, winnerId, open: false };
        }
        const pick = picks[match.id];
        const winnerId = pick && ids.includes(pick) ? pick : null;
        if (winnerId) kept[match.id] = winnerId;
        return { round, match, slots, winnerId, open: true };
      }),
    );
  });
  return { rounds: resolved, picks: kept };
}
