import { Global, Module } from "@nestjs/common";
import { Clock } from "../common/clock";
import { loadStartggConfig, STARTGG_CONFIG, type StartggConfig } from "../config";
import { MatchesModule } from "../matches/matches.module";
import { ConnectorRegistry } from "./connector.registry";
import { ConnectorsController, ImportedTournamentsController } from "./connectors.controller";
import { ImportRepository, PrismaImportRepository } from "./import/import.repository";
import { ImportService } from "./import/import.service";
import { ImportedTournamentsService } from "./import/imported-tournaments.service";
import { RedisConnections } from "../sync/redis.adapters";
import { SYNC_CONFIG, type SyncConfig } from "../sync/sync.config";
import {
  BudgetLimiter,
  STARTGG_RATE_LIMIT,
  systemSleeper,
  type MsClock,
  type RequestLimiter,
  type Sleeper,
} from "./rate-limiter";
import { RedisBudgetLimiter } from "./redis-budget-limiter";
import { StartggClient, type ClientOptions } from "./startgg/startgg.client";
import { StartggConnector } from "./startgg/startgg.connector";
import { StartggHttpTransport } from "./startgg/startgg.http-transport";
import type { StartggTransport } from "./startgg/startgg.transport";

/**
 * Remplacements réservés aux tests (faux transport, horloge et attente virtuelles, tailles de
 * page des fixtures). En production : objet vide, donc vrai transport HTTP et vraie attente.
 * L'adresse de l'API n'est jamais modifiable par une requête.
 */
export interface StartggRuntime {
  transport?: StartggTransport;
  clock?: MsClock;
  sleeper?: Sleeper;
  clientOptions?: ClientOptions;
  /** Limiteur imposé (tests de la synchronisation : parts et temps virtuels). */
  limiter?: RequestLimiter;
}

export const STARTGG_RUNTIME = Symbol("STARTGG_RUNTIME");

/** Registre global : les lectures de matchs y trouvent la mention d'origine d'une source. */
@Global()
@Module({ providers: [ConnectorRegistry], exports: [ConnectorRegistry] })
export class ConnectorRegistryModule {}

/**
 * Connecteurs de sources externes (#56) : start.gg seul livré. Un autre connecteur se branche en
 * s'enregistrant dans `ConnectorRegistry`, sans modifier le cœur (service d'import, routes).
 * Aucune tâche planifiée ni file de tâches dans ce module : les actions viennent d'un
 * administrateur ; la synchronisation planifiée (#57) est dans `src/sync`.
 */
@Module({
  imports: [MatchesModule],
  controllers: [ConnectorsController, ImportedTournamentsController],
  providers: [
    // Lecture unique du jeton au démarrage, jamais journalisé
    { provide: STARTGG_CONFIG, useFactory: (): StartggConfig => loadStartggConfig() },
    { provide: STARTGG_RUNTIME, useValue: {} satisfies StartggRuntime },
    {
      provide: StartggConnector,
      inject: [
        ConnectorRegistry,
        STARTGG_CONFIG,
        STARTGG_RUNTIME,
        Clock,
        SYNC_CONFIG,
        RedisConnections,
      ],
      useFactory: (
        registry: ConnectorRegistry,
        config: StartggConfig,
        runtime: StartggRuntime,
        clock: Clock,
        sync: SyncConfig,
        redis: RedisConnections,
      ) => {
        let client: StartggClient | null = null;
        if (config.token) {
          const msClock = runtime.clock ?? { now: () => clock.now().getTime() };
          const sleeper = runtime.sleeper ?? systemSleeper;
          // Un seul limiteur pour tout le connecteur (un seul jeton pour tout le produit), à deux
          // parts : la synchronisation (#57) ne prend jamais la part réservée à l'administrateur
          const shares = {
            total: STARTGG_RATE_LIMIT.limit,
            sync: sync.budget.syncPerMinute,
            windowMs: STARTGG_RATE_LIMIT.windowMs,
          };
          // Temps virtuel (tests) ou Redis désactivé : fenêtre en mémoire ; sinon fenêtre dans
          // Redis, partagée par toutes les instances
          const limiter: RequestLimiter =
            runtime.limiter ??
            (runtime.clock || !redis.enabled
              ? new BudgetLimiter(shares, msClock, sleeper)
              : new RedisBudgetLimiter(() => redis.get(), shares, msClock, sleeper));
          const transport = runtime.transport ?? new StartggHttpTransport(config.token);
          client = new StartggClient(transport, limiter, sleeper, {
            clock: msClock,
            ...runtime.clientOptions,
          });
        }
        const connector = new StartggConnector(client);
        registry.register(connector);
        return connector;
      },
    },
    { provide: ImportRepository, useClass: PrismaImportRepository },
    ImportService,
    ImportedTournamentsService,
  ],
  // Même chemin d'écriture pour la synchronisation (#57)
  exports: [ImportRepository],
})
export class ConnectorsModule {}
