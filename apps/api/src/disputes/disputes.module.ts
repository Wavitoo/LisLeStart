import { Global, Module } from "@nestjs/common";
import { Clock } from "../common/clock";
import { ForfeitsModule } from "../forfeits/forfeits.module";
import { MatchesModule } from "../matches/matches.module";
import { BullMqSyncScheduler } from "../sync/bullmq.scheduler";
import { RedisConnections } from "../sync/redis.adapters";
import { MemorySyncScheduler } from "../sync/sync.ports";
import { DISPUTES_CONFIG, loadDisputesConfig, type DisputesConfig } from "./disputes.config";
import { DisputesController, TournamentDisputesController } from "./disputes.controller";
import { DisputesService } from "./disputes.service";
import { DisputesStore, PrismaDisputesStore } from "./disputes.store";
import { EVIDENCE_SCHEDULER, EvidenceRetentionService } from "./evidence-retention.service";
import { EvidenceService } from "./evidence.service";
import {
  EvidenceStorage,
  LocalDiskEvidenceStorage,
  MemoryEvidenceStorage,
} from "./evidence/evidence-storage";
import { ResultClaimsCloser } from "./result-claims.closer";
import { ResultDeclarationsController } from "./result-declarations.controller";
import { ResultDeclarationsService } from "./result-declarations.service";

/**
 * Socle des litiges (#44), global : configuration, données, stockage des preuves et clôture des
 * déclarations par le recalcul des matchs (`StageRecomputeService`, module des matchs), sans
 * dépendance circulaire entre modules. AuditService et Clock viennent des modules globaux.
 */
@Global()
@Module({
  providers: [
    { provide: DISPUTES_CONFIG, useFactory: () => loadDisputesConfig() },
    { provide: DisputesStore, useClass: PrismaDisputesStore },
    {
      provide: EvidenceStorage,
      inject: [DISPUTES_CONFIG, Clock],
      useFactory: (config: DisputesConfig, clock: Clock) =>
        config.storage.kind === "memory"
          ? new MemoryEvidenceStorage(() => clock.now())
          : new LocalDiskEvidenceStorage(config.storage.dir),
    },
    ResultClaimsCloser,
  ],
  exports: [DISPUTES_CONFIG, DisputesStore, EvidenceStorage, ResultClaimsCloser],
})
export class DisputesInfraModule {}

/**
 * Déclaration des résultats par les joueurs, litiges et preuves (#44). Le planificateur de la
 * conservation est celui de #57 (BullMQ sur sa propre file, ou en mémoire sans Redis).
 */
@Module({
  imports: [MatchesModule, ForfeitsModule],
  controllers: [ResultDeclarationsController, DisputesController, TournamentDisputesController],
  providers: [
    ResultDeclarationsService,
    DisputesService,
    EvidenceService,
    EvidenceRetentionService,
    {
      provide: EVIDENCE_SCHEDULER,
      inject: [RedisConnections, Clock],
      useFactory: (redis: RedisConnections, clock: Clock) =>
        redis.enabled
          ? new BullMqSyncScheduler(redis, "seedline-evidence", "evidence")
          : new MemorySyncScheduler({ now: () => clock.now().getTime() }),
    },
  ],
  exports: [EVIDENCE_SCHEDULER, EvidenceRetentionService],
})
export class DisputesModule {}
