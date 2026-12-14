/**
 * Synchronisation start.gg (#57) : routes d'administration et passes planifiées.
 *
 * Une passe : verrou du tournoi (une seule à la fois, une passe qui chevauche est ignorée) →
 * fenêtre → passe légère (sets modifiés) ou complète → application en une transaction
 * (`SyncApplier`) → nouvel intervalle. Les erreurs sont classées (`classifyError`) : nouvel essai
 * avec intervalle allongé, disjoncteur, pause, arrêt sur jeton refusé. L'état est persistant
 * (`TournamentSync`) : après un redémarrage, tout repart de là, sans rafale (démarrage étalé).
 *
 * Journal d'audit : seulement les changements d'état (activation, arrêt, pause, reprise, jeton
 * refusé, fin), jamais chaque passe. Journaux : identifiants, durées et compteurs, jamais de
 * jeton ni de pseudo.
 */
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { AuditService, type AuditAction } from "../audit/audit.service";
import { Clock } from "../common/clock";
import {
  ImportTooLargeError,
  NotConfiguredError,
  SourceNotFoundError,
  UpstreamError,
} from "../connectors/connector.errors";
import { ConnectorRegistry } from "../connectors/connector.registry";
import type { ConnectorWarning, TournamentConnector } from "../connectors/connector.types";
import { emptyStats, type RequestContext, type RequestStats } from "../connectors/request-context";
import { sourceAttribution } from "../connectors/source-attribution";
import { toJson } from "../matches/stage-recompute.service";
import { RedisConnections } from "./redis.adapters";
import { FullPassNeeded, SyncApplier, type ApplyOutcome } from "./sync.apply";
import { SYNC_CONFIG, type SyncConfig } from "./sync.config";
import {
  capacityCheck,
  circuitState,
  classifyError,
  nextIntervalMs,
  passCost,
  shouldOpenCircuit,
  SYNC_ERROR_MESSAGES,
  syncWindow,
  windowPosition,
  type CapacityRefusal,
  type CircuitState,
  type PassCost,
  type SyncErrorCode,
} from "./sync.planner";
import { cacheTags, SourceCache, SyncLock, SyncScheduler } from "./sync.ports";
import {
  newSyncRecord,
  SyncRepository,
  type SyncPatch,
  type SyncRecord,
  type SyncStatusName,
  type SyncTournamentInfo,
  type SyncWarning,
} from "./sync.repository";

export const MAX_SYNC_WARNINGS = 20;
/** Aléa des gigues ; remplaçable en test pour une séquence exacte. */
export const SYNC_RANDOM = Symbol("SYNC_RANDOM");

export interface SyncSettingsInput {
  enabled: boolean;
  forceWindow?: boolean;
  intervalSeconds?: number;
}

export interface SyncStatusView {
  tournamentId: string;
  enabled: boolean;
  forceWindow: boolean;
  status: SyncStatusName;
  scheduler: "available" | "unavailable";
  circuit: CircuitState;
  intervalSeconds: number;
  baseIntervalSeconds: number;
  window: { opensAt: string; closesAt: string; hardStopAt: string };
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastFullPassAt: string | null;
  nextRunAt: string | null;
  consecutiveFailures: number;
  lastError: { code: string; message: string } | null;
  requests: {
    lastRun: number;
    total: number;
    syncBudgetPerMinute: number;
    adminReservedPerMinute: number;
    estimatedPerMinute: number;
  };
  cache: { hitsLastRun: number; staleServedAt: string | null; staleAgeSeconds: number | null };
  warnings: SyncWarning[];
  source: string;
  sourceUrl: string | null;
  attribution: string;
}

export type PassResult =
  | "skipped"
  | "gone"
  | "disabled"
  | "paused"
  | "waiting_window"
  | "unchanged"
  | "applied"
  | "finished"
  | "failed";

const iso = (d: Date | null) => d?.toISOString() ?? null;

const CAPACITY_MESSAGES: Record<CapacityRefusal, string> = {
  too_many_tournaments:
    "Trop de tournois synchronisés en même temps : arrête une autre synchronisation d'abord.",
  budget_exceeded:
    "Budget de requêtes start.gg atteint par les synchronisations en cours : arrête-en une d'abord.",
  tournament_too_large:
    "Événement trop grand pour être synchronisé dans le budget de requêtes start.gg.",
};

/** Opérations dont la copie en cache ne sert jamais à une passe (sauf erreur : non plus). */
const ALWAYS_FRESH: ReadonlySet<string> = new Set(["EventSets", "EventSetsUpdatedSince"]);

@Injectable()
export class SyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger("StartggSync");

  constructor(
    private readonly repository: SyncRepository,
    private readonly applier: SyncApplier,
    private readonly registry: ConnectorRegistry,
    private readonly scheduler: SyncScheduler,
    private readonly lock: SyncLock,
    private readonly cache: SourceCache,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly redis: RedisConnections,
    @Inject(SYNC_CONFIG) private readonly config: SyncConfig,
    @Inject(SYNC_RANDOM) private readonly random: () => number,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Démarrage et reprise
  // -------------------------------------------------------------------------------------------

  async onApplicationBootstrap(): Promise<void> {
    await this.scheduler.start((id) => this.runPass(id));
    // Redis (re)connecté : reprise des synchronisations actives
    this.redis.onReady = () => void this.resumeAll();
    if (this.redis.enabled) this.redis.get();
    else await this.resumeAll();
  }

  /**
   * Reprise après un redémarrage : chaque synchronisation active repart de son état persistant,
   * avec un démarrage étalé (pas de rafale de requêtes). Idempotent (tâches par tournoi).
   */
  async resumeAll(): Promise<number> {
    let records: SyncRecord[];
    try {
      records = await this.repository.listActive();
    } catch {
      this.logger.warn("Reprise des synchronisations impossible (base indisponible).");
      return 0;
    }
    if (!this.scheduler.available()) {
      this.logger.warn("Planificateur indisponible : reprise des synchronisations différée.");
      return 0;
    }
    const now = this.clock.now().getTime();
    let resumed = 0;
    for (const [i, record] of records.entries()) {
      const startAt = new Date(
        Math.max(now + i * this.config.startupStaggerMs, record.nextRunAt?.getTime() ?? 0),
      );
      await this.scheduler
        .schedule(record.tournamentId, record.intervalSeconds * 1000, startAt)
        .then(() => (resumed += 1))
        .catch(() =>
          this.logger.warn(`Reprise impossible pour le tournoi ${record.tournamentId}.`),
        );
    }
    if (resumed > 0) this.logger.log({ event: "sync.resumed_all", count: resumed });
    return resumed;
  }

  // -------------------------------------------------------------------------------------------
  // Routes d'administration
  // -------------------------------------------------------------------------------------------

  async status(tournamentId: string): Promise<SyncStatusView> {
    const info = await this.importedTournament(tournamentId);
    if (info.source !== "STARTGG") {
      throw new NotFoundException(
        "Aucune synchronisation : ce tournoi n'est pas importé de start.gg.",
      );
    }
    const record = await this.repository.find(tournamentId);
    return this.view(info, record);
  }

  async configure(
    tournamentId: string,
    input: SyncSettingsInput,
    actor: AuthUser,
  ): Promise<SyncStatusView> {
    const info = await this.importedTournament(tournamentId);
    const record = await this.repository.find(tournamentId);
    const now = this.clock.now();

    if (!input.enabled) {
      if (!record?.enabled) return this.view(info, record);
      await this.scheduler.unschedule(tournamentId).catch(() => undefined);
      const saved = await this.repository.update(tournamentId, {
        enabled: false,
        status: "inactive",
        nextRunAt: null,
      });
      await this.recordAudit(actor.id, "sync.disabled", tournamentId, { previous: record.status });
      return this.view(info, saved);
    }

    this.assertSyncable(info, record, now);
    this.connector();
    const baseSeconds =
      input.intervalSeconds ?? record?.baseIntervalSeconds ?? this.config.interval.idleMs / 1000;
    const forceWindow = input.forceWindow ?? record?.forceWindow ?? false;

    // Capacité : budget de requêtes partagé entre les tournois synchronisés
    const others: PassCost[] = [];
    for (const other of await this.repository.listActive()) {
      if (other.tournamentId === tournamentId) continue;
      const size = await this.repository.tournament(other.tournamentId);
      if (size) others.push(passCost(size, this.config));
    }
    const refusal = capacityCheck(passCost(info, this.config), others, this.config);
    if (refusal) {
      throw new ConflictException({
        statusCode: 409,
        code: refusal,
        message: CAPACITY_MESSAGES[refusal],
      });
    }
    if (!this.scheduler.available()) throw this.schedulerUnavailable();

    const window = syncWindow(info, this.config);
    const firstRun = forceWindow
      ? now
      : new Date(Math.max(now.getTime(), window.opensAt.getTime()));
    const wasActive = record?.enabled === true;
    const resumed =
      record !== null && (record.status === "paused" || record.status === "token_rejected");
    const saved = await this.repository.upsert(tournamentId, newSyncRecord(baseSeconds), {
      enabled: true,
      forceWindow,
      baseIntervalSeconds: baseSeconds,
      intervalSeconds: baseSeconds,
      ...(wasActive && !resumed
        ? {}
        : {
            status: "running",
            consecutiveFailures: 0,
            circuitOpenedAt: null,
            lastErrorCode: null,
            finalPassDone: false,
          }),
      nextRunAt: firstRun,
    });
    await this.scheduler.schedule(tournamentId, baseSeconds * 1000, firstRun);
    if (!wasActive || resumed) {
      await this.recordAudit(actor.id, resumed ? "sync.resumed" : "sync.enabled", tournamentId, {
        forceWindow,
        intervalSeconds: baseSeconds,
      });
    }
    return this.view(info, saved);
  }

  /** Passe immédiate demandée par l'administrateur ; reprise manuelle si la synchro est en pause. */
  async runNow(tournamentId: string, actor: AuthUser): Promise<SyncStatusView> {
    const info = await this.importedTournament(tournamentId);
    const record = await this.repository.find(tournamentId);
    const now = this.clock.now();
    if (!record?.enabled) {
      throw new ConflictException({
        statusCode: 409,
        code: "sync_disabled",
        message: "Active d'abord la synchronisation de ce tournoi (PUT /tournaments/{id}/sync).",
      });
    }
    this.assertSyncable(info, record, now);
    this.connector();
    if (record.lastManualRunAt) {
      const wait = record.lastManualRunAt.getTime() + this.config.manualRunMinMs - now.getTime();
      if (wait > 0) {
        throw new HttpException(
          {
            statusCode: 429,
            message: `Passe manuelle trop rapprochée : réessaie dans ${Math.ceil(wait / 1000)} s.`,
            retryAfterSeconds: Math.ceil(wait / 1000),
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    if (!this.scheduler.available()) throw this.schedulerUnavailable();

    const manualResume = record.status === "paused" || record.status === "token_rejected";
    const saved = await this.repository.update(tournamentId, {
      lastManualRunAt: now,
      ...(manualResume
        ? { status: "running", consecutiveFailures: 0, circuitOpenedAt: null, lastErrorCode: null }
        : {}),
    });
    if (manualResume) {
      // La passe immédiate vient du déclenchement ; la tâche répétable repart après un intervalle
      const everyMs = saved.intervalSeconds * 1000;
      await this.scheduler.schedule(tournamentId, everyMs, new Date(now.getTime() + everyMs));
      await this.recordAudit(actor.id, "sync.resumed", tournamentId, { manual: true });
    }
    await this.scheduler.trigger(tournamentId);
    return this.view(info, saved);
  }

  // -------------------------------------------------------------------------------------------
  // Une passe (tâche du planificateur)
  // -------------------------------------------------------------------------------------------

  async runPass(tournamentId: string): Promise<PassResult> {
    const token = await this.lock.acquire(tournamentId, this.config.lockTtlMs).catch(() => null);
    if (!token) {
      this.logger.log({ event: "sync.pass", tournamentId, outcome: "skipped" });
      return "skipped";
    }
    try {
      return await this.pass(tournamentId);
    } finally {
      await this.lock.release(tournamentId, token).catch(() => undefined);
    }
  }

  private async pass(tournamentId: string): Promise<PassResult> {
    const started = this.clock.now();
    const info = await this.repository.tournament(tournamentId);
    const record = info ? await this.repository.find(tournamentId) : null;
    if (!info || info.source !== "STARTGG") {
      // Tournoi purgé : la tâche se retire d'elle-même
      await this.scheduler.unschedule(tournamentId).catch(() => undefined);
      return "gone";
    }
    if (!record?.enabled || ["inactive", "finished", "token_rejected"].includes(record.status)) {
      await this.scheduler.unschedule(tournamentId).catch(() => undefined);
      return "disabled";
    }
    const circuit = circuitState(record.circuitOpenedAt, started, this.config);
    if (record.status === "paused" && circuit !== "half_open") return "paused";
    if (record.status === "paused" && record.lastErrorCode === "schema_changed") return "paused";
    if (record.status === "paused" && record.lastErrorCode === "too_large") return "paused";

    const window = syncWindow(info, this.config);
    const position = windowPosition(started, window, info.unfinished > 0, record.forceWindow);
    if (position === "before") {
      await this.reschedule(record, record.intervalSeconds * 1000, window.opensAt);
      return "waiting_window";
    }
    if (position === "closed") {
      await this.finish(info, record, "window_closed");
      return "finished";
    }

    const stats = emptyStats();
    const context: RequestContext = {
      kind: "sync",
      stats,
      cache: {
        store: this.cache,
        policy: { freshMs: this.config.cache.freshMs, staleMaxMs: this.config.cache.staleMaxMs },
        tags: cacheTags(info.externalId, info.sourceSlug),
      },
      alwaysFresh: ALWAYS_FRESH,
      backoff: { policy: this.config.backoff, random: this.random },
      retryNetwork: true,
    };
    let mode: "light" | "full" = this.wantsFullPass(record, info, started) ? "full" : "light";
    try {
      const connector = this.connector();
      let outcome: ApplyOutcome | null = null;
      if (mode === "light") {
        try {
          const since = record.cursorUpdatedAfter!;
          const updates = await connector.fetchUpdates!(
            info.externalId!,
            since,
            new Set(info.participantRefs),
            context,
          );
          outcome = await this.applier.applyUpdates(tournamentId, updates);
        } catch (error) {
          if (!(error instanceof FullPassNeeded)) throw error;
          mode = "full";
        }
      }
      let after = await this.repository.tournament(tournamentId);
      // Dernière passe complète quand tout est terminé (classement final, dernières corrections)
      if (mode === "light" && after && after.unfinished === 0) mode = "full";
      if (mode === "full") {
        const data = await connector.fetchEvent(info.sourceSlug!, { context });
        if (data.externalId !== info.externalId) {
          throw new SourceNotFoundError("L'événement à la source ne correspond plus.");
        }
        outcome = await this.applier.applySnapshot(tournamentId, data, {
          // Données en partie périmées (cache) : aucun retrait appliqué sur cette base
          allowRemovals: stats.staleAgeMs === null,
        });
        after = await this.repository.tournament(tournamentId);
      }
      return await this.succeeded(info, record, after ?? info, outcome!, mode, stats, started);
    } catch (error) {
      return this.failed(info, record, error, mode, stats, started);
    }
  }

  private wantsFullPass(record: SyncRecord, info: SyncTournamentInfo, now: Date): boolean {
    const connector = this.registry.get("startgg");
    return (
      !this.config.incremental ||
      typeof connector.fetchUpdates !== "function" ||
      record.cursorUpdatedAfter === null ||
      record.lastFullPassAt === null ||
      now.getTime() - record.lastFullPassAt.getTime() >= this.config.fullPassEveryMs ||
      info.unfinished === 0
    );
  }

  private async succeeded(
    info: SyncTournamentInfo,
    record: SyncRecord,
    after: SyncTournamentInfo,
    outcome: ApplyOutcome,
    mode: "light" | "full",
    stats: RequestStats,
    started: Date,
  ): Promise<PassResult> {
    const now = this.clock.now();
    const intervalMs = nextIntervalMs(
      {
        hasLive: after.live > 0,
        baseIntervalMs: record.baseIntervalSeconds * 1000,
        consecutiveFailures: 0,
      },
      this.config,
      this.random,
    );
    const wasPaused = record.status === "paused" || record.status === "waiting_retry";
    const patch: SyncPatch = {
      status: "running",
      lastAttemptAt: started,
      lastSuccessAt: now,
      consecutiveFailures: 0,
      circuitOpenedAt: null,
      lastErrorCode: null,
      cursorUpdatedAfter: new Date(started.getTime() - this.config.cursorOverlapMs),
      intervalSeconds: Math.round(intervalMs / 1000),
      nextRunAt: new Date(now.getTime() + intervalMs),
      ...this.counters(record, stats),
      warnings: mergeWarnings(record.warnings, outcome.warnings, now),
      ...(mode === "full" ? { lastFullPassAt: now } : {}),
    };
    let saved = await this.repository.update(info.id, patch);
    if (record.status === "paused") {
      await this.recordAudit(null, "sync.resumed", info.id, { probe: true });
    }
    this.logPass(info.id, mode, started, stats, outcome.changed ? "applied" : "unchanged");

    if (mode === "full" && after.matches > 0 && after.unfinished === 0) {
      saved = await this.repository.update(info.id, { finalPassDone: true });
      await this.finish(after, saved, "all_matches_done");
      return "finished";
    }
    if (intervalMs !== record.intervalSeconds * 1000 || wasPaused) {
      await this.reschedule(saved, intervalMs, new Date(now.getTime() + intervalMs));
    }
    return outcome.changed ? "applied" : "unchanged";
  }

  private async failed(
    info: SyncTournamentInfo,
    record: SyncRecord,
    error: unknown,
    mode: "light" | "full",
    stats: RequestStats,
    started: Date,
  ): Promise<PassResult> {
    const now = this.clock.now();
    const { code, reaction } = classifyError(sourceCode(error));
    const failures = record.consecutiveFailures + 1;
    const base: SyncPatch = {
      lastAttemptAt: started,
      lastErrorCode: code,
      consecutiveFailures: failures,
      ...this.counters(record, stats),
    };
    this.logPass(info.id, mode, started, stats, "failed", code);

    if (reaction === "stop_token") {
      await this.scheduler.unschedule(info.id).catch(() => undefined);
      await this.repository.update(info.id, { ...base, status: "token_rejected", nextRunAt: null });
      if (record.status !== "token_rejected") {
        await this.recordAudit(null, "sync.token_rejected", info.id, { code });
      }
      return "failed";
    }
    const pause = reaction !== "retry" || shouldOpenCircuit(failures, this.config);
    if (pause) {
      const probe = reaction === "retry" || reaction === "pause_probe";
      const next = probe ? new Date(now.getTime() + this.config.circuit.cooldownMs) : null;
      const saved = await this.repository.update(info.id, {
        ...base,
        status: "paused",
        circuitOpenedAt: now,
        nextRunAt: next,
        warnings: mergeWarnings(
          record.warnings,
          [{ code, message: SYNC_ERROR_MESSAGES[code] }],
          now,
        ),
      });
      if (probe) await this.reschedule(saved, this.config.circuit.cooldownMs, next!);
      else await this.scheduler.unschedule(info.id).catch(() => undefined);
      if (record.status !== "paused") {
        await this.recordAudit(null, "sync.paused", info.id, { code, failures });
      }
      return "failed";
    }
    const intervalMs = nextIntervalMs(
      {
        hasLive: info.live > 0,
        baseIntervalMs: record.baseIntervalSeconds * 1000,
        consecutiveFailures: failures,
      },
      this.config,
      this.random,
    );
    const saved = await this.repository.update(info.id, {
      ...base,
      status: "waiting_retry",
      intervalSeconds: Math.round(intervalMs / 1000),
      nextRunAt: new Date(now.getTime() + intervalMs),
    });
    await this.reschedule(saved, intervalMs, new Date(now.getTime() + intervalMs));
    return "failed";
  }

  /** Fin : tâche retirée, cache vidé (aucune donnée gardée au-delà de la synchronisation). */
  private async finish(
    info: SyncTournamentInfo,
    record: SyncRecord,
    reason: "all_matches_done" | "window_closed",
  ): Promise<void> {
    await this.scheduler.unschedule(info.id).catch(() => undefined);
    for (const tag of cacheTags(info.externalId, info.sourceSlug)) {
      await this.cache.invalidate(tag).catch(() => undefined);
    }
    await this.repository.update(info.id, { status: "finished", nextRunAt: null });
    if (record.status !== "finished") {
      await this.recordAudit(null, "sync.finished", info.id, { reason });
    }
  }

  private async reschedule(record: SyncRecord, everyMs: number, firstRunAt: Date): Promise<void> {
    await this.scheduler
      .schedule(record.tournamentId, everyMs, firstRunAt)
      .catch(() => this.logger.warn(`Replanification impossible : ${record.tournamentId}.`));
  }

  private counters(record: SyncRecord, stats: RequestStats): SyncPatch {
    return {
      requestsLastRun: stats.requests,
      requestsTotal: record.requestsTotal + stats.requests,
      cacheHitsLastRun: stats.cacheHits,
      ...(stats.staleAgeMs !== null
        ? {
            staleServedAt: this.clock.now(),
            staleAgeSeconds: Math.round(stats.staleAgeMs / 1000),
          }
        : {}),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Aides
  // -------------------------------------------------------------------------------------------

  private async importedTournament(tournamentId: string): Promise<SyncTournamentInfo> {
    const info = await this.repository.tournament(tournamentId);
    if (!info) throw new NotFoundException("Tournoi introuvable.");
    return info;
  }

  private assertSyncable(info: SyncTournamentInfo, record: SyncRecord | null, now: Date): void {
    if (info.source !== "STARTGG") {
      throw new ConflictException({
        statusCode: 409,
        code: "not_imported",
        message: "Seuls les tournois importés depuis start.gg se synchronisent.",
      });
    }
    if (!info.externalId || !info.sourceSlug) {
      throw new ConflictException({
        statusCode: 409,
        code: "source_unknown",
        message: "Lien de l'événement à la source inconnu : synchronisation impossible.",
      });
    }
    const window = syncWindow(info, this.config);
    const done = info.matches > 0 && info.unfinished === 0;
    if (record?.status === "finished" || done || now.getTime() >= window.hardStopAt.getTime()) {
      throw new ConflictException({
        statusCode: 409,
        code: "finished",
        message: "Tournoi terminé : il n'y a plus rien à synchroniser.",
      });
    }
  }

  private connector(): TournamentConnector {
    const connector = this.registry.get("startgg");
    if (!connector.isConfigured()) {
      throw new ServiceUnavailableException(new NotConfiguredError(connector.label).message);
    }
    return connector;
  }

  private schedulerUnavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException(SYNC_ERROR_MESSAGES.scheduler_unavailable);
  }

  private async recordAudit(
    actorId: string | null,
    action: AuditAction,
    tournamentId: string,
    after: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record({
      actorId,
      action,
      target: `tournament:${tournamentId}`,
      after: toJson(after),
    });
  }

  private logPass(
    tournamentId: string,
    mode: "light" | "full",
    started: Date,
    stats: RequestStats,
    outcome: string,
    code?: SyncErrorCode,
  ): void {
    this.logger.log({
      event: "sync.pass",
      tournamentId,
      mode,
      durationMs: this.clock.now().getTime() - started.getTime(),
      requests: stats.requests,
      cacheHits: stats.cacheHits,
      staleAgeMs: stats.staleAgeMs,
      outcome,
      ...(code ? { code } : {}),
    });
  }

  private view(info: SyncTournamentInfo, record: SyncRecord | null): SyncStatusView {
    const r = record ?? {
      tournamentId: info.id,
      ...newSyncRecord(this.config.interval.idleMs / 1000),
    };
    const window = syncWindow(info, this.config);
    const attribution = sourceAttribution("startgg", info.sourceSlug, this.registry) as {
      source: string;
      sourceUrl: string | null;
      attribution: string;
    };
    return {
      tournamentId: info.id,
      enabled: r.enabled,
      forceWindow: r.forceWindow,
      status: r.status,
      scheduler: this.scheduler.available() ? "available" : "unavailable",
      circuit: circuitState(r.circuitOpenedAt, this.clock.now(), this.config),
      intervalSeconds: r.intervalSeconds,
      baseIntervalSeconds: r.baseIntervalSeconds,
      window: {
        opensAt: window.opensAt.toISOString(),
        closesAt: window.closesAt.toISOString(),
        hardStopAt: window.hardStopAt.toISOString(),
      },
      lastAttemptAt: iso(r.lastAttemptAt),
      lastSuccessAt: iso(r.lastSuccessAt),
      lastFullPassAt: iso(r.lastFullPassAt),
      nextRunAt: iso(r.nextRunAt),
      consecutiveFailures: r.consecutiveFailures,
      lastError:
        r.lastErrorCode && r.lastErrorCode in SYNC_ERROR_MESSAGES
          ? {
              code: r.lastErrorCode,
              message: SYNC_ERROR_MESSAGES[r.lastErrorCode as SyncErrorCode],
            }
          : null,
      requests: {
        lastRun: r.requestsLastRun,
        total: r.requestsTotal,
        syncBudgetPerMinute: this.config.budget.syncPerMinute,
        adminReservedPerMinute: this.config.budget.adminReservedPerMinute,
        estimatedPerMinute: passCost(info, this.config).perMinute,
      },
      cache: {
        hitsLastRun: r.cacheHitsLastRun,
        staleServedAt: iso(r.staleServedAt),
        staleAgeSeconds: r.staleAgeSeconds,
      },
      warnings: r.warnings,
      ...attribution,
    };
  }
}

/** Erreur → code de la source (jamais son message). */
function sourceCode(error: unknown): Parameters<typeof classifyError>[0] {
  if (error instanceof UpstreamError) return error.code;
  if (error instanceof SourceNotFoundError || error instanceof NotFoundException) {
    return "not_found";
  }
  if (error instanceof ImportTooLargeError) return "too_large";
  return "internal";
}

/** Derniers avertissements (au plus `MAX_SYNC_WARNINGS`), sans doublon de code. */
function mergeWarnings(
  previous: SyncWarning[],
  added: ConnectorWarning[],
  now: Date,
): SyncWarning[] {
  const at = now.toISOString();
  const fresh = added.map((w) => ({ code: w.code, message: w.message, at }));
  const codes = new Set(fresh.map((w) => w.code));
  return [...fresh, ...previous.filter((w) => !codes.has(w.code))].slice(0, MAX_SYNC_WARNINGS);
}
