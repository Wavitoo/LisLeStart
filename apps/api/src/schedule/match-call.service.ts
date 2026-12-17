/**
 * Appel d'un match (#46) : l'administrateur appelle les joueurs à leur poste. L'appel horodate
 * (horloge du serveur), passe le match au statut CALLED et notifie tous les membres des deux
 * équipes. Il NE démarre PAS le match : le début réel et la fermeture des pronostics restent
 * `POST /matches/:id/start` (#54). Rappel permis après un délai minimal (429 avant).
 */
import { Injectable } from "@nestjs/common";
import type { AuthUser, MatchCalledPayload } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { NotificationsService } from "../notifications/notifications.service";
import { RealtimeService } from "../realtime/realtime.service";
import {
  assertConfirmed,
  assertInternal,
  assertStationsAllowed,
  cloneState,
  conflict,
  conflictsOf,
  invalid,
  isBye,
  isFinished,
  isStarted,
  matchRef,
  matchView,
  notFound,
  recipientsOf,
  teamIdsOf,
  toConflictView,
  tooSoon,
  viewContext,
  type MatchScheduleView,
} from "./schedule.context";
import { SCHEDULE_LIMITS } from "./schedule.limits";
import type { ScheduleMatchRow } from "./schedule.repository";
import type { CallInput } from "./schedule.schemas";
import { ScheduleWriter, type WriteContext } from "./schedule.writer";

export interface MatchCallView {
  match: MatchScheduleView;
  /** true : le match était déjà appelé (rappel). */
  reminder: boolean;
  notified: number;
  conflicts: ReturnType<typeof toConflictView>[];
}

@Injectable()
export class MatchCallService {
  constructor(
    private readonly writer: ScheduleWriter,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  private find(ctx: WriteContext, matchId: string): ScheduleMatchRow {
    const m = ctx.state.matches.find((x) => x.id === matchId);
    if (!m) throw notFound("Match");
    return m;
  }

  async call(matchId: string, body: CallInput, actor: AuthUser): Promise<MatchCallView> {
    const tournamentId = await this.writer.tournamentOfMatch(matchId);
    const result = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const m = this.find(ctx, matchId);
      if (isBye(m) || m.slots.length < 2 || m.slots.some((s) => s.participantId === null)) {
        throw conflict(
          "participants_unknown",
          "Un camp de ce match n'est pas encore connu (ou c'est un exempt) : impossible de l'appeler.",
        );
      }
      if (isFinished(m))
        throw conflict("match_finished", "Ce match est terminé ou gagné d'office.");
      if (isStarted(m)) throw conflict("match_started", "Ce match a déjà commencé.");
      if (m.calledAt) {
        const elapsed = ctx.now.getTime() - m.calledAt.getTime();
        if (elapsed < SCHEDULE_LIMITS.recallDelayMs) {
          throw tooSoon(Math.ceil((SCHEDULE_LIMITS.recallDelayMs - elapsed) / 1000));
        }
      }

      const next = cloneState(ctx.state);
      const target = next.matches.find((x) => x.id === matchId)!;
      let conflicts: ReturnType<typeof conflictsOf> = [];
      if (body.stationId !== undefined && body.stationId !== m.stationId) {
        assertStationsAllowed(ctx.state.tournament);
        const station = ctx.state.stations.find((s) => s.id === body.stationId);
        if (!station)
          throw invalid([{ field: "stationId", message: "Poste introuvable dans ce tournoi." }]);
        if (!station.active) throw conflict("station_inactive", "Ce poste est désactivé.");
        target.stationId = body.stationId;
        conflicts = conflictsOf(next, new Set([matchId]));
        assertConfirmed(conflicts, body.confirmConflicts);
      }
      const reminder = m.status === "called";
      const callCount = m.callCount + 1;
      target.status = "called";
      target.calledAt = ctx.now;
      target.callCount = callCount;
      await this.writer.persistMatches(ctx, ctx.state, next, [matchId], () => ({
        status: "called",
        calledAt: ctx.now,
        callCount,
      }));

      const names = await this.writer.names(ctx.tx, next);
      const view = viewContext(next, names);
      const members = await ctx.tx.membersOf(teamIdsOf(target));
      const notified = await this.notifications.notifyEach(
        ctx.tx.outbox,
        recipientsOf(target, members).map((r) => {
          const payload: MatchCalledPayload = {
            ...matchRef(view, target, r.teamId),
            reminder,
            callCount,
          };
          return { userId: r.userId, payload: payload as unknown as Prisma.InputJsonValue };
        }),
        "MATCH_CALLED",
        `match-called:${matchId}:${callCount}`,
        ctx.now,
      );
      await this.audit.record(
        {
          actorId: actor.id,
          action: "match.called",
          target: `match:${matchId}`,
          before: { status: m.status, callCount: m.callCount, stationId: m.stationId },
          after: {
            tournamentId,
            stageId: m.stageId,
            status: "called",
            callCount,
            reminder,
            stationId: target.stationId,
            calledAt: ctx.now.toISOString(),
          },
        },
        ctx.tx.db,
      );
      return {
        view: {
          match: matchView(view, target),
          reminder,
          notified,
          conflicts: conflicts.map(toConflictView),
        },
        slots: target.slots,
        after: { tournamentId, matchIds: [matchId], notified },
      };
    });
    this.broadcast(tournamentId, matchId, "called", result.slots);
    return result.view;
  }

  async cancel(matchId: string, actor: AuthUser): Promise<MatchCallView> {
    const tournamentId = await this.writer.tournamentOfMatch(matchId);
    const result = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const m = this.find(ctx, matchId);
      if (m.status !== "called") {
        throw conflict("not_called", "Ce match n'est pas appelé : rien à annuler.");
      }
      const next = cloneState(ctx.state);
      const target = next.matches.find((x) => x.id === matchId)!;
      target.status = "scheduled";
      // calledAt est gardé : le délai minimal entre deux appels s'applique aussi après une annulation
      await this.writer.persistMatches(ctx, ctx.state, next, [matchId], () => ({
        status: "scheduled",
      }));

      const names = await this.writer.names(ctx.tx, next);
      const view = viewContext(next, names);
      const members = await ctx.tx.membersOf(teamIdsOf(target));
      const notified = await this.notifications.notifyEach(
        ctx.tx.outbox,
        recipientsOf(target, members).map((r) => ({
          userId: r.userId,
          payload: matchRef(view, target, r.teamId) as unknown as Prisma.InputJsonValue,
        })),
        "MATCH_CALL_CANCELLED",
        `match-call-cancelled:${matchId}:${m.callCount}`,
        ctx.now,
      );
      await this.audit.record(
        {
          actorId: actor.id,
          action: "match.call.cancelled",
          target: `match:${matchId}`,
          before: { status: "called", callCount: m.callCount },
          after: { tournamentId, stageId: m.stageId, status: "scheduled", callCount: m.callCount },
        },
        ctx.tx.db,
      );
      return {
        view: { match: matchView(view, target), reminder: false, notified, conflicts: [] },
        slots: target.slots,
        after: { tournamentId, matchIds: [matchId], notified },
      };
    });
    this.broadcast(tournamentId, matchId, "scheduled", result.slots);
    return result.view;
  }

  /** Le dashboard suit le statut « appelé » comme les autres changements de match. */
  private broadcast(
    tournamentId: string,
    matchId: string,
    status: "called" | "scheduled",
    slots: ScheduleMatchRow["slots"],
  ): void {
    this.realtime.matchUpdated({
      tournamentId,
      matchId,
      status,
      slots: slots.map((s) => ({ participantId: s.participantId, score: s.score })),
      winnerId: null,
      updatedAt: this.clock.now().toISOString(),
    });
  }
}
