import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { getPredictionLock } from "@lislestart/engine";
import type { AuthUser, MatchStartedResponse } from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { MatchStartRepository } from "./match-start.repository";

/**
 * Lancement d'un match par un administrateur : statut « en direct » et début réel sur l'horloge
 * du serveur. À partir de cet instant, `getPredictionLock` ferme les pronostics du match et de sa
 * phase. L'heure n'est jamais lue dans la requête.
 */
@Injectable()
export class MatchStartService {
  constructor(
    private readonly repository: MatchStartRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  start(matchId: string, actor: AuthUser): Promise<MatchStartedResponse> {
    return this.repository.transaction(async (tx) => {
      const match = await tx.lockMatch(matchId);
      if (!match) throw new NotFoundException("Match introuvable.");
      if (match.readOnly) {
        throw new ConflictException(
          "Tournoi importé en lecture seule : ses matchs suivent la source, ils ne se lancent pas ici.",
        );
      }
      // Heure lue APRÈS le verrou : les pronostics validés avant sont déjà écrits
      const now = this.clock.now();
      const { reason } = getPredictionLock({ scope: "match", now, match });
      if (reason === "EXEMPT") {
        throw new ConflictException("Ce match est un exempt : il ne se joue pas.");
      }
      if (reason === "PARTICIPANTS_INCONNUS") {
        throw new ConflictException(
          "Ce match attend encore un participant : il ne peut pas commencer.",
        );
      }
      if (match.status === "done" || match.status === "forfeit") {
        throw new ConflictException("Ce match est déjà terminé.");
      }
      if (match.status === "disputed") {
        throw new ConflictException("Ce match est en litige : il a déjà commencé.");
      }
      if (match.startedAt !== null || match.status === "live") {
        throw new ConflictException("Ce match a déjà commencé.");
      }

      // Début strictement après le dernier pronostic écrit : l'invariant « aucun pronostic n'a
      // updatedAt >= startedAt » tient même si les deux tombent dans la même milliseconde.
      const last = await tx.lastPredictionWrite(match.id);
      const startedAt = new Date(Math.max(now.getTime(), (last?.getTime() ?? -Infinity) + 1));
      if (!(await tx.start(match.id, match.status, startedAt))) {
        throw new ConflictException("Ce match a déjà commencé.");
      }
      await this.audit.record(
        {
          actorId: actor.id,
          action: "match.started",
          target: `match:${match.id}`,
          before: { status: match.status, startedAt: null },
          after: { status: "live", startedAt: startedAt.toISOString() },
        },
        tx.db,
      );
      return { matchId: match.id, status: "live", startedAt: startedAt.toISOString() };
    });
  }
}
