import { Module } from "@nestjs/common";
import { Clock } from "../common/clock";
import { ForfeitsModule } from "../forfeits/forfeits.module";
import { MatchesModule } from "../matches/matches.module";
import { QualificationModule } from "../qualification/qualification.module";
import { BullMqSyncScheduler } from "../sync/bullmq.scheduler";
import { RedisConnections } from "../sync/redis.adapters";
import { MemorySyncScheduler } from "../sync/sync.ports";
import { TournamentsModule } from "../tournaments/tournaments.module";
import { IMPORT_SCHEDULER, ImportExpiryService } from "./import-expiry.service";
import { IMPORTS_CONFIG, loadImportsConfig } from "./imports.config";
import { ImportsController } from "./imports.controller";
import { ImportsRepository, PrismaImportsRepository } from "./imports.repository";
import { ImportsService } from "./imports.service";

/**
 * Import de fichiers CSV/JSON (#47). Réutilise les services de la saisie (#35, #49), des forfaits
 * (#45), des qualifications (#43) et de la création de tournoi ; le planificateur de
 * l'expiration est celui de #57 (BullMQ sur sa propre file, ou en mémoire sans Redis).
 */
@Module({
  imports: [MatchesModule, ForfeitsModule, QualificationModule, TournamentsModule],
  controllers: [ImportsController],
  providers: [
    { provide: IMPORTS_CONFIG, useFactory: () => loadImportsConfig() },
    { provide: ImportsRepository, useClass: PrismaImportsRepository },
    ImportsService,
    ImportExpiryService,
    {
      provide: IMPORT_SCHEDULER,
      inject: [RedisConnections, Clock],
      useFactory: (redis: RedisConnections, clock: Clock) =>
        redis.enabled
          ? new BullMqSyncScheduler(redis, "seedline-imports", "imports")
          : new MemorySyncScheduler({ now: () => clock.now().getTime() }),
    },
  ],
  exports: [ImportsService, IMPORT_SCHEDULER, ImportExpiryService, IMPORTS_CONFIG],
})
export class ImportsModule {}
