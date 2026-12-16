import { ConflictException } from "@nestjs/common";
import type { IncompleteTeam } from "./matches.repository";

/**
 * Garde-fou de génération (#31) : une équipe acceptée sans assez de titulaires bloque la
 * génération de la première phase. L'administrateur décide (compléter, retirer, refuser) ; rien
 * n'est retiré automatiquement.
 */
export function assertTeamsComplete(teams: readonly IncompleteTeam[]): void {
  if (teams.length === 0) return;
  const count =
    teams.length === 1 ? "Une équipe acceptée n'a" : `${teams.length} équipes acceptées n'ont`;
  throw new ConflictException({
    statusCode: 409,
    code: "incomplete_teams",
    message:
      `${count} pas assez de titulaires pour jouer : qu'elles se complètent, ou retire-les ` +
      "(refus de l'inscription) avant de générer les matchs.",
    teams,
  });
}
