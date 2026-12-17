/**
 * État de planification d'un tournoi (#46) et calculs communs : horaires effectifs (moteur),
 * conflits, vues, destinataires et charges utiles des notifications. Aucune E/S ici : le
 * service charge l'état, ce module calcule.
 */
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  detectScheduleConflicts,
  effectiveSchedule,
  type ConflictSlot,
  type EffectiveSchedule,
  type FeedLink,
  type ScheduleConflict,
} from "@lislestart/engine";
import type {
  MatchRescheduledPayload,
  NotificationMatchRef,
  ScheduleConflictView,
  StationKind,
} from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { isEliminationFormat, rebuild } from "../matches/bracket";
import type { MatchStatusName, StoredMatch } from "../matches/matches.repository";
import { formatScheduleLabel } from "../notifications/notifications.text";
import { SCHEDULE_LIMITS } from "./schedule.limits";
import type {
  MemberRow,
  RoundScheduleRow,
  ScheduleMatchRow,
  ScheduleStage,
  ScheduleTournament,
  StationRow,
} from "./schedule.repository";

// --- Erreurs ---------------------------------------------------------------------------------

export const conflict = (code: string, message: string, details?: object) =>
  new ConflictException({ statusCode: 409, code, message, ...(details ? { details } : {}) });

export const invalid = (errors: FieldError[]) =>
  new BadRequestException({
    statusCode: 400,
    message: "Certains champs sont invalides.",
    errors,
  });

export const tooSoon = (retryAfterSeconds: number) =>
  new HttpException(
    {
      statusCode: 429,
      code: "recall_too_soon",
      message:
        `Ce match a été appelé il y a moins de ${SCHEDULE_LIMITS.recallDelayMs / 60_000} ` +
        `minutes : réessaie dans ${retryAfterSeconds} secondes.`,
      details: { retryAfterSeconds },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const notFound = (what: string) => new NotFoundException(`${what} introuvable.`);

export const IMPORTED_MESSAGE =
  "Tournoi importé en lecture seule : sa planification suit la source.";

/** Tournoi importé (ou en lecture seule) : 409. */
export function assertInternal(t: ScheduleTournament): void {
  if (t.readOnly || t.source !== "internal") throw conflict("imported", IMPORTED_MESSAGE);
}

/** Postes : tournoi interne, en présentiel ou hybride. */
export function assertStationsAllowed(t: ScheduleTournament): void {
  assertInternal(t);
  if (t.location === "online") {
    throw conflict(
      "online",
      "Tournoi en ligne : pas de poste, de table ni de terrain. Passe le tournoi en présentiel " +
        "ou hybride pour en déclarer.",
    );
  }
}

// --- État ------------------------------------------------------------------------------------

export const FINISHED: readonly MatchStatusName[] = ["done", "forfeit"];
export const STARTED: readonly MatchStatusName[] = ["live", "disputed"];

export const isBye = (m: ScheduleMatchRow) => m.slots.some((s) => s.isBye);
export const isFinished = (m: ScheduleMatchRow) => FINISHED.includes(m.status);
export const isStarted = (m: ScheduleMatchRow) =>
  m.startedAt !== null || STARTED.includes(m.status);
/** Un match encore planifiable : ni exempt, ni démarré, ni terminé, ni gagné d'office. */
export const isPlannable = (m: ScheduleMatchRow) => !isBye(m) && !isStarted(m) && !isFinished(m);

export const teamIdsOf = (m: ScheduleMatchRow): string[] =>
  m.slots.flatMap((s) => (s.participantId && !s.isBye ? [s.participantId] : []));

export interface ScheduleState {
  tournament: ScheduleTournament;
  stages: ScheduleStage[];
  matches: ScheduleMatchRow[];
  rounds: RoundScheduleRow[];
  stations: StationRow[];
}

/** Copie de travail : les modifications s'appliquent ici avant toute écriture. */
export function cloneState(state: ScheduleState): ScheduleState {
  return {
    ...state,
    matches: state.matches.map((m) => ({ ...m, slots: m.slots.map((s) => ({ ...s })) })),
    rounds: state.rounds.map((r) => ({ ...r })),
  };
}

const stageDurationOf = (settings: Record<string, unknown>): number | null => {
  const value = settings.matchDurationMinutes;
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SCHEDULE_LIMITS.minDurationMinutes &&
    value <= SCHEDULE_LIMITS.maxDurationMinutes
    ? value
    : null;
};

/** Horaires et durées effectifs (hiérarchie du moteur), par identifiant de match. */
export function effectiveOf(state: ScheduleState): Map<string, EffectiveSchedule> {
  const list = effectiveSchedule(
    state.matches.map((m) => ({
      id: m.id,
      stageId: m.stageId,
      round: m.round,
      number: m.number,
      scheduledAt: m.scheduledAt,
      scheduleSource: m.scheduleSource,
      estimatedDurationMinutes: m.estimatedDurationMinutes,
    })),
    state.rounds,
    {
      stageMinutes: Object.fromEntries(
        state.stages.map((s) => [s.id, stageDurationOf(s.settings)]),
      ),
      gameMinutes: state.tournament.gameMinutes,
      fallbackMinutes: SCHEDULE_LIMITS.defaultDurationMinutes,
    },
  );
  return new Map(list.map((e) => [e.matchId, e]));
}

/** Côté de chaque match (élimination double) ; null pour les autres formats. */
export function bracketSides(state: ScheduleState): Map<string, string | null> {
  const sides = new Map<string, string | null>();
  for (const stage of state.stages) {
    const matches = state.matches.filter((m) => m.stageId === stage.id);
    if (stage.format !== "double_elimination" || matches.length === 0) continue;
    try {
      const stored: StoredMatch[] = matches.map((m) => ({ ...m, games: [] }));
      const tree = rebuild(stage.format, stored, stage.settings);
      if (tree.format !== "double_elimination") continue;
      const byKey = new Map(tree.bracket.matches.map((t) => [`${t.round}:${t.number}`, t.bracket]));
      for (const m of matches) sides.set(m.id, byKey.get(`${m.round}:${m.number}`) ?? null);
    } catch {
      // Arbre incohérent : une seule branche, l'avertissement d'ordre reste prudent
    }
  }
  return sides;
}

/** Liens d'alimentation (emplacement `from`) dans chaque phase à élimination. */
export function feedLinks(state: ScheduleState): FeedLink[] {
  const links: FeedLink[] = [];
  for (const stage of state.stages) {
    if (!isEliminationFormat(stage.format)) continue;
    const matches = state.matches.filter((m) => m.stageId === stage.id);
    const byKey = new Map(matches.map((m) => [`${m.round}:${m.number}`, m.id]));
    for (const m of matches) {
      for (const slot of m.slots) {
        const from = slot.from ? byKey.get(`${slot.from.round}:${slot.from.number}`) : undefined;
        if (from) links.push({ fromMatchId: from, toMatchId: m.id });
      }
    }
  }
  return links;
}

const CONFLICT_TEXT: Record<ScheduleConflict["code"], string> = {
  STATION_OVERLAP: "Le poste est déjà occupé par un autre match sur ce créneau.",
  TEAM_OVERLAP: "Une équipe joue déjà un autre match sur ce créneau.",
  BEFORE_FEEDER_END:
    "Ce match commence avant la fin estimée d'un match qui désigne un de ses participants.",
  OUTSIDE_TOURNAMENT: "L'horaire sort des dates du tournoi.",
  ROUND_ORDER: "Ce match commence avant le premier match d'un tour précédent de la même branche.",
};

export const toConflictView = (c: ScheduleConflict): ScheduleConflictView => ({
  ...c,
  message: CONFLICT_TEXT[c.code],
});

/**
 * Conflits de l'état, limités à ceux qui touchent au moins un match de `concerned` (null : tous).
 * Les matchs exempts, terminés ou gagnés d'office ne comptent pas.
 */
export function conflictsOf(
  state: ScheduleState,
  concerned: ReadonlySet<string> | null,
): ScheduleConflict[] {
  const effective = effectiveOf(state);
  const sides = bracketSides(state);
  const slots: ConflictSlot[] = state.matches
    .filter((m) => !isBye(m) && !isFinished(m))
    .map((m) => {
      const e = effective.get(m.id)!;
      return {
        matchId: m.id,
        stageId: m.stageId,
        round: m.round,
        branch: sides.get(m.id) ?? "main",
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        stationId: m.stationId,
        teamIds: teamIdsOf(m),
      };
    });
  const all = detectScheduleConflicts({
    slots,
    feeds: feedLinks(state),
    window: { startsAt: state.tournament.startsAt, endsAt: state.tournament.endsAt },
  });
  return concerned ? all.filter((c) => c.matchIds.some((id) => concerned.has(id))) : all;
}

/** 409 schedule_conflicts si des conflits bloquants ne sont pas confirmés. */
export function assertConfirmed(conflicts: ScheduleConflict[], confirm: boolean): void {
  const blocking = conflicts.filter((c) => c.severity === "error");
  if (blocking.length === 0 || confirm) return;
  throw conflict(
    "schedule_conflicts",
    `${blocking.length} conflit(s) bloquant(s) (poste déjà occupé, équipe déjà en match) : ` +
      "renvoie la requête avec confirmConflicts: true pour l'accepter.",
    { conflicts: conflicts.map(toConflictView) },
  );
}

// --- Vues ------------------------------------------------------------------------------------

export interface StationRef {
  id: string;
  name: string;
  kind: StationKind;
}

export interface MatchScheduleView {
  matchId: string;
  stageId: string;
  stageOrder: number;
  round: number;
  number: number;
  /** Élimination double : winners, losers ou grand_final ; null sinon. */
  bracket: string | null;
  status: MatchStatusName;
  scheduledAt: string | null;
  /** Horaire formaté dans le fuseau du tournoi. */
  scheduledLabel: string | null;
  durationMinutes: number;
  endsAt: string | null;
  scheduleSource: "ROUND" | "MANUAL" | null;
  station: StationRef | null;
  called: boolean;
  calledAt: string | null;
  callCount: number;
  participants: ({ teamId: string; name: string } | null)[];
}

export interface ViewContext {
  state: ScheduleState;
  effective: Map<string, EffectiveSchedule>;
  sides: Map<string, string | null>;
  names: Map<string, string>;
}

export function viewContext(state: ScheduleState, names: Map<string, string>): ViewContext {
  return { state, effective: effectiveOf(state), sides: bracketSides(state), names };
}

export function matchView(ctx: ViewContext, m: ScheduleMatchRow): MatchScheduleView {
  const e = ctx.effective.get(m.id)!;
  const stage = ctx.state.stages.find((s) => s.id === m.stageId);
  const station = m.stationId ? ctx.state.stations.find((s) => s.id === m.stationId) : undefined;
  return {
    matchId: m.id,
    stageId: m.stageId,
    stageOrder: stage?.order ?? 0,
    round: m.round,
    number: m.number,
    bracket: ctx.sides.get(m.id) ?? null,
    status: m.status,
    scheduledAt: e.startsAt?.toISOString() ?? null,
    scheduledLabel: formatScheduleLabel(e.startsAt, ctx.state.tournament.timezone),
    durationMinutes: e.durationMinutes,
    endsAt: e.endsAt?.toISOString() ?? null,
    scheduleSource: m.scheduleSource,
    station: station ? { id: station.id, name: station.name, kind: station.kind } : null,
    called: m.status === "called",
    calledAt: m.calledAt?.toISOString() ?? null,
    callCount: m.callCount,
    participants: m.slots.map((s) =>
      s.participantId && !s.isBye
        ? { teamId: s.participantId, name: ctx.names.get(s.participantId) ?? "Équipe" }
        : null,
    ),
  };
}

// --- Notifications ---------------------------------------------------------------------------

/** Destinataires d'un match : tous les membres (titulaires et remplaçants) de ses équipes. */
export function recipientsOf(
  m: ScheduleMatchRow,
  members: readonly MemberRow[],
): { userId: string; teamId: string }[] {
  const teams = new Set(teamIdsOf(m));
  return members
    .filter((r) => teams.has(r.teamId))
    .map((r) => ({ userId: r.userId, teamId: r.teamId }));
}

/** Référence du match vue par un membre d'une équipe : l'adversaire est l'autre camp. */
export function matchRef(
  ctx: ViewContext,
  m: ScheduleMatchRow,
  teamId: string,
): NotificationMatchRef {
  const e = ctx.effective.get(m.id);
  const opponentId = teamIdsOf(m).find((id) => id !== teamId) ?? null;
  const station = m.stationId ? ctx.state.stations.find((s) => s.id === m.stationId) : undefined;
  const startsAt = e?.startsAt ?? m.scheduledAt;
  return {
    matchId: m.id,
    tournamentId: ctx.state.tournament.id,
    opponent: opponentId ? (ctx.names.get(opponentId) ?? null) : null,
    scheduledAt: startsAt?.toISOString() ?? null,
    scheduledLabel: formatScheduleLabel(startsAt, ctx.state.tournament.timezone),
    stationName: station?.name ?? null,
  };
}

export function rescheduledPayload(
  after: ViewContext,
  before: ViewContext,
  m: ScheduleMatchRow,
  teamId: string,
): MatchRescheduledPayload {
  const now = matchRef(after, m, teamId);
  const previous = before.state.matches.find((x) => x.id === m.id);
  const was = previous ? matchRef(before, previous, teamId) : null;
  return {
    ...now,
    previousScheduledAt: was?.scheduledAt ?? null,
    previousScheduledLabel: was?.scheduledLabel ?? null,
    previousStationName: was?.stationName ?? null,
  };
}
