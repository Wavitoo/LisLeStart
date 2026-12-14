/**
 * Client GraphQL start.gg : limite de requêtes, nouvelles tentatives, pagination et réduction
 * de la taille de page. Il n'envoie que les documents de `startgg.queries.ts` (liste blanche).
 *
 * Rien n'y est journalisé à part le nom de l'opération, le statut et le numéro d'essai :
 * jamais d'en-tête, de jeton ni de corps de réponse.
 */
import { Logger } from "@nestjs/common";
import { UpstreamError } from "../connector.errors";
import {
  backoffDelay,
  DEFAULT_BACKOFF,
  type BackoffPolicy,
  type SlidingWindowLimiter,
  type Sleeper,
} from "../rate-limiter";
import { STARTGG_QUERIES, type StartggOperation } from "./startgg.queries";
import type { StartggResponse, StartggTransport } from "./startgg.transport";

/** start.gg : au plus 1000 objets par requête, objets imbriqués compris. */
export const STARTGG_MAX_OBJECTS = 1000;
/** Part de la limite d'objets visée par une page (marge pour les champs nuls ou imprévus). */
export const OBJECT_BUDGET_RATIO = 0.8;
/** Divisions par deux de la taille de page après « complexité trop élevée ». */
export const MAX_PAGE_SHRINKS = 3;

/**
 * Objets estimés par nœud de chaque liste paginée, d'après les documents de la liste blanche
 * (un objet par nœud, plus chaque objet imbriqué) :
 * - set : set + phaseGroup + 2 emplacements × (slot, entrant, standing, stats, score)
 *   + 9 manches au plus × (manche, stage, 2 sélections × (sélection, entrant, character)) = 84 ;
 * - inscrit : inscrit + 4 phases au plus × (seed, phase) = 9 ;
 * - classement : nœud + entrant = 2 ; groupe de phase : 1.
 */
export const OBJECTS_PER_NODE = { sets: 84, entrants: 9, standings: 2, phaseGroups: 1 } as const;

export type PagedList = keyof typeof OBJECTS_PER_NODE;

/** Taille de page qui reste sous `OBJECT_BUDGET_RATIO` × 1000 objets. */
export function pageSizeFor(list: PagedList): number {
  return Math.max(
    1,
    Math.floor((STARTGG_MAX_OBJECTS * OBJECT_BUDGET_RATIO) / OBJECTS_PER_NODE[list]),
  );
}

/** Réponse refusée parce que la requête demande trop d'objets. */
export class ComplexityError extends UpstreamError {}

export interface ClientOptions {
  backoff?: BackoffPolicy;
  /** Tailles de page imposées (tests : celles des fixtures). */
  pageSizes?: Partial<Record<PagedList, number>>;
}

interface PageInfo {
  total: number;
  totalPages: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type Outcome =
  | { kind: "ok"; data: Record<string, unknown> }
  | { kind: "rate_limited"; retryAfter: number | null }
  | { kind: "complexity" }
  | { kind: "unauthorized" }
  | { kind: "server" }
  | { kind: "graphql" }
  | { kind: "malformed" };

/** Interprète une réponse ; ne recopie jamais son texte (il pourrait contenir n'importe quoi). */
export function classify(response: StartggResponse): Outcome {
  const { status, body } = response;
  const message = isRecord(body) && typeof body.message === "string" ? body.message : "";
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
  const errorText = [
    message,
    ...errors.map((e) => (isRecord(e) && typeof e.message === "string" ? e.message : "")),
  ].join(" ");
  const retryAfterHeader = response.headers["retry-after"];
  const retryAfter =
    retryAfterHeader !== undefined && /^\d+$/.test(retryAfterHeader.trim())
      ? Number(retryAfterHeader)
      : null;

  // start.gg ne documente pas le statut de ces refus : on regarde aussi le message
  if (status === 429 || /rate limit/i.test(errorText)) return { kind: "rate_limited", retryAfter };
  if (/complexity/i.test(errorText)) return { kind: "complexity" };
  if (status === 401 || status === 403) return { kind: "unauthorized" };
  if (status >= 500) return { kind: "server" };
  if (status !== 200 || !isRecord(body)) return { kind: "malformed" };
  if (errors.length > 0) return { kind: "graphql" };
  if (!isRecord(body.data)) return { kind: "malformed" };
  return { kind: "ok", data: body.data };
}

export class StartggClient {
  private readonly logger = new Logger("StartggClient");
  private readonly backoff: BackoffPolicy;
  private readonly pageSizes: Record<PagedList, number>;

  constructor(
    private readonly transport: StartggTransport,
    private readonly limiter: SlidingWindowLimiter,
    private readonly sleeper: Sleeper,
    options: ClientOptions = {},
  ) {
    this.backoff = options.backoff ?? DEFAULT_BACKOFF;
    this.pageSizes = {
      sets: options.pageSizes?.sets ?? pageSizeFor("sets"),
      entrants: options.pageSizes?.entrants ?? pageSizeFor("entrants"),
      standings: options.pageSizes?.standings ?? pageSizeFor("standings"),
      phaseGroups: options.pageSizes?.phaseGroups ?? pageSizeFor("phaseGroups"),
    };
  }

  pageSize(list: PagedList): number {
    return this.pageSizes[list];
  }

  /**
   * Une requête de la liste blanche. Limite de requêtes respectée avant CHAQUE essai ; reprise
   * avec attente exponentielle bornée après « limite dépassée » ou une erreur du serveur.
   * @throws ComplexityError, UpstreamError (messages sans valeur sensible)
   */
  async query(
    operation: StartggOperation,
    variables: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    for (let attempt = 1; ; attempt++) {
      await this.limiter.acquire();
      const response = await this.transport.execute({
        operationName: operation,
        query: STARTGG_QUERIES[operation],
        variables,
      });
      const outcome = classify(response);
      if (outcome.kind === "ok") return outcome.data;
      this.logger.warn(
        `start.gg ${operation} : refus « ${outcome.kind} » (statut ${response.status}, essai ${attempt}).`,
      );
      switch (outcome.kind) {
        case "rate_limited":
        case "server":
          if (attempt >= this.backoff.maxAttempts) {
            throw new UpstreamError(
              outcome.kind === "rate_limited"
                ? "start.gg limite le nombre de requêtes : réessaie dans quelques minutes."
                : "start.gg rencontre une erreur. Réessaie plus tard.",
            );
          }
          await this.sleeper.sleep(
            backoffDelay(
              attempt,
              this.backoff,
              outcome.kind === "rate_limited" ? outcome.retryAfter : null,
            ),
          );
          continue;
        case "complexity":
          throw new ComplexityError("Requête trop lourde pour start.gg.");
        case "unauthorized":
          throw new UpstreamError(
            "start.gg a refusé le jeton du serveur : vérifie sa configuration (STARTGG_API_TOKEN).",
          );
        case "graphql":
          throw new UpstreamError("start.gg a renvoyé une erreur pour cette requête.");
        case "malformed":
          throw new UpstreamError("Réponse de start.gg illisible ou inattendue.");
      }
    }
  }

  /**
   * Toutes les pages d'une liste. Taille de page calculée pour rester sous la limite d'objets ;
   * divisée par deux (au plus `MAX_PAGE_SHRINKS` fois) si la source signale une complexité
   * trop élevée. `onTotal` peut interrompre (plafond d'import) dès la première page.
   */
  async paginate(
    operation: StartggOperation,
    variables: Record<string, unknown>,
    list: PagedList,
    extract: (data: Record<string, unknown>) => unknown,
    onTotal?: (total: number) => void,
  ): Promise<unknown[]> {
    let perPage = this.pageSizes[list];
    let shrinks = 0;
    const nodes: unknown[] = [];
    let page = 1;
    for (;;) {
      let data: Record<string, unknown>;
      try {
        data = await this.query(operation, { ...variables, page, perPage });
      } catch (error) {
        if (error instanceof ComplexityError && shrinks < MAX_PAGE_SHRINKS && perPage > 1) {
          shrinks += 1;
          // Reprendre au même élément avec des pages deux fois plus petites
          const fetched = nodes.length;
          perPage = Math.max(1, Math.floor(perPage / 2));
          page = Math.floor(fetched / perPage) + 1;
          nodes.length = (page - 1) * perPage;
          continue;
        }
        if (error instanceof ComplexityError) {
          throw new UpstreamError("Requête trop lourde pour start.gg, même en petites pages.");
        }
        throw error;
      }
      const connection = extract(data);
      if (connection === null) return nodes;
      if (!isRecord(connection) || !Array.isArray(connection.nodes)) {
        throw new UpstreamError("Réponse de start.gg illisible ou inattendue.");
      }
      const info = readPageInfo(connection.pageInfo);
      if (page === 1 && info) onTotal?.(info.total);
      nodes.push(...connection.nodes);
      const lastPage = info ? page >= info.totalPages : connection.nodes.length < perPage;
      if (lastPage || connection.nodes.length === 0) return nodes;
      page += 1;
    }
  }
}

function readPageInfo(value: unknown): PageInfo | null {
  if (!isRecord(value)) return null;
  const { total, totalPages } = value;
  if (typeof total !== "number" || typeof totalPages !== "number") return null;
  return { total, totalPages };
}
