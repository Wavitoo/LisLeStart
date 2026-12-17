/**
 * Envoi des notifications push (#46) derrière une interface :
 * - `DisabledPushSender` : par défaut (PUSH_ENABLED absent ou false), n'envoie rien ;
 * - `ExpoPushSender` : API publique d'envoi d'Expo par `fetch` (aucune dépendance), utilisée
 *   seulement si PUSH_ENABLED=true ; jeton d'accès facultatif (EXPO_ACCESS_TOKEN) ;
 * - un faux transport dans les tests (test/memory-notifications.ts).
 *
 * Les jetons d'appareil sont des données personnelles : jamais journalisés, jamais dans un
 * message d'erreur.
 */
import { Logger } from "@nestjs/common";
import type { SecretToken } from "../config";

export interface PushMessage {
  /** Jeton d'appareil (donnée personnelle). */
  token: string;
  title: string;
  body: string;
  /** Identifiants seulement (notification, type) : le client relit le détail par l'API. */
  data: Record<string, string>;
}

export interface PushResult {
  /** Jetons refusés définitivement par le service (appareil désinscrit) : à supprimer. */
  invalidTokens: string[];
  /** Échec temporaire (réseau, limite de débit, erreur du service) : réessayer plus tard. */
  retryable: boolean;
}

export abstract class PushSender {
  abstract readonly enabled: boolean;
  abstract send(messages: PushMessage[]): Promise<PushResult>;
}

/** Push désactivé : rien n'est envoyé, rien n'est à réessayer. */
export class DisabledPushSender extends PushSender {
  readonly enabled = false;

  async send(): Promise<PushResult> {
    return { invalidTokens: [], retryable: false };
  }
}

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
/** Limite documentée par Expo pour une requête. */
const EXPO_BATCH = 100;
const TIMEOUT_MS = 10_000;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface ExpoTicket {
  status?: unknown;
  details?: { error?: unknown };
}

/**
 * API d'envoi d'Expo (https://docs.expo.dev/push/sending-notifications/). Un ticket en erreur
 * `DeviceNotRegistered` désigne un jeton à supprimer ; une réponse 429 ou 5xx, une coupure
 * réseau ou un délai dépassé : à réessayer.
 */
export class ExpoPushSender extends PushSender {
  readonly enabled = true;
  private readonly logger = new Logger("PushSender");

  constructor(
    private readonly accessToken: SecretToken | null,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {
    super();
  }

  async send(messages: PushMessage[]): Promise<PushResult> {
    const invalidTokens: string[] = [];
    let retryable = false;
    for (let i = 0; i < messages.length; i += EXPO_BATCH) {
      const batch = messages.slice(i, i + EXPO_BATCH);
      const outcome = await this.sendBatch(batch);
      invalidTokens.push(...outcome.invalidTokens);
      retryable ||= outcome.retryable;
    }
    return { invalidTokens, retryable };
  }

  private async sendBatch(batch: PushMessage[]): Promise<PushResult> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/json",
    };
    if (this.accessToken) headers.authorization = `Bearer ${this.accessToken.reveal()}`;
    let response: Response;
    try {
      response = await this.fetchFn(EXPO_PUSH_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(
          batch.map((m) => ({
            to: m.token,
            title: m.title,
            body: m.body,
            data: m.data,
            sound: "default",
            priority: "high",
            channelId: "default",
          })),
        ),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      this.logger.warn({ event: "push.network_error", count: batch.length });
      return { invalidTokens: [], retryable: true };
    }
    if (response.status === 429 || response.status >= 500) {
      this.logger.warn({ event: "push.service_error", status: response.status });
      return { invalidTokens: [], retryable: true };
    }
    if (!response.ok) {
      // 4xx : requête refusée (jeton d'accès invalide…) ; réessayer ne changerait rien
      this.logger.error({ event: "push.rejected", status: response.status });
      return { invalidTokens: [], retryable: false };
    }
    let tickets: ExpoTicket[] = [];
    try {
      const json = (await response.json()) as { data?: unknown };
      tickets = Array.isArray(json.data) ? (json.data as ExpoTicket[]) : [];
    } catch {
      return { invalidTokens: [], retryable: true };
    }
    const invalidTokens: string[] = [];
    let retryable = false;
    batch.forEach((message, index) => {
      const ticket = tickets[index];
      if (!ticket || ticket.status === "ok") return;
      const error = ticket.details?.error;
      if (error === "DeviceNotRegistered") invalidTokens.push(message.token);
      else if (error === "MessageRateExceeded") retryable = true;
    });
    if (invalidTokens.length > 0) {
      this.logger.log({ event: "push.invalid_tokens", count: invalidTokens.length });
    }
    return { invalidTokens, retryable };
  }
}
