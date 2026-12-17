/**
 * Écriture d'une planification (#46), commune aux horaires, aux postes et à l'appel :
 * - une transaction par action, verrous tournoi puis phases (ordre de #32 et des saisies) ;
 * - chaque horaire modifié passe par `freezePredictionLock` (moteur) AVANT d'être écrit :
 *   reprogrammer un match ne rouvre jamais un pronostic déjà verrouillé (#54, #53) ;
 * - notifications écrites dans la MÊME transaction (outbox), livrées après le COMMIT.
 */
import { Injectable } from "@nestjs/common";
import { differsByAMinute, freezePredictionLock } from "@lislestart/engine";
import type { MatchRescheduledPayload, MatchRescheduledDigestPayload } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import { Clock } from "../common/clock";
import { NOTIFICATION_LIMITS } from "../notifications/notifications.config";
import { NotificationsService } from "../notifications/notifications.service";
import { RealtimeService } from "../realtime/realtime.service";
import {
  conflict,
  isBye,
  isFinished,
  notFound,
  recipientsOf,
  rescheduledPayload,
  teamIdsOf,
  viewContext,
  type ScheduleState,
  type ViewContext,
} from "./schedule.context";
import {
  ScheduleRepository,
  type MatchSchedulePatch,
  type ScheduleMatchRow,
  type ScheduleTransaction,
} from "./schedule.repository";

const sameDate = (a: Date | null, b: Date | null) =>
  a === null || b === null ? a === b : a.getTime() === b.getTime();

export interface WriteContext {
  tx: ScheduleTransaction;
  state: ScheduleState;
  /** Heure du serveur, lue APRÈS les verrous. */
  now: Date;
}

/** Ce qu'une action laisse à faire après le COMMIT. */
export interface AfterCommit {
  tournamentId: string;
  matchIds: string[];
  notified: number;
}

@Injectable()
export class ScheduleWriter {
  constructor(
    private readonly repo: ScheduleRepository,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
    private readonly clock: Clock,
  ) {}

  /** Tournoi d'un match (404 s'il n'existe pas). */
  async tournamentOfMatch(matchId: string): Promise<string> {
    const id = await this.repo.read((tx) => tx.tournamentIdOfMatch(matchId));
    if (!id) throw notFound("Match");
    return id;
  }

  /** Tournoi d'une phase (404 si elle n'existe pas). */
  async tournamentOfStage(stageId: string): Promise<string> {
    const stage = await this.repo.read((tx) => tx.stage(stageId));
    if (!stage) throw notFound("Phase");
    return stage.tournamentId;
  }

  /** Charge l'état sous verrous, exécute `fn` dans la transaction, puis l'après-COMMIT. */
  async write<T extends { after: AfterCommit }>(
    tournamentId: string,
    fn: (ctx: WriteContext) => Promise<T>,
  ): Promise<T> {
    const result = await this.repo.transaction(async (tx) => {
      const tournament = await tx.lockTournament(tournamentId);
      if (!tournament) throw notFound("Tournoi");
      const stages = await tx.stagesOf(tournamentId);
      await tx.lockStages(stages.map((s) => s.id));
      const state: ScheduleState = {
        tournament,
        stages,
        matches: await tx.matchesOf(tournamentId),
        rounds: await tx.roundSchedulesOf(tournamentId),
        stations: await tx.stationsOf(tournamentId),
      };
      return fn({ tx, state, now: this.clock.now() });
    });
    await this.afterCommit(result.after);
    return result;
  }

  /** Lecture sans verrou ni écriture. */
  async read<T>(
    tournamentId: string,
    fn: (ctx: { tx: ScheduleTransaction; state: ScheduleState; now: Date }) => Promise<T>,
  ): Promise<T> {
    return this.repo.read(async (tx) => {
      const tournament = await tx.tournament(tournamentId);
      if (!tournament) throw notFound("Tournoi");
      const state: ScheduleState = {
        tournament,
        stages: await tx.stagesOf(tournamentId),
        matches: await tx.matchesOf(tournamentId),
        rounds: await tx.roundSchedulesOf(tournamentId),
        stations: await tx.stationsOf(tournamentId),
      };
      return fn({ tx, state, now: this.clock.now() });
    });
  }

  /** Noms affichés de toutes les équipes des matchs du tournoi. */
  async names(tx: ScheduleTransaction, state: ScheduleState): Promise<Map<string, string>> {
    return tx.teamNames([...new Set(state.matches.flatMap(teamIdsOf))]);
  }

  /**
   * Écrit les matchs modifiés (`next` contre `before`). Horaire changé : le verrou des
   * pronostics est d'abord figé s'il est déjà atteint (`freezePredictionLock`, horloge du
   * serveur), et `next` reçoit la valeur écrite. Écriture conditionnelle au statut lu : une
   * action concurrente (saisie, lancement) donne 409 et tout est annulé.
   */
  async persistMatches(
    { tx, now }: WriteContext,
    before: ScheduleState,
    next: ScheduleState,
    ids: readonly string[],
    extra: (id: string) => MatchSchedulePatch = () => ({}),
  ): Promise<string[]> {
    const written: string[] = [];
    for (const id of ids) {
      const b = before.matches.find((m) => m.id === id)!;
      const a = next.matches.find((m) => m.id === id)!;
      const patch: MatchSchedulePatch = { ...extra(id) };
      if (!sameDate(a.scheduledAt, b.scheduledAt)) {
        patch.scheduledAt = a.scheduledAt;
        const frozen = freezePredictionLock({ now, match: b });
        if (!sameDate(frozen, b.lockedAt)) patch.lockedAt = frozen;
        a.lockedAt = frozen;
      }
      if (a.scheduleSource !== b.scheduleSource) patch.scheduleSource = a.scheduleSource;
      if (a.estimatedDurationMinutes !== b.estimatedDurationMinutes) {
        patch.estimatedDurationMinutes = a.estimatedDurationMinutes;
      }
      if (a.stationId !== b.stationId) patch.stationId = a.stationId;
      if (Object.keys(patch).length === 0) continue;
      if (!(await tx.updateMatch(id, b.status, patch))) {
        throw conflict(
          "concurrent_write",
          "Le match a changé pendant la requête (saisie ou lancement) : recharge et réessaie.",
        );
      }
      written.push(id);
    }
    return written;
  }

  /**
   * Matchs dont un horaire DÉJÀ fixé change d'au moins une minute, ou dont le poste déjà fixé
   * change ; jamais un match terminé, gagné d'office ou exempt. La toute première
   * planification (aucun horaire, aucun poste avant) est silencieuse.
   */
  notifiable(
    beforeCtx: ViewContext,
    afterCtx: ViewContext,
    ids: readonly string[],
  ): ScheduleMatchRow[] {
    return ids.flatMap((id) => {
      const b = beforeCtx.state.matches.find((m) => m.id === id);
      const a = afterCtx.state.matches.find((m) => m.id === id);
      if (!b || !a || isFinished(a) || isBye(a)) return [];
      const was = beforeCtx.effective.get(id)?.startsAt ?? null;
      const now = afterCtx.effective.get(id)?.startsAt ?? null;
      const moved = was !== null && differsByAMinute(was, now);
      const station = b.stationId !== null && b.stationId !== a.stationId;
      return moved || station ? [a] : [];
    });
  }

  /**
   * Notifications de reprogrammation, dans la transaction. `single` : MATCH_RESCHEDULED par
   * match ; `batch` : UN résumé MATCH_RESCHEDULED_DIGEST par personne (10 premiers matchs).
   */
  async notifyRescheduled(
    { tx, now }: WriteContext,
    beforeState: ScheduleState,
    afterState: ScheduleState,
    ids: readonly string[],
    mode: "single" | "batch",
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const names = await this.names(tx, afterState);
    const beforeCtx = viewContext(beforeState, names);
    const afterCtx = viewContext(afterState, names);
    const matches = this.notifiable(beforeCtx, afterCtx, ids);
    if (matches.length === 0) return 0;
    const members = await tx.membersOf([...new Set(matches.flatMap(teamIdsOf))]);
    const tournamentId = afterState.tournament.id;

    if (mode === "single") {
      let count = 0;
      for (const m of matches) {
        const entries = recipientsOf(m, members).map((r) => ({
          userId: r.userId,
          payload: rescheduledPayload(
            afterCtx,
            beforeCtx,
            m,
            r.teamId,
          ) as unknown as Prisma.InputJsonValue,
        }));
        count += await this.notifications.notifyEach(
          tx.outbox,
          entries,
          "MATCH_RESCHEDULED",
          `match-rescheduled:${m.id}:${now.getTime()}`,
          now,
        );
      }
      return count;
    }

    const perUser = new Map<string, MatchRescheduledPayload[]>();
    for (const m of matches) {
      for (const r of recipientsOf(m, members)) {
        const list = perUser.get(r.userId) ?? [];
        list.push(rescheduledPayload(afterCtx, beforeCtx, m, r.teamId));
        perUser.set(r.userId, list);
      }
    }
    const entries = [...perUser.entries()].map(([userId, list]) => {
      const sorted = [...list].sort(
        (x, y) =>
          (x.scheduledAt ?? "\uffff").localeCompare(y.scheduledAt ?? "\uffff") ||
          x.matchId.localeCompare(y.matchId),
      );
      const payload: MatchRescheduledDigestPayload = {
        tournamentId,
        total: sorted.length,
        matches: sorted.slice(0, NOTIFICATION_LIMITS.digestMax),
      };
      return { userId, payload: payload as unknown as Prisma.InputJsonValue };
    });
    return this.notifications.notifyEach(
      tx.outbox,
      entries,
      "MATCH_RESCHEDULED_DIGEST",
      `schedule-digest:${tournamentId}:${now.getTime()}`,
      now,
    );
  }

  private async afterCommit(after: AfterCommit): Promise<void> {
    if (after.notified > 0) await this.notifications.kick();
    if (after.matchIds.length > 0) {
      this.realtime.scheduleUpdated({
        tournamentId: after.tournamentId,
        matchIds: after.matchIds.slice(0, 256),
        updatedAt: this.clock.now().toISOString(),
      });
    }
  }
}
