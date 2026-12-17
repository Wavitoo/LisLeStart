import { Module } from "@nestjs/common";
import { CheckInModule } from "../check-in/check-in.module";
import { MatchStartController } from "./match-start.controller";
import { MatchStartRepository, PrismaMatchStartRepository } from "./match-start.repository";
import { MatchStartService } from "./match-start.service";
import { MatchesController, StageMatchesController } from "./matches.controller";
import { MatchesRepository, PrismaMatchesRepository } from "./matches.repository";
import { MatchesService } from "./matches.service";
import { StageRecomputeService } from "./stage-recompute.service";

/**
 * Génération des matchs d'une étape, lancement d'un match, saisie et correction des résultats,
 * historique et recalcul (AuditService et Clock viennent des modules globaux).
 */
@Module({
  // Garde-fou du check-in (#32) avant la génération de la première phase
  imports: [CheckInModule],
  controllers: [StageMatchesController, MatchesController, MatchStartController],
  providers: [
    MatchesService,
    StageRecomputeService,
    MatchStartService,
    { provide: MatchStartRepository, useClass: PrismaMatchStartRepository },
    { provide: MatchesRepository, useClass: PrismaMatchesRepository },
  ],
  // L'import de tournois (#56) passe par le même recalcul : l'unique chemin d'écriture
  // Déclarations et litiges (#44) : même chemin d'enregistrement que la saisie (#35)
  exports: [StageRecomputeService, MatchesService, MatchesRepository],
})
export class MatchesModule {}
