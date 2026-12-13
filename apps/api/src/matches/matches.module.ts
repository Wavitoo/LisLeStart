import { Module } from "@nestjs/common";
import { MatchesController, StageMatchesController } from "./matches.controller";
import { MatchesRepository, PrismaMatchesRepository } from "./matches.repository";
import { MatchesService } from "./matches.service";

/** Génération des matchs d'une étape et saisie des résultats (AuditService vient du module global). */
@Module({
  controllers: [StageMatchesController, MatchesController],
  providers: [MatchesService, { provide: MatchesRepository, useClass: PrismaMatchesRepository }],
})
export class MatchesModule {}
