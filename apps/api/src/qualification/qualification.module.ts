import { Module } from "@nestjs/common";
import { CheckInModule } from "../check-in/check-in.module";
import { MatchesModule } from "../matches/matches.module";
import { QualificationController } from "./qualification.controller";
import { PrismaQualificationRepository, QualificationRepository } from "./qualification.repository";
import { QualificationService } from "./qualification.service";

/**
 * Qualifications entre étapes et seeding (#43) : règles, prévisualisation, seeding et génération
 * d'une phase, par le recalcul unique des matchs (AuditService et Clock : modules globaux).
 */
@Module({
  imports: [MatchesModule, CheckInModule],
  controllers: [QualificationController],
  providers: [
    QualificationService,
    { provide: QualificationRepository, useClass: PrismaQualificationRepository },
  ],
  // Seeding réutilisé tel quel par l'import de fichier (#47)
  exports: [QualificationService],
})
export class QualificationModule {}
