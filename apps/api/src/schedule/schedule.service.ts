/**
 * Planification des matchs (#46) : horaires par tour et par match, durées, décalage groupé,
 * aperçu des conflits, suggestion de postes et lectures publiques.
 *
 * Hiérarchie des horaires et des durées : match > tour > phase > jeu > constante (moteur,
 * `effectiveSchedule`). Un horaire de tour est RECOPIÉ sur `Match.scheduledAt` (source ROUND)
 * pour que le verrou des pronostics (#54) le lise ; un horaire fixé sur un match (MANUAL) n'est
 * jamais écrasé par une réapplication de l'horaire de son tour.
 */
import { Injectable } from "@nestjs/common";
import { shiftSchedule, suggestStations, type UnplacedReason } from "@lislestart/engine";
import type { AuthUser, ScheduleConflictView } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import type { FieldError } from "../app.setup";
import { AuditService } from "../audit/audit.service";
import { formatScheduleLabel, localDay } from "../notifications/notifications.text";
import {
  assertConfirmed,
  assertInternal,
  assertStationsAllowed,
  cloneState,
  conflict,
  conflictsOf,
  effectiveOf,
  invalid,
  isBye,
  isFinished,
  isPlannable,
  isStarted,
  matchView,
  notFound,
  teamIdsOf,
  toConflictView,
  viewContext,
  type MatchScheduleView,
  type ScheduleState,
} from "./schedule.context";
import type { RoundScheduleRow, ScheduleMatchRow } from "./schedule.repository";
import type {
  MatchScheduleChange,
  PatchMatchScheduleInput,
  PreviewInput,
  PutMatchesInput,
  PutRoundsInput,
  ScheduleQuery,
  ShiftInput,
} from "./schedule.schemas";
import { ScheduleWriter, type AfterCommit, type WriteContext } from "./schedule.writer";

export interface ScheduleChangeView {
  tournamentId: string;
  timezone: string;
  /** Matchs réellement modifiés, avec leur horaire effectif. */
  changed: MatchScheduleView[];
  /** Avertissements, et conflits bloquants acceptés avec confirmConflicts. */
  conflicts: ScheduleConflictView[];
  /** Notifications créées (une par destinataire). */
  notified: number;
}

export interface RoundView {
  round: number;
  bracket: string | null;
  startsAt: string | null;
  startsAtLabel: string | null;
  durationMinutes: number | null;
  matchCount: number;
}

export interface RoundsView {
  stageId: string;
  timezone: string;
  rounds: RoundView[];
}

export interface PreviewView {
  tournamentId: string;
  timezone: string;
  conflicts: ScheduleConflictView[];
  matches: MatchScheduleView[];
}

export interface StationSuggestionView {
  stageId: string;
  assignments: {
    matchId: string;
    round: number;
    number: number;
    stationId: string;
    stationName: string;
  }[];
  unplaced: { matchId: string; round: number; number: number; reason: UnplacedReason }[];
}

export interface TournamentScheduleView {
  tournamentId: string;
  timezone: string;
  /** Heure du serveur qui fait foi (ISO 8601). */
  serverTime: string;
  days: {
    /** Jour calendaire dans le fuseau du tournoi (AAAA-MM-JJ). */
    day: string;
    rounds: { stageId: string; stageOrder: number; round: number; matches: MatchScheduleView[] }[];
  }[];
  /** Matchs sans horaire. */
  unscheduled: MatchScheduleView[];
}

export interface MyScheduleView {
  tournamentId: string;
  timezone: string;
  serverTime: string;
  matches: MatchScheduleView[];
}

const PAST = "L'horaire ne peut pas être dans le passé (heure du serveur).";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

const iso = (d: Date | null) => d?.toISOString() ?? null;

const byStart = (a: MatchScheduleView, b: MatchScheduleView) =>
  (a.scheduledAt ?? "\uffff").localeCompare(b.scheduledAt ?? "\uffff") ||
  a.stageOrder - b.stageOrder ||
  a.round - b.round ||
  a.number - b.number;

@Injectable()
export class ScheduleService {
  constructor(
    private readonly writer: ScheduleWriter,
    private readonly audit: AuditService,
  ) {}

  // --- Modifications en mémoire (aucune écriture) --------------------------------------------

  /** Applique des horaires de tour à `next` ; renvoie les matchs touchés. */
  private applyRounds(
    next: ScheduleState,
    stageId: string,
    tours: PutRoundsInput["tours"],
    now: Date,
    errors: FieldError[],
  ): string[] {
    const touched: string[] = [];
    tours.forEach((t, i) => {
      const inRound = next.matches.filter((m) => m.stageId === stageId && m.round === t.round);
      if (inRound.length === 0) {
        errors.push({
          field: `tours.${i}.round`,
          message: `Aucun match au tour ${t.round} de cette phase.`,
        });
        return;
      }
      if (t.startsAt.getTime() < now.getTime()) {
        errors.push({ field: `tours.${i}.startsAt`, message: PAST });
        return;
      }
      const row: RoundScheduleRow = {
        stageId,
        round: t.round,
        startsAt: t.startsAt,
        durationMinutes: t.durationMinutes,
      };
      const index = next.rounds.findIndex((r) => r.stageId === stageId && r.round === t.round);
      if (index >= 0) next.rounds[index] = row;
      else next.rounds.push(row);
      for (const m of inRound) {
        touched.push(m.id);
        // Jamais un horaire fixé à la main, jamais un match démarré ou terminé
        if (!isPlannable(m) || m.scheduleSource === "MANUAL") continue;
        m.scheduledAt = t.startsAt;
        m.scheduleSource = "ROUND";
      }
    });
    return touched;
  }

  /** Applique des changements par match à `next` (validations comprises). */
  private applyMatchChanges(
    next: ScheduleState,
    changes: readonly MatchScheduleChange[],
    now: Date,
    errors: FieldError[],
    field: (i: number, name: string) => string,
    stageId: string | null,
  ): string[] {
    const touched: string[] = [];
    changes.forEach((c, i) => {
      const m = next.matches.find((x) => x.id === c.matchId);
      if (!m || (stageId !== null && m.stageId !== stageId)) {
        errors.push({ field: field(i, "matchId"), message: "Match introuvable dans cette phase." });
        return;
      }
      this.assertChangeable(m);
      if (c.scheduledAt !== undefined) {
        if (c.scheduledAt === null) {
          // Retour à l'horaire du tour s'il existe ; sinon plus d'horaire
          const round = next.rounds.find((r) => r.stageId === m.stageId && r.round === m.round);
          m.scheduledAt = round?.startsAt ?? null;
          m.scheduleSource = round ? "ROUND" : null;
        } else if (c.scheduledAt.getTime() < now.getTime()) {
          errors.push({ field: field(i, "scheduledAt"), message: PAST });
          return;
        } else {
          m.scheduledAt = c.scheduledAt;
          m.scheduleSource = "MANUAL";
        }
      }
      if (c.estimatedDurationMinutes !== undefined) {
        m.estimatedDurationMinutes = c.estimatedDurationMinutes;
      }
      if (c.stationId !== undefined) {
        if (c.stationId !== null) {
          assertStationsAllowed(next.tournament);
          const station = next.stations.find((s) => s.id === c.stationId);
          if (!station) {
            errors.push({
              field: field(i, "stationId"),
              message: "Poste introuvable dans ce tournoi.",
            });
            return;
          }
          if (!station.active) {
            throw conflict(
              "station_inactive",
              "Ce poste est désactivé : réactive-le ou choisis-en un autre.",
            );
          }
        }
        m.stationId = c.stationId;
      }
      touched.push(m.id);
    });
    return touched;
  }

  /** 409 : un match démarré, terminé, gagné d'office ou exempt ne se planifie plus. */
  private assertChangeable(m: ScheduleMatchRow): void {
    if (isBye(m)) throw conflict("match_finished", "Ce match est un exempt : il ne se joue pas.");
    if (isFinished(m)) {
      throw conflict(
        "match_finished",
        "Ce match est terminé ou gagné d'office : sa planification est figée.",
      );
    }
    if (isStarted(m)) {
      throw conflict("match_started", "Ce match a commencé : son horaire et son poste sont figés.");
    }
  }

  private changeView(
    next: ScheduleState,
    names: Map<string, string>,
    ids: string[],
    conflicts: ReturnType<typeof conflictsOf>,
    notified: number,
  ): ScheduleChangeView {
    const view = viewContext(next, names);
    return {
      tournamentId: next.tournament.id,
      timezone: next.tournament.timezone,
      changed: ids.map((id) =>
        matchView(
          view,
          next.matches.find((m) => m.id === id)!,
        ),
      ),
      conflicts: conflicts.map(toConflictView),
      notified,
    };
  }

  /** Après validation : conflits, écriture, notifications, audit. */
  private async commit(
    ctx: WriteContext,
    next: ScheduleState,
    touched: string[],
    confirm: boolean,
    mode: "single" | "batch",
    audit: (written: string[]) => Promise<void>,
  ): Promise<{ view: ScheduleChangeView; after: AfterCommit }> {
    const conflicts = conflictsOf(next, new Set(touched));
    assertConfirmed(conflicts, confirm);
    const written = await this.writer.persistMatches(ctx, ctx.state, next, [...new Set(touched)]);
    const notified = await this.writer.notifyRescheduled(ctx, ctx.state, next, written, mode);
    await audit(written);
    const names = await this.writer.names(ctx.tx, next);
    return {
      view: this.changeView(next, names, written, conflicts, notified),
      after: { tournamentId: next.tournament.id, matchIds: written, notified },
    };
  }

  private snapshot(m: ScheduleMatchRow) {
    return {
      scheduledAt: iso(m.scheduledAt),
      scheduleSource: m.scheduleSource,
      estimatedDurationMinutes: m.estimatedDurationMinutes,
      stationId: m.stationId,
    };
  }

  private auditMatches(
    ctx: WriteContext,
    next: ScheduleState,
    actor: AuthUser,
    confirmed: boolean,
  ) {
    return async (written: string[]) => {
      for (const id of written) {
        const b = ctx.state.matches.find((m) => m.id === id)!;
        const a = next.matches.find((m) => m.id === id)!;
        await this.audit.record(
          {
            actorId: actor.id,
            action: "schedule.match.changed",
            target: `match:${id}`,
            before: json({
              tournamentId: next.tournament.id,
              stageId: b.stageId,
              ...this.snapshot(b),
            }),
            after: json({
              tournamentId: next.tournament.id,
              stageId: a.stageId,
              ...this.snapshot(a),
              lockedAt: iso(a.lockedAt),
              confirmedConflicts: confirmed,
            }),
          },
          ctx.tx.db,
        );
      }
    };
  }

  // --- Horaires par tour ---------------------------------------------------------------------

  async rounds(stageId: string): Promise<RoundsView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    return this.writer.read(tournamentId, async ({ state }) => this.roundsView(state, stageId));
  }

  private roundsView(state: ScheduleState, stageId: string): RoundsView {
    const matches = state.matches.filter((m) => m.stageId === stageId && !isBye(m));
    const rounds = [...new Set(matches.map((m) => m.round))].sort((a, b) => a - b);
    const sides = viewContext(state, new Map()).sides;
    return {
      stageId,
      timezone: state.tournament.timezone,
      rounds: rounds.map((round) => {
        const row = state.rounds.find((r) => r.stageId === stageId && r.round === round);
        const first = matches.find((m) => m.round === round);
        return {
          round,
          bracket: first ? (sides.get(first.id) ?? null) : null,
          startsAt: iso(row?.startsAt ?? null),
          startsAtLabel: formatScheduleLabel(row?.startsAt ?? null, state.tournament.timezone),
          durationMinutes: row?.durationMinutes ?? null,
          matchCount: matches.filter((m) => m.round === round).length,
        };
      }),
    };
  }

  async putRounds(
    stageId: string,
    body: PutRoundsInput,
    actor: AuthUser,
  ): Promise<ScheduleChangeView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    const { view } = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const next = cloneState(ctx.state);
      const errors: FieldError[] = [];
      const touched = this.applyRounds(next, stageId, body.tours, ctx.now, errors);
      if (errors.length > 0) throw invalid(errors);
      const result = await this.commit(
        ctx,
        next,
        touched,
        body.confirmConflicts,
        "batch",
        async (written) => {
          for (const t of body.tours) {
            const before = ctx.state.rounds.find(
              (r) => r.stageId === stageId && r.round === t.round,
            );
            const inRound = new Set(
              next.matches
                .filter((m) => m.stageId === stageId && m.round === t.round)
                .map((m) => m.id),
            );
            await this.audit.record(
              {
                actorId: actor.id,
                action: "schedule.round.changed",
                target: `stage:${stageId}`,
                before: json({
                  tournamentId,
                  stageId,
                  round: t.round,
                  startsAt: iso(before?.startsAt ?? null),
                  durationMinutes: before?.durationMinutes ?? null,
                }),
                after: json({
                  tournamentId,
                  stageId,
                  round: t.round,
                  startsAt: t.startsAt.toISOString(),
                  durationMinutes: t.durationMinutes,
                  matchesUpdated: written.filter((id) => inRound.has(id)).length,
                  confirmedConflicts: body.confirmConflicts,
                }),
              },
              ctx.tx.db,
            );
          }
        },
      );
      await ctx.tx.upsertRoundSchedules(
        body.tours.map((t) => ({
          stageId,
          round: t.round,
          startsAt: t.startsAt,
          durationMinutes: t.durationMinutes,
        })),
      );
      return result;
    });
    return view;
  }

  async deleteRounds(
    stageId: string,
    round: number | undefined,
    actor: AuthUser,
  ): Promise<ScheduleChangeView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    const { view } = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const removed = ctx.state.rounds.filter(
        (r) => r.stageId === stageId && (round === undefined || r.round === round),
      );
      if (removed.length === 0) throw notFound("Horaire de tour");
      const next = cloneState(ctx.state);
      next.rounds = next.rounds.filter(
        (r) => !removed.some((x) => x.stageId === r.stageId && x.round === r.round),
      );
      const touched: string[] = [];
      for (const m of next.matches) {
        if (m.stageId !== stageId || !removed.some((r) => r.round === m.round)) continue;
        if (!isPlannable(m) || m.scheduleSource !== "ROUND") continue;
        m.scheduledAt = null;
        m.scheduleSource = null;
        touched.push(m.id);
      }
      const result = await this.commit(ctx, next, touched, true, "batch", async (written) => {
        for (const r of removed) {
          await this.audit.record(
            {
              actorId: actor.id,
              action: "schedule.round.changed",
              target: `stage:${stageId}`,
              before: json({
                tournamentId,
                stageId,
                round: r.round,
                startsAt: r.startsAt.toISOString(),
                durationMinutes: r.durationMinutes,
              }),
              after: json({
                tournamentId,
                stageId,
                round: r.round,
                startsAt: null,
                matchesUpdated: written.length,
              }),
            },
            ctx.tx.db,
          );
        }
      });
      await ctx.tx.deleteRoundSchedules(stageId, round === undefined ? null : [round]);
      return result;
    });
    return view;
  }

  // --- Horaires par match --------------------------------------------------------------------

  async patchMatch(
    matchId: string,
    body: PatchMatchScheduleInput,
    actor: AuthUser,
  ): Promise<ScheduleChangeView> {
    const tournamentId = await this.writer.tournamentOfMatch(matchId);
    const { view } = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const next = cloneState(ctx.state);
      const errors: FieldError[] = [];
      const { confirmConflicts, ...change } = body;
      const touched = this.applyMatchChanges(
        next,
        [{ matchId, ...change }],
        ctx.now,
        errors,
        (_, name) => name,
        null,
      );
      if (errors.length > 0) throw invalid(errors);
      return this.commit(
        ctx,
        next,
        touched,
        confirmConflicts,
        "single",
        this.auditMatches(ctx, next, actor, confirmConflicts),
      );
    });
    return view;
  }

  async putMatches(
    stageId: string,
    body: PutMatchesInput,
    actor: AuthUser,
  ): Promise<ScheduleChangeView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    const { view } = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const next = cloneState(ctx.state);
      const errors: FieldError[] = [];
      const touched = this.applyMatchChanges(
        next,
        body.matches,
        ctx.now,
        errors,
        (i, name) => `matches.${i}.${name}`,
        stageId,
      );
      if (errors.length > 0) throw invalid(errors);
      return this.commit(
        ctx,
        next,
        touched,
        body.confirmConflicts,
        "batch",
        this.auditMatches(ctx, next, actor, body.confirmConflicts),
      );
    });
    return view;
  }

  // --- Décalage groupé ------------------------------------------------------------------------

  async shift(stageId: string, body: ShiftInput, actor: AuthUser): Promise<ScheduleChangeView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    const { view } = await this.writer.write(tournamentId, async (ctx) => {
      assertInternal(ctx.state.tournament);
      const from = body.fromRound ?? 1;
      const next = cloneState(ctx.state);
      const effective = effectiveOf(ctx.state);
      const shiftedRounds = next.rounds.filter((r) => r.stageId === stageId && r.round >= from);
      for (const r of shiftedRounds)
        r.startsAt = new Date(r.startsAt.getTime() + body.minutes * 60_000);
      const candidates = next.matches.filter(
        (m) => m.stageId === stageId && m.round >= from && isPlannable(m),
      );
      const shifted = shiftSchedule(
        candidates.map((m) => ({ matchId: m.id, startsAt: effective.get(m.id)?.startsAt ?? null })),
        body.minutes,
      );
      const tooEarly = [
        ...shifted.filter((s) => s.after.getTime() < ctx.now.getTime()).map((s) => s.matchId),
        ...shiftedRounds
          .filter((r) => r.startsAt.getTime() < ctx.now.getTime())
          .map((r) => `tour ${r.round}`),
      ];
      if (tooEarly.length > 0) {
        throw invalid([
          {
            field: "minutes",
            message: `Ce décalage placerait ${tooEarly.length} horaire(s) dans le passé.`,
          },
        ]);
      }
      for (const s of shifted) {
        const m = next.matches.find((x) => x.id === s.matchId)!;
        const round = shiftedRounds.find((r) => r.round === m.round);
        if (m.scheduleSource !== "MANUAL" && round) {
          m.scheduledAt = round.startsAt;
          m.scheduleSource = "ROUND";
        } else {
          m.scheduledAt = s.after;
          m.scheduleSource = "MANUAL";
        }
      }
      if (shifted.length === 0 && shiftedRounds.length === 0) {
        throw conflict(
          "nothing_to_shift",
          "Aucun horaire à décaler dans cette phase (matchs sans horaire ou déjà joués).",
        );
      }
      const touched = shifted.map((s) => s.matchId);
      const result = await this.commit(
        ctx,
        next,
        touched,
        body.confirmConflicts,
        "batch",
        async (written) => {
          await this.audit.record(
            {
              actorId: actor.id,
              action: "schedule.shifted",
              target: `stage:${stageId}`,
              after: json({
                tournamentId,
                stageId,
                fromRound: from,
                minutes: body.minutes,
                rounds: shiftedRounds.map((r) => r.round),
                matches: written.map((id) => ({
                  matchId: id,
                  before: iso(ctx.state.matches.find((m) => m.id === id)!.scheduledAt),
                  after: iso(next.matches.find((m) => m.id === id)!.scheduledAt),
                })),
                confirmedConflicts: body.confirmConflicts,
              }),
            },
            ctx.tx.db,
          );
        },
      );
      await ctx.tx.upsertRoundSchedules(shiftedRounds);
      return result;
    });
    return view;
  }

  // --- Aperçu (aucune écriture) ---------------------------------------------------------------

  async preview(stageId: string, body: PreviewInput): Promise<PreviewView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    return this.writer.read(tournamentId, async ({ tx, state, now }) => {
      assertInternal(state.tournament);
      const next = cloneState(state);
      const errors: FieldError[] = [];
      const touched = [
        ...(body.tours ? this.applyRounds(next, stageId, body.tours, now, errors) : []),
        ...(body.matches
          ? this.applyMatchChanges(
              next,
              body.matches,
              now,
              errors,
              (i, name) => `matches.${i}.${name}`,
              stageId,
            )
          : []),
      ];
      if (errors.length > 0) throw invalid(errors);
      const concerned = new Set(
        touched.length > 0
          ? touched
          : next.matches.filter((m) => m.stageId === stageId).map((m) => m.id),
      );
      const names = await this.writer.names(tx, next);
      const view = viewContext(next, names);
      return {
        tournamentId,
        timezone: state.tournament.timezone,
        conflicts: conflictsOf(next, concerned).map(toConflictView),
        matches: next.matches
          .filter((m) => concerned.has(m.id) && !isBye(m))
          .map((m) => matchView(view, m)),
      };
    });
  }

  // --- Suggestion de postes (aucune écriture) -----------------------------------------------

  async stationSuggestion(stageId: string): Promise<StationSuggestionView> {
    const tournamentId = await this.writer.tournamentOfStage(stageId);
    return this.writer.read(tournamentId, async ({ state }) => {
      assertStationsAllowed(state.tournament);
      const effective = effectiveOf(state);
      const candidates = state.matches.filter((m) => m.stageId === stageId && isPlannable(m));
      const busy = state.matches.flatMap((m) => {
        const e = effective.get(m.id)!;
        if (
          m.stageId === stageId ||
          !m.stationId ||
          !e.startsAt ||
          !e.endsAt ||
          isFinished(m) ||
          isBye(m)
        ) {
          return [];
        }
        return [{ stationId: m.stationId, startsAt: e.startsAt, endsAt: e.endsAt }];
      });
      const active = state.stations.filter((s) => s.active);
      const result = suggestStations(
        candidates.map((m) => ({
          matchId: m.id,
          round: m.round,
          number: m.number,
          startsAt: effective.get(m.id)!.startsAt,
          endsAt: effective.get(m.id)!.endsAt,
        })),
        active.map((s) => ({ id: s.id, order: s.order })),
        busy,
      );
      const ref = (id: string) => state.matches.find((m) => m.id === id)!;
      return {
        stageId,
        assignments: result.assignments.map((a) => ({
          matchId: a.matchId,
          round: ref(a.matchId).round,
          number: ref(a.matchId).number,
          stationId: a.stationId,
          stationName: active.find((s) => s.id === a.stationId)!.name,
        })),
        unplaced: result.unplaced.map((u) => ({
          matchId: u.matchId,
          round: ref(u.matchId).round,
          number: ref(u.matchId).number,
          reason: u.reason,
        })),
      };
    });
  }

  // --- Lectures -------------------------------------------------------------------------------

  async tournamentSchedule(
    tournamentId: string,
    user: AuthUser | undefined,
    query: ScheduleQuery,
  ): Promise<TournamentScheduleView> {
    return this.writer.read(tournamentId, async ({ tx, state, now }) => {
      // Tournoi privé : introuvable pour qui n'est pas administrateur (existence non révélée)
      if (!state.tournament.isPublic && user?.role !== "admin") throw notFound("Tournoi");
      const names = await this.writer.names(tx, state);
      const view = viewContext(state, names);
      const tz = state.tournament.timezone;
      const all = state.matches
        .filter((m) => !isBye(m))
        .filter((m) => !query.teamId || teamIdsOf(m).includes(query.teamId))
        .filter((m) => !query.stationId || m.stationId === query.stationId)
        .map((m) => matchView(view, m));
      const scheduled = all.filter((m) => m.scheduledAt !== null);
      const days = new Map<string, MatchScheduleView[]>();
      for (const m of scheduled.sort(byStart)) {
        const day = localDay(new Date(m.scheduledAt!), tz);
        if (query.day && day !== query.day) continue;
        days.set(day, [...(days.get(day) ?? []), m]);
      }
      return {
        tournamentId,
        timezone: tz,
        serverTime: now.toISOString(),
        days: [...days.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, matches]) => {
            const rounds = new Map<
              string,
              { stageId: string; stageOrder: number; round: number; matches: MatchScheduleView[] }
            >();
            for (const m of matches) {
              const key = `${m.stageId}:${m.round}`;
              const group = rounds.get(key) ?? {
                stageId: m.stageId,
                stageOrder: m.stageOrder,
                round: m.round,
                matches: [],
              };
              group.matches.push(m);
              rounds.set(key, group);
            }
            return { day, rounds: [...rounds.values()] };
          }),
        unscheduled: query.day ? [] : all.filter((m) => m.scheduledAt === null).sort(byStart),
      };
    });
  }

  async mySchedule(tournamentId: string, user: AuthUser): Promise<MyScheduleView> {
    return this.writer.read(tournamentId, async ({ tx, state, now }) => {
      const teams = await tx.teamsOfUser(tournamentId, user.id);
      if (!state.tournament.isPublic && user.role !== "admin" && teams.length === 0) {
        throw notFound("Tournoi");
      }
      const names = await this.writer.names(tx, state);
      const view = viewContext(state, names);
      return {
        tournamentId,
        timezone: state.tournament.timezone,
        serverTime: now.toISOString(),
        matches: state.matches
          .filter(
            (m) => !isBye(m) && !isFinished(m) && teamIdsOf(m).some((id) => teams.includes(id)),
          )
          .map((m) => matchView(view, m))
          .sort(byStart),
      };
    });
  }
}
