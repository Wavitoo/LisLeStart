import { Module } from "@nestjs/common";
import { MatchesController, StageMatchesController } from "./matches.controller";
import { MatchesRepository, PrismaMatchesRepository } from "./matches.repository";
import { MatchesService } from "./matches.service";
import { StageRecomputeService } from "./stage-recompute.service";

/**
 * Génération des matchs d'une étape, saisie et correction des résultats, historique et recalcul
 * (AuditService vient du module global).
 */
@Module({
  controllers: [StageMatchesController, MatchesController],
  providers: [
    MatchesService,
    StageRecomputeService,
    { provide: MatchesRepository, useClass: PrismaMatchesRepository },
  ],
})
export class MatchesModule {}
