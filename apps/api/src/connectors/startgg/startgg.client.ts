/**
 * Client GraphQL start.gg : limite de requêtes, nouvelles tentatives, pagination et réduction
 * de la taille de page. Il n'envoie que les documents de `startgg.queries.ts` (liste blanche).
 *
 * Rien n'y est journalisé à part le nom de l'opération, le statut et le numéro d'essai :
 * jamais d'en-tête, de jeton ni de corps de réponse.
 */
import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import { UpstreamError, type UpstreamCode } from "../connector.errors";
import {
  backoffDelay,
  DEFAULT_BACKOFF,
  jitteredBackoff,
  type BackoffPolicy,
  type MsClock,
  type QuotaUsage,
  type RequestLimiter,
  type Sleeper,
} from "../rate-limiter";
import type { CacheClass, CachedResponse, RequestContext } from "../request-context";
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
  /** Horloge du cache (âge des réponses) ; par défaut l'heure du système. */
  clock?: MsClock;
}

/** Erreurs après lesquelles une copie périmée du cache peut être servie (jamais un refus). */
const STALE_ALLOWED: ReadonlySet<UpstreamCode> = new Set([
  "rate_limited",
  "server",
  "timeout",
  "network",
]);

/** Clé de cache : hachage de l'opération et de ses variables. Jamais de jeton ni d'en-tête. */
export function cacheKey(operation: string, variables: Record<string, unknown>): string {
  return createHash("sha256")
    .update(`${operation}\n${canonical(variables)}`)
    .digest("hex");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Type de réponse pour le cache : introuvable (racine nulle), sets tous terminés (état 3),
 * sets en cours, structure. Les recherches ne passent jamais par le cache (conditions C3).
 */
export function cacheClassOf(
  operation: StartggOperation,
  data: Record<string, unknown>,
): CacheClass {
  const root = Object.values(data)[0];
  if (root === null || root === undefined) return "not_found";
  if (operation === "EventSets" || operation === "EventSetsUpdatedSince") {
    const sets = isRecord(root) && isRecord(root.sets) ? root.sets.nodes : null;
    const nodes = Array.isArray(sets) ? sets : [];
    return nodes.length > 0 && nodes.every((n) => isRecord(n) && n.state === 3)
      ? "settled"
      : "live";
  }
  return "structure";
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

  private readonly clock: MsClock;
  /** Requêtes identiques en cours (avec cache) : une seule part réellement. */
  private readonly inflight = new Map<string, Promise<Record<string, unknown>>>();

  constructor(
    private readonly transport: StartggTransport,
    private readonly limiter: RequestLimiter,
    private readonly sleeper: Sleeper,
    options: ClientOptions = {},
  ) {
    this.clock = options.clock ?? { now: () => Date.now() };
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

  /** Quota restant du limiteur, ou null si le limiteur ne sait pas le lire. */
  quota(): Promise<QuotaUsage | null> {
    return this.limiter.usage?.() ?? Promise.resolve(null);
  }

  /**
   * Une requête de la liste blanche. Limite de requêtes respectée avant CHAQUE essai ; reprise
   * avec attente exponentielle bornée après « limite dépassée » ou une erreur du serveur.
   * Avec un contexte (synchronisation) : part « sync » du limiteur, cache (fraîcheur par type,
   * requêtes identiques regroupées, copie périmée servie si la source est en panne, jamais si le
   * jeton est refusé), gigue et nouvel essai après une erreur réseau.
   * @throws ComplexityError, UpstreamError (messages sans valeur sensible, avec un code)
   */
  async query(
    operation: StartggOperation,
    variables: Record<string, unknown>,
    context?: RequestContext,
  ): Promise<Record<string, unknown>> {
    const cache = context?.cache;
    if (!cache || operation === "SearchTournaments")
      return this.fetch(operation, variables, context);

    const key = cacheKey(operation, variables);
    const cached = await cache.store.get(key).catch(() => null);
    const now = this.clock.now();
    const age = cached ? now - cached.storedAt : Infinity;
    if (
      cached &&
      age < cache.policy.freshMs[cached.cacheClass] &&
      !context.alwaysFresh?.has(operation)
    ) {
      if (context.stats) context.stats.cacheHits += 1;
      return structuredClone(cached.data);
    }

    let pending = this.inflight.get(key);
    if (pending) {
      if (context.stats) context.stats.cacheHits += 1;
    } else {
      pending = this.fetch(operation, variables, context).then(async (data) => {
        const cacheClass = cacheClassOf(operation, data);
        const entry: CachedResponse = { storedAt: this.clock.now(), cacheClass, data };
        await cache.store
          .set(key, entry, cache.policy.freshMs[cacheClass] + cache.policy.staleMaxMs, cache.tags)
          .catch(() => undefined);
        return data;
      });
      this.inflight.set(key, pending);
      void pending.finally(() => this.inflight.delete(key)).catch(() => undefined);
    }
    try {
      return structuredClone(await pending);
    } catch (error) {
      // stale-if-error : panne passagère de la source, copie encore assez récente
      if (
        cached &&
        error instanceof UpstreamError &&
        STALE_ALLOWED.has(error.code) &&
        age <= cache.policy.freshMs[cached.cacheClass] + cache.policy.staleMaxMs
      ) {
        if (context.stats) {
          context.stats.staleAgeMs = Math.max(context.stats.staleAgeMs ?? 0, age);
        }
        this.logger.warn(`start.gg ${operation} : copie du cache servie (source indisponible).`);
        return structuredClone(cached.data);
      }
      throw error;
    }
  }

  private async fetch(
    operation: StartggOperation,
    variables: Record<string, unknown>,
    context?: RequestContext,
  ): Promise<Record<string, unknown>> {
    const maxAttempts = context?.backoff?.policy.maxAttempts ?? this.backoff.maxAttempts;
    const delay = (attempt: number, retryAfter: number | null) =>
      context?.backoff
        ? jitteredBackoff(attempt, context.backoff.policy, context.backoff.random, retryAfter)
        : backoffDelay(attempt, this.backoff, retryAfter);
    for (let attempt = 1; ; attempt++) {
      await this.limiter.acquire(context?.kind ?? "admin");
      if (context?.stats) context.stats.requests += 1;
      let response: StartggResponse;
      try {
        response = await this.transport.execute({
          operationName: operation,
          query: STARTGG_QUERIES[operation],
          variables,
        });
      } catch (error) {
        const retryable =
          context?.retryNetwork === true &&
          error instanceof UpstreamError &&
          (error.code === "timeout" || error.code === "network");
        if (!retryable) throw error;
        this.logger.warn(`start.gg ${operation} : ${error.code} (essai ${attempt}).`);
        if (attempt >= maxAttempts) throw error;
        await this.sleeper.sleep(delay(attempt, null));
        continue;
      }
      const outcome = classify(response);
      if (outcome.kind === "ok") return outcome.data;
      this.logger.warn(
        `start.gg ${operation} : refus « ${outcome.kind} » (statut ${response.status}, essai ${attempt}).`,
      );
      switch (outcome.kind) {
        case "rate_limited":
        case "server":
          if (attempt >= maxAttempts) {
            throw new UpstreamError(
              outcome.kind === "rate_limited"
                ? "start.gg limite le nombre de requêtes : réessaie dans quelques minutes."
                : "start.gg rencontre une erreur. Réessaie plus tard.",
              outcome.kind,
            );
          }
          await this.sleeper.sleep(
            delay(attempt, outcome.kind === "rate_limited" ? outcome.retryAfter : null),
          );
          continue;
        case "complexity":
          throw new ComplexityError("Requête trop lourde pour start.gg.", "complexity");
        case "unauthorized":
          throw new UpstreamError(
            "start.gg a refusé le jeton du serveur : vérifie sa configuration (STARTGG_API_TOKEN).",
            "unauthorized",
          );
        case "graphql":
          throw new UpstreamError("start.gg a renvoyé une erreur pour cette requête.", "graphql");
        case "malformed":
          throw new UpstreamError("Réponse de start.gg illisible ou inattendue.", "malformed");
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
    context?: RequestContext,
  ): Promise<unknown[]> {
    let perPage = this.pageSizes[list];
    let shrinks = 0;
    const nodes: unknown[] = [];
    let page = 1;
    for (;;) {
      let data: Record<string, unknown>;
      try {
        data = await this.query(operation, { ...variables, page, perPage }, context);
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
          throw new UpstreamError(
            "Requête trop lourde pour start.gg, même en petites pages.",
            "complexity",
          );
        }
        throw error;
      }
      const connection = extract(data);
      if (connection === null) return nodes;
      if (!isRecord(connection) || !Array.isArray(connection.nodes)) {
        throw new UpstreamError("Réponse de start.gg illisible ou inattendue.", "malformed");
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
