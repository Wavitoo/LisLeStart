import { Module } from "@nestjs/common";
import { ConnectorsModule } from "../connectors/connectors.module";
import { MatchesModule } from "../matches/matches.module";
import { SyncApplier } from "./sync.apply";
import { SyncController } from "./sync.controller";
import { PrismaSyncRepository, SyncRepository } from "./sync.repository";
import { SYNC_RANDOM, SyncService } from "./sync.service";

/**
 * Synchronisation des tournois importés depuis start.gg (#57) : routes d'administration, tâche
 * planifiée (BullMQ, ou en mémoire sans Redis), application des changements par le chemin de
 * l'import. Infrastructure (cache, verrou, planificateur) : `SyncInfraModule`.
 */
@Module({
  imports: [MatchesModule, ConnectorsModule],
  controllers: [SyncController],
  providers: [
    { provide: SyncRepository, useClass: PrismaSyncRepository },
    { provide: SYNC_RANDOM, useValue: Math.random },
    SyncApplier,
    SyncService,
  ],
  exports: [SyncService],
})
export class SyncModule {}
