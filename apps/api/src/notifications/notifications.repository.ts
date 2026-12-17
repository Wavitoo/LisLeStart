/**
 * Accès aux notifications et aux appareils (#46). L'outbox s'utilise DANS la transaction de
 * l'action métier ; le dépôt sert la livraison, la boîte de réception et les appareils.
 * Remplacés par des faux en mémoire dans les tests.
 */
import { Injectable } from "@nestjs/common";
import type { NotificationType } from "@lislestart/shared";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/** Ligne à écrire dans l'outbox. */
export interface NewNotification {
  userId: string;
  type: NotificationType;
  payload: Prisma.InputJsonValue;
  /** Anti-doublon par utilisateur ; null : sans dédoublonnage. */
  dedupeKey: string | null;
  createdAt: Date;
}

/**
 * Écriture des notifications dans la transaction de l'action (patron outbox) : si l'action
 * échoue, aucune notification n'existe ; si elle réussit, elles sont en base avant toute
 * livraison. Une ligne dont (userId, dedupeKey) existe déjà est ignorée.
 */
export interface NotificationOutbox {
  /** Renvoie le nombre de lignes réellement créées. */
  insert(rows: NewNotification[]): Promise<number>;
}

/** Outbox Prisma : à construire avec le client de la transaction de l'action (`tx.db`). */
export class PrismaNotificationOutbox implements NotificationOutbox {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async insert(rows: NewNotification[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { count } = await this.db.notification.createMany({
      data: rows.map((r) => ({
        userId: r.userId,
        type: r.type,
        payload: r.payload,
        dedupeKey: r.dedupeKey,
        createdAt: r.createdAt,
      })),
      skipDuplicates: true,
    });
    return count;
  }
}

export interface StoredNotification {
  id: string;
  userId: string;
  type: NotificationType;
  payload: unknown;
  createdAt: Date;
  readAt: Date | null;
  deliveredAt: Date | null;
  attempts: number;
}

export interface StoredDevice {
  id: string;
  userId: string;
  token: string;
  platform: "ANDROID";
  createdAt: Date;
  lastSeenAt: Date;
}

export interface InboxQuery {
  userId: string;
  unreadOnly: boolean;
  /** Identifiant de la dernière notification de la page précédente. */
  cursor: string | null;
  limit: number;
}

export abstract class NotificationsRepository {
  // --- Livraison ---------------------------------------------------------------------------
  /** Notifications à livrer : non livrées, prochain essai dû ; plus anciennes d'abord. */
  abstract pending(now: Date, limit: number): Promise<StoredNotification[]>;
  /**
   * Prend une notification pour cette passe (bail jusqu'à `leaseUntil`) si elle est toujours à
   * livrer ; false si une autre passe l'a déjà prise ou livrée.
   */
  abstract claim(id: string, now: Date, leaseUntil: Date): Promise<boolean>;
  abstract markDelivered(id: string, at: Date, attempts: number): Promise<void>;
  abstract scheduleRetry(id: string, attempts: number, nextAttemptAt: Date): Promise<void>;
  /** Supprime les notifications créées avant `before` ; renvoie le nombre supprimé. */
  abstract purgeBefore(before: Date): Promise<number>;

  // --- Boîte de réception ------------------------------------------------------------------
  /** Plus récentes d'abord (createdAt, id). */
  abstract list(query: InboxQuery): Promise<StoredNotification[]>;
  abstract unreadCount(userId: string): Promise<number>;
  /** Marque comme lues les notifications données (ou toutes) de CET utilisateur seulement. */
  abstract markRead(userId: string, ids: string[] | "all", at: Date): Promise<number>;

  // --- Appareils ---------------------------------------------------------------------------
  abstract devicesOf(userId: string): Promise<StoredDevice[]>;
  /**
   * Enregistre (ou rattache à cet utilisateur) un appareil ; au-delà de `max` appareils, retire
   * les plus anciens (lastSeenAt). Une seule transaction.
   */
  abstract upsertDevice(
    userId: string,
    token: string,
    platform: "ANDROID",
    now: Date,
    max: number,
  ): Promise<StoredDevice>;
  /** Supprime l'appareil s'il appartient à l'utilisateur ; false sinon (404). */
  abstract deleteDevice(userId: string, id: string): Promise<boolean>;
  /** Supprime des jetons refusés par le service push. */
  abstract deleteTokens(tokens: string[]): Promise<number>;
}

const select = {
  id: true,
  userId: true,
  type: true,
  payload: true,
  createdAt: true,
  readAt: true,
  deliveredAt: true,
  attempts: true,
} as const satisfies Prisma.NotificationSelect;

type Row = Prisma.NotificationGetPayload<{ select: typeof select }>;

const toStored = (row: Row): StoredNotification => ({
  ...row,
  type: row.type as NotificationType,
  payload: row.payload as unknown,
});

const deviceSelect = {
  id: true,
  userId: true,
  token: true,
  platform: true,
  createdAt: true,
  lastSeenAt: true,
} as const satisfies Prisma.DeviceTokenSelect;

@Injectable()
export class PrismaNotificationsRepository extends NotificationsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async pending(now: Date, limit: number): Promise<StoredNotification[]> {
    const rows = await this.prisma.notification.findMany({
      where: { deliveredAt: null, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit,
      select,
    });
    return rows.map(toStored);
  }

  async claim(id: string, now: Date, leaseUntil: Date): Promise<boolean> {
    const { count } = await this.prisma.notification.updateMany({
      where: {
        id,
        deliveredAt: null,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      data: { nextAttemptAt: leaseUntil },
    });
    return count === 1;
  }

  async markDelivered(id: string, at: Date, attempts: number): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id, deliveredAt: null },
      data: { deliveredAt: at, attempts, nextAttemptAt: null },
    });
  }

  async scheduleRetry(id: string, attempts: number, nextAttemptAt: Date): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { id, deliveredAt: null },
      data: { attempts, nextAttemptAt },
    });
  }

  async purgeBefore(before: Date): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({
      where: { createdAt: { lt: before } },
    });
    return count;
  }

  async list({ userId, unreadOnly, cursor, limit }: InboxQuery): Promise<StoredNotification[]> {
    // Curseur lu avec l'utilisateur : celui d'un autre compte n'existe pas pour lui
    const after = cursor
      ? await this.prisma.notification.findFirst({
          where: { id: cursor, userId },
          select: { id: true, createdAt: true },
        })
      : null;
    if (cursor && !after) return [];
    const rows = await this.prisma.notification.findMany({
      where: {
        userId,
        ...(unreadOnly ? { readAt: null } : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      select,
    });
    return rows.map(toStored);
  }

  unreadCount(userId: string): Promise<number> {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  async markRead(userId: string, ids: string[] | "all", at: Date): Promise<number> {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(ids === "all" ? {} : { id: { in: ids } }) },
      data: { readAt: at },
    });
    return count;
  }

  devicesOf(userId: string): Promise<StoredDevice[]> {
    return this.prisma.deviceToken.findMany({
      where: { userId },
      orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
      select: deviceSelect,
    });
  }

  upsertDevice(
    userId: string,
    token: string,
    platform: "ANDROID",
    now: Date,
    max: number,
  ): Promise<StoredDevice> {
    return this.prisma.$transaction(async (db) => {
      // Un téléphone qui change de compte : le jeton passe au nouvel utilisateur
      const device = await db.deviceToken.upsert({
        where: { token },
        create: { userId, token, platform, lastSeenAt: now },
        update: { userId, platform, lastSeenAt: now },
        select: deviceSelect,
      });
      const all = await db.deviceToken.findMany({
        where: { userId },
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
        select: { id: true },
      });
      const extra = all.slice(max).map((d) => d.id);
      if (extra.length > 0) await db.deviceToken.deleteMany({ where: { id: { in: extra } } });
      return device;
    });
  }

  async deleteDevice(userId: string, id: string): Promise<boolean> {
    const { count } = await this.prisma.deviceToken.deleteMany({ where: { id, userId } });
    return count === 1;
  }

  async deleteTokens(tokens: string[]): Promise<number> {
    if (tokens.length === 0) return 0;
    const { count } = await this.prisma.deviceToken.deleteMany({
      where: { token: { in: tokens } },
    });
    return count;
  }
}
