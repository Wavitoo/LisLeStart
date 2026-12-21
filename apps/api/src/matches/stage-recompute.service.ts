import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Optional,
} from "@nestjs/common";
import {
  BracketError,
  BracketPredictionError,
  deriveDisqualifications,
  replayResultEvents,
  ResultEventError,
  TeamEventError,
  type Disqualification,
} from "@lislestart/engine";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { ResultClaimsCloser } from "../disputes/result-claims.closer";
import {
  BracketMismatchError,
  invalidations,
  isEliminationFormat,
  planStage,
  resolveFromEvents,
  type EliminationFormat,
  type InvalidationImpact,
  type StageResolution,
} from "./bracket";
import { planBracketPoints, stageBracket } from "./bracket-structure";
import { isImportedStage, planImportedStage, resolveImportedStage } from "./imported-bracket";
import {
  ConcurrentWriteError,
  type MatchesTransaction,
  type StageFormatName,
  type StageSnapshot,
  type StoredResultEvent,
  type StoredTeamEvent,
} from "./matches.repository";
import { RealtimeService } from "../realtime/realtime.service";
import { planPredictionPoints, stageScoring } from "./prediction-points";
import { resolveTournamentPickem } from "../pickem/pickem.data";

/** Erreurs du moteur ou incohérences de base pendant le calcul de l'arbre. */
export function engineCall<T>(compute: () => T): T {
  try {
    return compute();
  } catch (error) {
    if (
      error instanceof BracketError ||
      error instanceof ResultEventError ||
      error instanceof TeamEventError ||
      error instanceof BracketPredictionError
    ) {
      throw new ConflictException(error.message);
    }
    if (error instanceof BracketMismatchError) {
      throw new InternalServerErrorException(
        "L'arbre enregistré est incohérent ; contacte un administrateur technique.",
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * État de l'étape recalculé depuis son historique : `replayResultEvents` (le plus récent
 * effectif gagne par match), puis le moteur du format. `extra` : événements pas encore écrits,
 * pour simuler une correction avant de l'enregistrer. Pur, sans écriture.
 */
export function resolveStageHistory(
  stage: StageSnapshot,
  format: EliminationFormat,
  extra: readonly StoredResultEvent[] = [],
  extraTeamEvents: readonly StoredTeamEvent[] = [],
): StageResolution {
  return engineCall(() => {
    const { effective } = replayResultEvents(
      [...stage.events, ...extra].map((e) => ({ ...e, occurredAt: e.createdAt })),
      { matchIds: stage.matches.map((m) => m.id) },
    );
    // Élimination : une disqualification garde toujours les matchs joués (ANNULER est refusée)
    const disqualified = new Set(stageDisqualifications(stage, extraTeamEvents).keys());
    return resolveFromEvents(format, stage.matches, effective, stage.settings, disqualified);
  });
}

/**
 * Disqualifications en vigueur pour l'étape (#45), dérivées de tous les événements d'équipe du
 * tournoi (ADR 0005). `extra` : événements pas encore écrits, pour un aperçu. Pur.
 * @throws TeamEventError (moteur) si un événement est invalide.
 */
export function stageDisqualifications(
  stage: StageSnapshot,
  extra: readonly StoredTeamEvent[] = [],
): Map<string, Disqualification> {
  const events = [...(stage.teamEvents ?? []), ...extra];
  if (events.length === 0) return new Map();
  return deriveDisqualifications(
    events.map((e) => ({ ...e, occurredAt: e.createdAt })),
    { stageId: stage.id },
  );
}

/**
 * État de l'étape quelle que soit son origine : étape interne, l'arbre du moteur ; étape
 * importée, la structure de la source (`imported-bracket.ts`, jamais régénérée). Pur.
 */
export function resolveAnyStage(
  stage: StageSnapshot,
  format: StageFormatName,
  extraTeamEvents: readonly StoredTeamEvent[] = [],
): StageResolution {
  if (isImportedStage(stage)) return engineCall(() => resolveImportedStage(stage));
  if (!isEliminationFormat(format)) {
    throw new ConflictException("Format d'étape pas encore pris en charge par le recalcul.");
  }
  return resolveStageHistory(stage, format, [], extraTeamEvents);
}

/**
 * Date du prochain événement de l'étape, à prendre sous le verrou : jamais avant le dernier
 * événement enregistré, pour que l'ordre chronologique suive l'ordre de passage sous le verrou
 * (le `now()` de PostgreSQL est l'heure du début de la transaction, avant l'attente du verrou).
 */
export function nextEventDate(events: readonly StoredResultEvent[], now: Date): Date {
  const last = events.reduce((max, e) => Math.max(max, e.createdAt.getTime()), -Infinity);
  return new Date(Math.max(now.getTime(), last + 1));
}

export interface RecomputeCause {
  /**
   * Administrateur à l'origine du recalcul, inscrit au journal d'audit ; null pour une action
   * automatique (synchronisation d'une source, #57).
   */
  actorId: string | null;
  /** Événement qui a déclenché le recalcul (saisie, correction) ; null pour un recalcul manuel. */
  eventId: string | null;
}

export interface RecomputeOutcome {
  /** L'étape relue après écriture, et son état résolu. */
  stage: StageSnapshot;
  resolution: StageResolution;
  /** Identifiants des matchs réécrits. */
  changed: Set<string>;
  /** Résultats remis à zéro. */
  invalidated: InvalidationImpact[];
  /** Pronostics dont les points ont changé. */
  rescoredPredictions: number;
  /** Pronostics d'arbre complet (#53) dont les points ou le détail ont changé. */
  rescoredBracketPredictions: number;
}

/**
 * Recalcul d'une étape depuis l'historique : l'UNIQUE chemin d'écriture de l'état dérivé
 * (statuts, emplacements, scores, manches, points des pronostics match par match et d'arbre). Saisie, correction et recalcul manuel y passent ;
 * l'import start.gg aussi (#56), et la synchronisation à venir (#57).
 */
@Injectable()
export class StageRecomputeService {
  constructor(
    private readonly audit: AuditService,
    // Horloge du serveur (#45) : début des matchs décidés d'office ; facultative pour les tests
    @Optional() private readonly clock?: Clock,
    // Déclarations et litiges en cours d'un match décidé par une autre voie (#44) : clos dans la
    // même transaction ; facultatif pour les tests qui construisent le service à la main
    @Optional() private readonly claims?: ResultClaimsCloser,
    // Diffusion temps réel après le COMMIT ; absente dans les tests qui construisent le service
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /**
   * À appeler dans une transaction qui a déjà verrouillé l'étape (`tx.lockStage`). Relit
   * l'étape et tout son historique, événements écrits par cette transaction compris.
   * Idempotent : sur un état à jour, n'écrit rien.
   * @param startedAt début à renseigner sur un match (saisie d'un résultat), s'il n'en a pas.
   */
  async recompute(
    tx: MatchesTransaction,
    stageId: string,
    format: StageFormatName,
    cause: RecomputeCause,
    startedAt?: { matchId: string; at: Date },
  ): Promise<RecomputeOutcome> {
    const stage = await tx.loadStage(stageId);
    if (!stage) throw new ConcurrentWriteError();
    // Étape importée : structure de la source, même historique, même écriture (ADR 0005)
    const imported = isImportedStage(stage);
    const resolution = resolveAnyStage(stage, format);
    const updates = imported
      ? planImportedStage(stage.matches, resolution)
      : planStage(stage.matches, resolution, stage.settings);
    const invalidated = invalidations(stage.matches, resolution);

    for (const { match, status, slots, games } of updates) {
      // Un match décidé sans jeu (#45) est verrouillé aux pronostics à cet instant, s'il n'avait
      // pas encore commencé (comme un match importé déjà terminé)
      const start =
        startedAt?.matchId === match.id && !match.startedAt
          ? startedAt.at
          : !imported && status === "forfeit" && !match.startedAt
            ? (this.clock?.now() ?? new Date())
            : null;
      const written = await tx.updateMatch(match.id, match.status, {
        status,
        slots,
        ...(start ? { startedAt: start } : {}),
      });
      if (!written) throw new ConcurrentWriteError();
      if (games) await tx.replaceGames(match.id, games);
    }

    // Une trace par résultat remis à zéro ; son événement reste dans l'historique
    for (const impact of invalidated) {
      const match = stage.matches.find((m) => m.id === impact.matchId)!;
      await this.audit.record(
        {
          actorId: cause.actorId,
          action: "result.invalidated",
          target: `match:${impact.matchId}`,
          before: toJson({
            status: match.status,
            slots: match.slots,
            games: match.games,
            eventId: impact.eventId,
            winnerId: impact.winnerId,
          }),
          after: toJson({
            status: "scheduled",
            code: impact.code,
            message: impact.message,
            causeEventId: cause.eventId,
          }),
        },
        tx.db,
      );
    }

    const saved = await tx.loadStage(stageId);
    if (!saved) throw new ConcurrentWriteError();
    const savedResolution = resolveAnyStage(saved, format);
    const changed = new Set(updates.map((u) => u.match.id));

    // Déclarations et litige d'un match désormais décidé (#44) : clos, jamais laissés en cours
    if (!imported && this.claims) {
      await this.claims.closeDecided(
        tx,
        saved.matches.filter((m) => changed.has(m.id)),
        cause,
      );
    }

    // Points des pronostics des matchs réécrits : résolus, recalculés ou remis à null
    const predictions = await tx.predictionsOf([...changed]);
    const points = planPredictionPoints(saved, format, savedResolution, predictions);
    let rescoredPredictions = 0;
    for (const [value, ids] of points) {
      await tx.setPredictionPoints(ids, value);
      rescoredPredictions += ids.length;
    }

    // Pronostics d'arbre complet (#53) : tous ceux de l'étape, recalculés depuis la liste
    // complète des résultats appliqués ; seuls ceux qui changent sont écrits
    let rescoredBracketPredictions = 0;
    const bracketPredictions = await tx.bracketPredictionsOf(stageId);
    if (bracketPredictions.length > 0) {
      const bracket = engineCall(() => stageBracket(saved));
      if (bracket) {
        const updates = engineCall(() =>
          planBracketPoints(
            bracket,
            savedResolution,
            bracketPredictions,
            stageScoring(saved.settings),
          ),
        );
        for (const u of updates) {
          await tx.setBracketPredictionPoints(u.id, u.points, u.breakdown);
        }
        rescoredBracketPredictions = updates.length;
      }
    }

    // Pick'em du tournoi : résolus, annulés ou rouverts par ce même recalcul (ADR 0005). Les
    // doubles de test en mémoire n'ont pas de table Pick'em : rien à recalculer pour eux.
    if (
      typeof (tx.db as { pickemQuestion?: { findMany?: unknown } })?.pickemQuestion?.findMany ===
      "function"
    ) {
      await resolveTournamentPickem(
        tx.db,
        this.audit,
        saved.tournament.id,
        this.clock?.now() ?? new Date(),
      );
    }

    // Diffusion après le COMMIT : matchs réécrits, puis classements (points recalculés)
    const realtime = this.realtime;
    if (realtime && changed.size > 0) {
      const tournamentId = saved.tournament.id;
      const events = saved.matches
        .filter((m) => changed.has(m.id))
        .map((m) => {
          const top = Math.max(-1, ...m.slots.map((s) => s.score ?? -1));
          const leaders = m.slots.filter((s) => s.score !== null && s.score === top);
          return {
            tournamentId,
            matchId: m.id,
            status: m.status,
            slots: m.slots.map((s) => ({ participantId: s.participantId, score: s.score })),
            winnerId:
              (m.status === "done" || m.status === "forfeit") && leaders.length === 1
                ? (leaders[0]?.participantId ?? null)
                : null,
            updatedAt: (this.clock?.now() ?? new Date()).toISOString(),
          };
        });
      tx.afterCommit?.(() => {
        for (const event of events) realtime.matchUpdated(event);
        realtime.standingsUpdated({ tournamentId, updatedAt: new Date().toISOString() });
      });
    }

    return {
      stage: saved,
      resolution: savedResolution,
      changed,
      invalidated,
      rescoredPredictions,
      rescoredBracketPredictions,
    };
  }
}

/** Objets du domaine → JSON pour Prisma (déjà sérialisables : pas de Date ni de classe). */
export const toJson = <T>(value: T) => JSON.parse(JSON.stringify(value)) as never;
