/**
 * Conservation des preuves (#44). Une tâche répétable (planificateur de #57 : BullMQ sur sa
 * propre file, ou en mémoire sans Redis) supprime :
 * - les preuves expirées (clôture du litige + EVIDENCE_RETENTION_DAYS) : le fichier, puis la
 *   ligne, avec une trace « dispute.evidence.expired » ;
 * - les fichiers sans ligne en base (orphelins : envoi interrompu, tournoi supprimé ou purgé),
 *   plus vieux que EVIDENCE_ORPHAN_GRACE_MINUTES pour ne pas toucher un envoi en cours.
 * Idempotente : la relancer ne supprime rien de plus. Planifiée au démarrage (reprise après un
 * redémarrage) et après chaque purge de tournoi (#56).
 */
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { TournamentPurgeListeners } from "../connectors/import/source-data-hooks";
import { MatchesRepository } from "../matches/matches.repository";
import type { SyncScheduler } from "../sync/sync.ports";
import { DISPUTES_CONFIG, type DisputesConfig } from "./disputes.config";
import { DisputesStore } from "./disputes.store";
import { EvidenceStorage } from "./evidence/evidence-storage";

export const EVIDENCE_SCHEDULER = Symbol("EVIDENCE_SCHEDULER");

/** Identifiant de l'unique tâche répétable. */
export const RETENTION_JOB = "evidence-retention";

const BATCH = 100;

export interface SweepReport {
  expired: number;
  orphans: number;
}

@Injectable()
export class EvidenceRetentionService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("EvidenceRetention");

  constructor(
    private readonly matches: MatchesRepository,
    private readonly store: DisputesStore,
    private readonly storage: EvidenceStorage,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(DISPUTES_CONFIG) private readonly config: DisputesConfig,
    @Inject(EVIDENCE_SCHEDULER) private readonly scheduler: SyncScheduler,
    private readonly purge: TournamentPurgeListeners,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.purge.listeners.push(() => this.sweepOrphans().then(() => undefined));
    await this.scheduler.start(() => this.sweep());
    this.scheduler.whenAvailable(() => void this.plan());
  }

  async onApplicationShutdown(): Promise<void> {
    await this.scheduler.stop();
  }

  /** Planifie la tâche (idempotent) ; premier passage tout de suite : reprise au démarrage. */
  async plan(): Promise<boolean> {
    if (!this.scheduler.available()) {
      this.logger.warn("Planificateur indisponible : nettoyage des preuves différé.");
      return false;
    }
    try {
      await this.scheduler.schedule(RETENTION_JOB, this.config.sweepIntervalMs, this.clock.now());
      return true;
    } catch {
      this.logger.warn("Planification du nettoyage des preuves impossible.");
      return false;
    }
  }

  /** Un passage complet : preuves expirées, puis fichiers orphelins. */
  async sweep(): Promise<SweepReport> {
    const expired = await this.sweepExpired();
    const orphans = await this.sweepOrphans();
    if (expired + orphans > 0) {
      this.logger.log({ event: "evidence.swept", expired, orphans });
    }
    return { expired, orphans };
  }

  /** Preuves expirées : fichier supprimé d'abord, puis la ligne (une reprise finit le travail). */
  async sweepExpired(): Promise<number> {
    let total = 0;
    for (;;) {
      const now = this.clock.now();
      const batch = await this.matches.transaction(async (tx) => {
        const scope = this.store.scope(tx);
        return scope ? scope.expiredEvidence(now, BATCH) : [];
      });
      if (batch.length === 0) return total;
      for (const e of batch) if (e.storageKey) await this.storage.delete(e.storageKey);
      await this.matches.transaction(async (tx) => {
        const scope = this.store.scope(tx);
        if (!scope) return;
        for (const e of batch) {
          if (!(await scope.deleteEvidence(e.id))) continue;
          await this.audit.record(
            {
              actorId: null,
              action: "dispute.evidence.expired",
              target: `dispute:${e.disputeId}`,
              after: {
                evidenceId: e.id,
                teamId: e.teamId,
                kind: e.kind,
                ...(e.sha256 ? { sha256: e.sha256 } : {}),
              },
            },
            tx.db,
          );
          total += 1;
        }
      });
      if (batch.length < BATCH) return total;
    }
  }

  /** Fichiers sans ligne en base, plus vieux que le délai de grâce. */
  async sweepOrphans(): Promise<number> {
    const limit = this.clock.now().getTime() - this.config.orphanGraceMs;
    const candidates = (await this.storage.list()).filter((o) => o.createdAt.getTime() <= limit);
    let removed = 0;
    for (let i = 0; i < candidates.length; i += BATCH) {
      const keys = candidates.slice(i, i + BATCH).map((o) => o.key);
      const kept = await this.matches.transaction(async (tx) => {
        const scope = this.store.scope(tx);
        return scope ? scope.existingStorageKeys(keys) : new Set(keys);
      });
      for (const key of keys) {
        if (kept.has(key)) continue;
        await this.storage.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
