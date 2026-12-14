/**
 * Transport HTTP réel vers l'API GraphQL de start.gg, derrière l'interface `StartggTransport`
 * de #58 (les tests utilisent le faux transport : ce fichier n'est jamais exécuté en test
 * avec le vrai `fetch`).
 *
 * - Adresse FIXE (`STARTGG_API_URL`) : jamais dérivée d'une requête ni d'une URL collée.
 * - En-tête `Authorization: Bearer <jeton>` ; le jeton n'est lu qu'ici, jamais journalisé.
 * - Délai d'attente par AbortController ; aucun suivi de redirection ; corps borné en taille.
 */
import type { SecretToken } from "../../config";
import { UpstreamError } from "../connector.errors";
import type { StartggRequest, StartggResponse, StartggTransport } from "./startgg.transport";

/** Point d'entrée documenté (developer.start.gg, « Sending requests »). */
export const STARTGG_API_URL = "https://api.start.gg/gql/alpha";
export const STARTGG_TIMEOUT_MS = 15_000;
/** Une page de sets bien formée pèse quelques centaines de kio : 5 Mio est une marge large. */
export const STARTGG_MAX_BODY_BYTES = 5 * 1024 * 1024;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpTransportOptions {
  /** Remplaçable uniquement par la configuration des tests (jamais par une requête). */
  url?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
  /** Horloge de mesure de la latence. */
  now?: () => number;
}

export class StartggHttpTransport implements StartggTransport {
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(
    private readonly token: SecretToken,
    options: HttpTransportOptions = {},
  ) {
    this.url = options.url ?? STARTGG_API_URL;
    this.timeoutMs = options.timeoutMs ?? STARTGG_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  async execute(request: StartggRequest): Promise<StartggResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const started = this.now();
    try {
      const response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token.reveal()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          operationName: request.operationName,
          query: request.query,
          variables: request.variables,
        }),
        redirect: "error",
        signal: controller.signal,
      });
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > STARTGG_MAX_BODY_BYTES) {
        throw new UpstreamError(
          "Réponse de start.gg trop volumineuse : import interrompu.",
          "too_large",
        );
      }
      const text = await response.text();
      if (Buffer.byteLength(text) > STARTGG_MAX_BODY_BYTES) {
        throw new UpstreamError(
          "Réponse de start.gg trop volumineuse : import interrompu.",
          "too_large",
        );
      }
      let body: unknown = text;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        // Corps non JSON : laissé en texte, le client le traitera comme mal formé
      }
      const retryAfter = response.headers.get("retry-after");
      return {
        status: response.status,
        headers: retryAfter === null ? {} : { "retry-after": retryAfter },
        body,
        latencyMs: this.now() - started,
      };
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      // Message écrit ici : l'erreur d'origine (qui pourrait citer la requête) n'est pas reprise
      throw controller.signal.aborted
        ? new UpstreamError(
            "start.gg ne répond pas (délai dépassé). Réessaie plus tard.",
            "timeout",
          )
        : new UpstreamError("Connexion à start.gg impossible. Réessaie plus tard.", "network");
    } finally {
      clearTimeout(timer);
    }
  }
}
