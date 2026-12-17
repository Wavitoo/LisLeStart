/**
 * Configuration des notifications (#46), lue une fois au démarrage. Noms des variables
 * seulement dans `.env.example` : aucune valeur n'est jamais écrite dans le dépôt.
 */
import { z } from "zod";
import { SecretToken } from "../config";

/** Bornes fixes du socle (documentées dans docs/notifications.md). */
export const NOTIFICATION_LIMITS = {
  /** Appareils enregistrés par utilisateur : au-delà, le plus ancien (lastSeenAt) est retiré. */
  maxDevicesPerUser: 5,
  /** Notifications livrées par passe de la tâche. */
  deliveryBatch: 100,
  /** Essais de livraison push avant abandon (la notification reste dans la boîte). */
  maxAttempts: 8,
  /** Backoff exponentiel : 30 s, 60 s, 2 min… plafonné à 15 min. */
  backoffBaseMs: 30_000,
  backoffMaxMs: 15 * 60_000,
  /** Bail d'une notification prise par une passe (évite deux livraisons simultanées). */
  claimLeaseMs: 2 * 60_000,
  /** Passe de livraison de secours (reprise après une panne de Redis ou un redémarrage). */
  deliveryIntervalMs: 30_000,
  /** Purge des anciennes notifications. */
  retentionIntervalMs: 6 * 60 * 60_000,
  /** Taille maximale d'une page de la boîte de réception. */
  pageMax: 50,
  /** Destinataires d'un seul appel à notify (limite par appel). */
  maxRecipientsPerCall: 500,
  /** Matchs détaillés dans un résumé de reprogrammation. */
  digestMax: 10,
  /** Identifiants acceptés par POST /notifications/read. */
  readMaxIds: 100,
} as const;

export interface NotificationsConfig {
  /** false par défaut : aucun envoi push, la boîte de réception et le temps réel fonctionnent. */
  pushEnabled: boolean;
  /** Jeton d'accès du service push (Expo) ; facultatif, jamais journalisé. */
  expoAccessToken: SecretToken | null;
  /** Conservation des notifications, en jours. */
  retentionDays: number;
}

const fields = z.object({
  PUSH_ENABLED: z.enum(["true", "false", ""]).default(""),
  NOTIFICATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(90),
});

export function loadNotificationsConfig(env: NodeJS.ProcessEnv = process.env): NotificationsConfig {
  const parsed = fields.safeParse({
    PUSH_ENABLED: env.PUSH_ENABLED?.trim().toLowerCase() ?? "",
    NOTIFICATION_RETENTION_DAYS: env.NOTIFICATION_RETENTION_DAYS?.trim() || undefined,
  });
  if (!parsed.success) {
    throw new Error(
      "Configuration des notifications invalide : PUSH_ENABLED vaut true ou false, " +
        "NOTIFICATION_RETENTION_DAYS un nombre de jours entre 1 et 365.",
    );
  }
  const raw = env.EXPO_ACCESS_TOKEN?.trim() ?? "";
  return {
    pushEnabled: parsed.data.PUSH_ENABLED === "true",
    expoAccessToken: raw === "" ? null : new SecretToken(raw),
    retentionDays: parsed.data.NOTIFICATION_RETENTION_DAYS,
  };
}

export const NOTIFICATIONS_CONFIG = Symbol("NOTIFICATIONS_CONFIG");

/** Délai avant le prochain essai : base × 2^(essais − 1), plafonné. */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(
    NOTIFICATION_LIMITS.backoffMaxMs,
    NOTIFICATION_LIMITS.backoffBaseMs * 2 ** Math.min(exponent, 20),
  );
}
