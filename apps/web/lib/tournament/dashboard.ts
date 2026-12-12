import type { BracketMatch, BracketRound, BracketStage, ScheduledMatch } from "@lislestart/shared";
import { roundsBySide } from "./format";

export interface LiveMatch {
  stage: BracketStage;
  round: BracketRound;
  match: BracketMatch;
}

/** Premier match en direct, dans l'ordre de l'arbre. */
export function findLiveMatch(stages: BracketStage[]): LiveMatch | null {
  for (const stage of stages) {
    for (const round of stage.rounds) {
      const match = round.matches.find((m) => m.status === "live");
      if (match) return { stage, round, match };
    }
  }
  return null;
}

/**
 * Tours affichés par l'« Arbre des gagnants » : la partie d'arbre du match en direct (sinon la
 * première de la dernière étape), limitée aux `max` derniers tours pour rester lisible projetée.
 */
export function dashboardRounds(
  stages: BracketStage[],
  live: LiveMatch | null,
  max = 3,
): BracketRound[] {
  const stage = live?.stage ?? stages.findLast((s) => s.rounds.length > 0);
  if (!stage) return [];
  const groups = roundsBySide(stage.rounds);
  const group = groups.find((g) => live && g.rounds.includes(live.round)) ?? groups[0];
  return group ? group.rounds.slice(-max) : [];
}

const isUpcoming = (m: ScheduledMatch) => m.status === "scheduled" || m.status === "called";
const isOver = (m: ScheduledMatch) => m.status === "done" || m.status === "forfeit";

/** Prochains matchs, du plus proche au plus lointain. */
export function upNext(schedule: ScheduledMatch[], count: number): ScheduledMatch[] {
  return schedule
    .filter(isUpcoming)
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
    .slice(0, count);
}

/** Derniers résultats, du plus récent au plus ancien. */
export function latestResults(schedule: ScheduledMatch[], count: number): ScheduledMatch[] {
  return schedule
    .filter(isOver)
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
    .slice(0, count);
}
