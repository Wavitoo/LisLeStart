import { buildBracket } from "@lislestart/engine";
import { generateTeams } from "./players.js";

const seed = Number(process.env.SIMULATOR_SEED ?? 42);
const teams = generateTeams(8, seed);
const bracket = buildBracket(teams);
const nameOf = new Map(teams.map((team) => [team.id, team.name]));

console.info(`Arbre simulé : ${bracket.size} places, ${bracket.roundCount} tours`);
for (const match of bracket.matches.filter((m) => m.round === 1)) {
  const [a, b] = match.slots.map((slot) =>
    slot.participantId ? (nameOf.get(slot.participantId) ?? slot.participantId) : "exempt",
  );
  console.info(`  Match ${match.number} : ${a} vs ${b}`);
}
