/**
 * Planificateur BullMQ (#57) : une tâche répétable par tournoi (`upsertJobScheduler`, idempotent :
 * le rappeler change l'intervalle), données de tâche = identifiant du tournoi SEULEMENT.
 *
 * Concurrence du worker : 1. Toutes les requêtes passent par le même limiteur, l'une après
 * l'autre : deux passes en parallèle n'iraient pas plus vite, elles se partageraient la même
 * part du budget et multiplieraient les transactions. Le worker ne tourne que s'il y a une
 * synchronisation active, avec une attente longue entre deux lectures de la file : Redis gratuit
 * (Upstash) compte chaque commande.
 */
import { Logger } from "@nestjs/common";
import { Queue, Worker } from "bullmq";
import type { RedisConnections } from "./redis.adapters";
import { SchedulerUnavailableError, SyncScheduler, type SyncHandler } from "./sync.ports";

const QUEUE = "seedline-startgg-sync";

export class BullMqSyncScheduler extends SyncScheduler {
  private readonly logger = new Logger("SyncScheduler");
  private queue: Queue | null = null;
  private worker: Worker | null = null;
  private handler: SyncHandler | null = null;

  /**
   * `queue` : file BullMQ ; le check-in (#32) a la sienne (`seedline-checkin`), avec le même
   * fonctionnement. Les identifiants de tâche sont préfixés par `prefix`.
   */
  constructor(
    private readonly redis: RedisConnections,
    private readonly queueName: string = QUEUE,
    private readonly prefix: string = "sync",
  ) {
    super();
  }

  private schedulerId(tournamentId: string): string {
    return `${this.prefix}-${tournamentId}`;
  }

  available(): boolean {
    return this.redis.isReady();
  }

  async start(handler: SyncHandler): Promise<void> {
    this.handler = handler;
  }

  override whenAvailable(listener: () => void): void {
    if (!this.redis.enabled) return;
    this.redis.readyListeners.push(listener);
    if (this.redis.isReady()) listener();
    else this.redis.get(); // lance la connexion si personne ne l'a encore fait
  }

  async schedule(tournamentId: string, everyMs: number, firstRunAt: Date): Promise<void> {
    const queue = this.ensureQueue();
    await queue.upsertJobScheduler(
      this.schedulerId(tournamentId),
      { every: Math.round(everyMs), startDate: firstRunAt },
      {
        name: "pass",
        data: { tournamentId },
        opts: { removeOnComplete: true, removeOnFail: 50 },
      },
    );
    this.ensureWorker();
  }

  async unschedule(tournamentId: string): Promise<void> {
    await this.ensureQueue().removeJobScheduler(this.schedulerId(tournamentId));
  }

  async trigger(tournamentId: string): Promise<void> {
    const queue = this.ensureQueue();
    // Identifiant fixe : un second déclenchement avant le passage du premier est ignoré
    await queue.add(
      "manual",
      { tournamentId },
      {
        jobId:
          this.prefix === "sync"
            ? `manual-${tournamentId}`
            : `${this.prefix}-manual-${tournamentId}`,
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
    this.ensureWorker();
  }

  async stop(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
    await this.queue?.close().catch(() => undefined);
    this.worker = null;
    this.queue = null;
  }

  private ensureQueue(): Queue {
    if (!this.redis.enabled || !this.redis.isReady()) throw new SchedulerUnavailableError();
    this.queue ??= new Queue(this.queueName, { connection: this.redis.bullOptions() });
    return this.queue;
  }

  private ensureWorker(): void {
    if (this.worker || !this.handler) return;
    const handler = this.handler;
    this.worker = new Worker(
      this.queueName,
      async (job) => {
        const id = (job.data as { tournamentId?: unknown }).tournamentId;
        if (typeof id === "string") await handler(id);
      },
      {
        connection: this.redis.bullOptions(),
        concurrency: 1,
        drainDelay: 30,
        stalledInterval: 120_000,
      },
    );
    this.worker.on("error", () => this.logger.warn("Worker de synchronisation : erreur Redis."));
  }
}
