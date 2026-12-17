import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { Clock } from "../common/clock";
import { APP_CONFIG, type AppConfig } from "../config";
import {
  SOURCE_DATA_HOOKS,
  TournamentPurgeListeners,
  type SourceDataHooks,
} from "../connectors/import/source-data-hooks";
import { BullMqSyncScheduler } from "./bullmq.scheduler";
import { RedisConnections, RedisSourceCache, RedisSyncLock } from "./redis.adapters";
import { loadSyncConfig, SYNC_CONFIG, type SyncConfig } from "./sync.config";
import {
  MemorySourceCache,
  MemorySyncLock,
  MemorySyncScheduler,
  SourceCache,
  SyncLock,
  SyncScheduler,
} from "./sync.ports";

const msClock = (clock: Clock) => ({ now: () => clock.now().getTime() });

/**
 * Infrastructure de la synchronisation (#57), globale : configuration, connexion Redis
 * paresseuse, cache, verrou et planificateur. Redis désactivé (URL vide ou `.invalid`, comme en
 * test) : versions en mémoire, sans aucune connexion. Le limiteur partagé du connecteur (#56) et
 * les crochets de purge et d'anonymisation s'en servent aussi.
 */
@Global()
@Module({
  providers: [
    { provide: SYNC_CONFIG, useFactory: () => loadSyncConfig() },
    {
      provide: RedisConnections,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new RedisConnections(config.redisUrl),
    },
    {
      provide: SourceCache,
      inject: [RedisConnections, SYNC_CONFIG, Clock],
      useFactory: (redis: RedisConnections, config: SyncConfig, clock: Clock) =>
        redis.enabled
          ? new RedisSourceCache(redis, config.cache)
          : new MemorySourceCache(msClock(clock), config.cache),
    },
    {
      provide: SyncLock,
      inject: [RedisConnections, Clock],
      useFactory: (redis: RedisConnections, clock: Clock) =>
        redis.enabled ? new RedisSyncLock(redis) : new MemorySyncLock(msClock(clock)),
    },
    {
      provide: SyncScheduler,
      inject: [RedisConnections, Clock],
      useFactory: (redis: RedisConnections, clock: Clock) =>
        redis.enabled ? new BullMqSyncScheduler(redis) : new MemorySyncScheduler(msClock(clock)),
    },
    TournamentPurgeListeners,
    {
      provide: SOURCE_DATA_HOOKS,
      inject: [SourceCache, TournamentPurgeListeners],
      useFactory: (cache: SourceCache, purge: TournamentPurgeListeners): SourceDataHooks => ({
        forgetEvent: async (externalId) => {
          await cache.invalidate(`event:${externalId}`);
        },
        // Fichiers de preuve des litiges (#44) : nettoyés par leurs abonnés
        forgetTournament: (tournamentId) => purge.notify(tournamentId),
      }),
    },
  ],
  exports: [
    SYNC_CONFIG,
    RedisConnections,
    SourceCache,
    SyncLock,
    SyncScheduler,
    SOURCE_DATA_HOOKS,
    TournamentPurgeListeners,
  ],
})
export class SyncInfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(RedisConnections) private readonly redis: RedisConnections,
    @Inject(SyncScheduler) private readonly scheduler: SyncScheduler,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.scheduler.stop();
    await this.redis.close();
  }
}
