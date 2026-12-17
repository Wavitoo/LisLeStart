import { Global, Module } from "@nestjs/common";
import { Clock } from "../common/clock";
import { BullMqSyncScheduler } from "../sync/bullmq.scheduler";
import { RedisConnections } from "../sync/redis.adapters";
import { MemorySyncScheduler } from "../sync/sync.ports";
import {
  loadNotificationsConfig,
  NOTIFICATIONS_CONFIG,
  type NotificationsConfig,
} from "./notifications.config";
import { DevicesController, NotificationsController } from "./notifications.controller";
import { NotificationsRepository, PrismaNotificationsRepository } from "./notifications.repository";
import { NOTIFICATIONS_SCHEDULER, NotificationsService } from "./notifications.service";
import { DisabledPushSender, ExpoPushSender, PushSender } from "./push";

/**
 * Socle de notifications (#46), global : tout module peut appeler `NotificationsService.notify`
 * dans sa transaction (outbox), puis `kick` après le COMMIT. Le planificateur est celui de #57
 * (BullMQ sur sa propre file, ou en mémoire quand Redis est désactivé, comme en test).
 * RedisConnections, RealtimeService et Clock viennent des modules globaux.
 */
@Global()
@Module({
  controllers: [NotificationsController, DevicesController],
  providers: [
    NotificationsService,
    { provide: NotificationsRepository, useClass: PrismaNotificationsRepository },
    { provide: NOTIFICATIONS_CONFIG, useFactory: () => loadNotificationsConfig() },
    {
      provide: PushSender,
      inject: [NOTIFICATIONS_CONFIG],
      // Push désactivé par défaut : aucun appel réseau sans PUSH_ENABLED=true
      useFactory: (config: NotificationsConfig) =>
        config.pushEnabled ? new ExpoPushSender(config.expoAccessToken) : new DisabledPushSender(),
    },
    {
      provide: NOTIFICATIONS_SCHEDULER,
      inject: [RedisConnections, Clock],
      useFactory: (redis: RedisConnections, clock: Clock) =>
        redis.enabled
          ? new BullMqSyncScheduler(redis, "seedline-notifications", "notifications")
          : new MemorySyncScheduler({ now: () => clock.now().getTime() }),
    },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
