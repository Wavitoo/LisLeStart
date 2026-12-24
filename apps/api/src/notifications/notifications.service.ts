/**
 * Socle de notifications (#46), réutilisable par toute fonctionnalité (#32, #44 ensuite).
 *
 * Patron outbox : `notify` écrit les lignes dans la transaction de l'action métier (si l'action
 * échoue, aucune notification n'existe) ; après le COMMIT, `kick` déclenche la tâche de
 * livraison (file BullMQ du planificateur de #57). La tâche est idempotente : chaque
 * notification est prise sous un bail, livrée une fois en temps réel, poussée sur les appareils
 * avec des réessais en backoff exponentiel plafonné. Une passe répétable reprend ce qui reste
 * (Redis indisponible au moment de l'action, redémarrage de l'API).
 */
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import type { AuthUser, NotificationType, NotificationView } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import { Clock } from "../common/clock";
import { RealtimeService } from "../realtime/realtime.service";
import type { SyncScheduler } from "../sync/sync.ports";
import {
  NOTIFICATION_LIMITS,
  NOTIFICATIONS_CONFIG,
  retryDelayMs,
  type NotificationsConfig,
} from "./notifications.config";
import {
  NotificationsRepository,
  type NotificationOutbox,
  type StoredDevice,
  type StoredNotification,
} from "./notifications.repository";
import { renderNotification } from "./notifications.text";
import { PushSender } from "./push";

export const NOTIFICATIONS_SCHEDULER = "NOTIFICATIONS_SCHEDULER";

/** Identifiants des tâches de la file (le planificateur de #57 les appelle « tournoi »). */
export const DELIVERY_JOB = "delivery";
export const RETENTION_JOB = "retention";

export interface InboxPage {
  items: NotificationView[];
  /** Curseur de la page suivante ; null à la fin. */
  nextCursor: string | null;
  unreadCount: number;
}

export interface DeviceView {
  id: string;
  platform: "android";
  createdAt: string;
  lastSeenAt: string;
}

const toView = (n: StoredNotification): NotificationView => {
  const { title, body } = renderNotification(n.type, n.payload);
  return {
    id: n.id,
    type: n.type,
    title,
    body,
    payload: n.payload as NotificationView["payload"],
    createdAt: n.createdAt.toISOString(),
    readAt: n.readAt?.toISOString() ?? null,
  };
};

const toDeviceView = (d: StoredDevice): DeviceView => ({
  id: d.id,
  platform: "android",
  createdAt: d.createdAt.toISOString(),
  lastSeenAt: d.lastSeenAt.toISOString(),
});

@Injectable()
export class NotificationsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("Notifications");

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly realtime: RealtimeService,
    private readonly push: PushSender,
    private readonly clock: Clock,
    @Inject(NOTIFICATIONS_SCHEDULER) private readonly scheduler: SyncScheduler,
    @Inject(NOTIFICATIONS_CONFIG) private readonly config: NotificationsConfig,
  ) {}

  // --- Écriture (outbox) ---------------------------------------------------------------------

  /**
   * Crée une notification par destinataire DANS la transaction de l'action (`outbox`).
   * `dedupeKey` : la même clé ne crée jamais deux lignes pour un même utilisateur (réessai,
   * double clic). Une seule notification par personne et par appel ; au plus
   * `maxRecipientsPerCall` destinataires. Renvoie le nombre de lignes créées.
   */
  async notify(
    outbox: NotificationOutbox,
    userIds: readonly string[],
    type: NotificationType,
    payload: Prisma.InputJsonValue,
    dedupeKey: string | null,
    now: Date = this.clock.now(),
  ): Promise<number> {
    const unique = [...new Set(userIds)].sort();
    if (unique.length > NOTIFICATION_LIMITS.maxRecipientsPerCall) {
      throw new Error(
        `Trop de destinataires pour une notification (${unique.length} > ${NOTIFICATION_LIMITS.maxRecipientsPerCall}).`,
      );
    }
    return outbox.insert(
      unique.map((userId) => ({ userId, type, payload, dedupeKey, createdAt: now })),
    );
  }

  /** Une charge utile différente par destinataire (résumés), même transaction. */
  async notifyEach(
    outbox: NotificationOutbox,
    entries: readonly { userId: string; payload: Prisma.InputJsonValue }[],
    type: NotificationType,
    dedupeKey: string | null,
    now: Date = this.clock.now(),
  ): Promise<number> {
    const seen = new Set<string>();
    const rows = entries.flatMap((e) => {
      if (seen.has(e.userId)) return [];
      seen.add(e.userId);
      return [{ userId: e.userId, type, payload: e.payload, dedupeKey, createdAt: now }];
    });
    if (rows.length > NOTIFICATION_LIMITS.maxRecipientsPerCall) {
      throw new Error("Trop de destinataires pour une notification.");
    }
    return outbox.insert(rows);
  }

  /**
   * À appeler APRÈS le COMMIT : demande une passe de livraison immédiate. Sans planificateur
   * (Redis injoignable), la passe répétable livrera plus tard : jamais d'erreur pour l'action.
   */
  async kick(): Promise<void> {
    if (!this.scheduler.available()) return;
    await this.scheduler.trigger(DELIVERY_JOB).catch(() => {
      this.logger.warn("Livraison des notifications différée (planificateur indisponible).");
    });
  }

  // --- Tâches ----------------------------------------------------------------------------

  async onApplicationBootstrap(): Promise<void> {
    await this.scheduler.start((job) => this.runJob(job));
    this.scheduler.whenAvailable(() => void this.plan());
  }

  /** Tâches répétables (idempotent) : livraison et purge ; rappelé à chaque (re)connexion. */
  async plan(): Promise<void> {
    if (!this.scheduler.available()) return;
    const now = this.clock.now().getTime();
    await Promise.all([
      this.scheduler.schedule(DELIVERY_JOB, NOTIFICATION_LIMITS.deliveryIntervalMs, new Date(now)),
      this.scheduler.schedule(
        RETENTION_JOB,
        NOTIFICATION_LIMITS.retentionIntervalMs,
        new Date(now + 60_000),
      ),
    ]).catch(() => this.logger.warn("Tâches de notification non planifiées (Redis)."));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.scheduler.stop();
  }

  async runJob(job: string): Promise<number> {
    if (job === DELIVERY_JOB) return this.deliverPending();
    if (job === RETENTION_JOB) return this.purgeExpired();
    return 0;
  }

  /**
   * Une passe de livraison. Pour chaque notification due : bail (aucune autre passe ne la
   * prend), temps réel au premier essai seulement, push sur les appareils du destinataire.
   * Push en échec temporaire : nouvel essai après le backoff, jusqu'à `maxAttempts` ; ensuite
   * la notification est close (elle reste dans la boîte de réception). Idempotente.
   */
  async deliverPending(): Promise<number> {
    const now = this.clock.now();
    const batch = await this.repo.pending(now, NOTIFICATION_LIMITS.deliveryBatch);
    let delivered = 0;
    for (const n of batch) {
      const lease = new Date(now.getTime() + NOTIFICATION_LIMITS.claimLeaseMs);
      if (!(await this.repo.claim(n.id, now, lease))) continue;
      const view = toView(n);
      const attempts = n.attempts + 1;
      if (n.attempts === 0) {
        const unreadCount = await this.repo.unreadCount(n.userId);
        this.realtime.notification(n.userId, { notification: view, unreadCount });
      }
      let retry = false;
      if (this.push.enabled) {
        const devices = await this.repo.devicesOf(n.userId);
        if (devices.length > 0) {
          const result = await this.push.send(
            devices.map((d) => ({
              token: d.token,
              title: view.title,
              body: view.body,
              data: { notificationId: n.id, type: n.type },
            })),
          );
          const removed = await this.repo.deleteTokens(result.invalidTokens);
          if (removed > 0) this.logger.log({ event: "devices.removed_invalid", count: removed });
          retry = result.retryable;
        }
      }
      if (retry && attempts < NOTIFICATION_LIMITS.maxAttempts) {
        await this.repo.scheduleRetry(
          n.id,
          attempts,
          new Date(now.getTime() + retryDelayMs(attempts)),
        );
        continue;
      }
      if (retry) this.logger.warn({ event: "notification.push_abandoned", attempts });
      await this.repo.markDelivered(n.id, now, attempts);
      delivered += 1;
    }
    return delivered;
  }

  /** Conservation : supprime les notifications plus anciennes que `retentionDays`. */
  async purgeExpired(): Promise<number> {
    const before = new Date(this.clock.now().getTime() - this.config.retentionDays * 86_400_000);
    const count = await this.repo.purgeBefore(before);
    if (count > 0) this.logger.log({ event: "notifications.purged", count });
    return count;
  }

  // --- Boîte de réception -------------------------------------------------------------------

  async inbox(
    user: AuthUser,
    query: { unread: boolean; cursor: string | null; limit: number },
  ): Promise<InboxPage> {
    const rows = await this.repo.list({
      userId: user.id,
      unreadOnly: query.unread,
      cursor: query.cursor,
      limit: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map(toView),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
      unreadCount: await this.repo.unreadCount(user.id),
    };
  }

  async unreadCount(user: AuthUser): Promise<{ unreadCount: number }> {
    return { unreadCount: await this.repo.unreadCount(user.id) };
  }

  async markRead(
    user: AuthUser,
    body: { ids?: string[]; all?: true },
  ): Promise<{ updated: number; unreadCount: number }> {
    const ids = body.all ? "all" : (body.ids ?? []);
    if (ids !== "all" && ids.length === 0) {
      throw new BadRequestException("Indique ids ou all: true.");
    }
    const updated = await this.repo.markRead(user.id, ids, this.clock.now());
    return { updated, unreadCount: await this.repo.unreadCount(user.id) };
  }

  // --- Appareils -----------------------------------------------------------------------------

  async registerDevice(
    user: AuthUser,
    body: { token: string; platform: "android" },
  ): Promise<DeviceView> {
    const device = await this.repo.upsertDevice(
      user.id,
      body.token,
      "ANDROID",
      this.clock.now(),
      NOTIFICATION_LIMITS.maxDevicesPerUser,
    );
    // Aucun jeton dans la réponse ni dans les journaux
    return toDeviceView(device);
  }

  async deleteDevice(user: AuthUser, id: string): Promise<void> {
    if (!(await this.repo.deleteDevice(user.id, id))) {
      throw new NotFoundException("Appareil introuvable.");
    }
  }
}
