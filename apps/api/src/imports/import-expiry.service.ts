/**
 * Expiration des aperçus d'import (#47). Une tâche répétable (planificateur de #57 : BullMQ sur sa
 * propre file, ou en mémoire sans Redis) passe les aperçus échus en EXPIRED et efface leurs
 * lignes, avec une trace « import.expired ». Idempotente ; planifiée au démarrage (reprise
 * après un redémarrage). Un aperçu échu non encore balayé ne peut de toute façon plus être
 * validé (409 preview_expired) : la tâche ne fait que libérer les données.
 */
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { Clock } from "../common/clock";
import type { SyncScheduler } from "../sync/sync.ports";
import { IMPORTS_CONFIG, type ImportsConfig } from "./imports.config";
import { ImportsService } from "./imports.service";

export const IMPORT_SCHEDULER = Symbol("IMPORT_SCHEDULER");

/** Identifiant de l'unique tâche répétable. */
export const IMPORT_EXPIRY_JOB = "import-expiry";

@Injectable()
export class ImportExpiryService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("ImportExpiry");

  constructor(
    private readonly imports: ImportsService,
    private readonly clock: Clock,
    @Inject(IMPORTS_CONFIG) private readonly config: ImportsConfig,
    @Inject(IMPORT_SCHEDULER) private readonly scheduler: SyncScheduler,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.scheduler.start(() => this.sweep());
    this.scheduler.whenAvailable(() => void this.plan());
  }

  /** Tâche répétable (idempotent) ; rappelée à chaque (re)connexion de Redis. */
  async plan(): Promise<void> {
    if (!this.scheduler.available()) {
      this.logger.warn("Planificateur indisponible : expiration des aperçus d'import différée.");
      return;
    }
    try {
      await this.scheduler.schedule(
        IMPORT_EXPIRY_JOB,
        this.config.sweepIntervalMs,
        this.clock.now(),
      );
    } catch {
      this.logger.warn("Planification de l'expiration des aperçus d'import impossible.");
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.scheduler.stop();
  }

  /** Un passage : tous les aperçus échus, par paquets de 100. */
  async sweep(): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.imports.expireDue(100);
      total += count;
      if (count < 100) return total;
    }
  }
}
