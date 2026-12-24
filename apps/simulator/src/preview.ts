import { buildBracket } from "@lislestart/engine";
import { generateTeams } from "./players.js";

/** Lignes affichées par le simulateur : taille de l'arbre et matchs du premier tour. */
export function preview(teamCount: number, seed: number): string[] {
  const teams = generateTeams(teamCount, seed);
  const bracket = buildBracket(teams);
  const nameOf = new Map(teams.map((team) => [team.id, team.name]));
  const lines = [`Arbre simulé : ${bracket.size} places, ${bracket.roundCount} tours`];
  for (const match of bracket.matches.filter((m) => m.round === 1)) {
    // Un emplacement sans équipe connue est un exempt
    const [a, b] = match.slots.map((slot) => nameOf.get(slot.participantId ?? "") ?? "exempt");
    lines.push(`  Match ${match.number} : ${a} vs ${b}`);
  }
  return lines;
}
