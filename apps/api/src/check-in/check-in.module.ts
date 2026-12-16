import { Module } from "@nestjs/common";
import { Clock } from "../common/clock";
import { RegistrationsModule } from "../registrations/registrations.module";
import { BullMqSyncScheduler } from "../sync/bullmq.scheduler";
import { RedisConnections } from "../sync/redis.adapters";
import { MemorySyncScheduler } from "../sync/sync.ports";
import { CheckInController } from "./check-in.controller";
import { CheckInGate } from "./check-in.gate";
import { CheckInRepository, PrismaCheckInRepository } from "./check-in.repository";
import { CHECK_IN_SCHEDULER, CheckInService } from "./check-in.service";

/**
 * Check-in et remplacement automatique des absents (#32). Le planificateur est celui de #57
 * (BullMQ sur sa propre file, ou en mémoire quand Redis est désactivé, comme en test) ;
 * RedisConnections, AuditService et Clock viennent des modules globaux.
 */
@Module({
  imports: [RegistrationsModule],
  controllers: [CheckInController],
  providers: [
    CheckInService,
    { provide: CheckInGate, useExisting: CheckInService },
    { provide: CheckInRepository, useClass: PrismaCheckInRepository },
    {
      provide: CHECK_IN_SCHEDULER,
      inject: [RedisConnections, Clock],
      useFactory: (redis: RedisConnections, clock: Clock) =>
        redis.enabled
          ? new BullMqSyncScheduler(redis, "seedline-checkin", "checkin")
          : new MemorySyncScheduler({ now: () => clock.now().getTime() }),
    },
  ],
  exports: [CheckInGate, CHECK_IN_SCHEDULER],
})
export class CheckInModule {}
