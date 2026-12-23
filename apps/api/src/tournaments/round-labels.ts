import type { BracketSide, StageFormat } from "@lislestart/shared";

const SIDE_LABELS: Record<BracketSide, string> = {
  winners: "Gagnants",
  losers: "Perdants",
  grand_final: "Grande finale",
};

/** « Finale », « Demi-finales », « Quarts de finale », sinon « Tour n ». */
export function roundLabel(
  format: StageFormat,
  round: number,
  roundCount: number,
  side?: BracketSide | null,
): string {
  if (format === "double_elimination" && side) {
    return side === "grand_final" ? SIDE_LABELS[side] : `${SIDE_LABELS[side]} · Tour ${round}`;
  }
  if (format === "single_elimination") {
    const fromEnd = roundCount - round;
    if (fromEnd === 0) return "Finale";
    if (fromEnd === 1) return "Demi-finales";
    if (fromEnd === 2) return "Quarts de finale";
  }
  return `Tour ${round}`;
}
