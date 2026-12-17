import { Module } from "@nestjs/common";
import { MatchesModule } from "../matches/matches.module";
import { MatchForfeitsController, TeamSanctionsController } from "./forfeits.controller";
import { ForfeitsRepository, PrismaForfeitsRepository } from "./forfeits.repository";
import { ForfeitsService } from "./forfeits.service";

/**
 * Forfaits, disqualifications et retards (#45), par le recalcul unique des matchs (ADR 0005).
 * AuditService et Clock viennent des modules globaux.
 */
@Module({
  imports: [MatchesModule],
  controllers: [MatchForfeitsController, TeamSanctionsController],
  providers: [ForfeitsService, { provide: ForfeitsRepository, useClass: PrismaForfeitsRepository }],
  // Décision FORFEIT sur un litige (#44) : même service, même transaction
  exports: [ForfeitsService, ForfeitsRepository],
})
export class ForfeitsModule {}
