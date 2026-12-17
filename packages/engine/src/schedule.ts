/**
 * Planification des matchs (#46) : horaire et durée effectifs, détection des conflits,
 * suggestion d'affectation des postes et décalage groupé.
 *
 * Fonctions pures : aucune horloge, aucun fuseau horaire (uniquement des instants), aucune E/S.
 * Les entrées ne sont jamais modifiées ; les sorties sont triées de façon déterministe.
 */

/** Origine de l'horaire d'un match : celui de son tour, ou fixé à la main sur le match. */
export type ScheduleSourceKind = "ROUND" | "MANUAL";

const MINUTE = 60_000;

export type ScheduleErrorCode = "invalid_date" | "invalid_duration" | "invalid_minutes";

/** Entrée invalide : un bogue de l'appelant (l'API valide avant d'appeler le moteur). */
export class ScheduleError extends Error {
  constructor(
    readonly code: ScheduleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScheduleError";
  }
}

const isValidDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

function checkDate(value: Date | null, field: string): void {
  if (value !== null && !isValidDate(value)) {
    throw new ScheduleError("invalid_date", `Date invalide pour ${field}.`);
  }
}

function checkDuration(value: number | null | undefined, field: string): void {
  if (value === null || value === undefined) return;
  if (!Number.isInteger(value) || value <= 0) {
    throw new ScheduleError(
      "invalid_duration",
      `Durée invalide pour ${field} : nombre entier de minutes positif attendu.`,
    );
  }
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------
// Horaire et durée effectifs
// ---------------------------------------------------------------------------------------------

/** Ce que la planification lit d'un match. */
export interface SchedulableMatch {
  id: string;
  stageId: string;
  round: number;
  number: number;
  /** Horaire enregistré sur le match ; null s'il n'est pas planifié. */
  scheduledAt: Date | null;
  /** null : jamais planifié par #46 (match importé ou ancien : `scheduledAt` fait foi). */
  scheduleSource: ScheduleSourceKind | null;
  /** Durée fixée sur le match ; null : celle du niveau supérieur. */
  estimatedDurationMinutes: number | null;
}

/** Horaire d'un tour d'une phase. */
export interface RoundSlot {
  stageId: string;
  round: number;
  startsAt: Date;
  /** null : durée de la phase, du jeu ou par défaut. */
  durationMinutes: number | null;
}

export interface ScheduleDefaults {
  /** Durée par défaut de chaque phase (identifiant → minutes) ; absente ou null : celle du jeu. */
  stageMinutes?: Readonly<Record<string, number | null>>;
  /** Durée par défaut du jeu ; null : la constante. */
  gameMinutes: number | null;
  /** Constante de dernier recours. */
  fallbackMinutes: number;
}

export type StartSource = "match" | "round";
export type DurationSource = "match" | "round" | "stage" | "game" | "default";

export interface EffectiveSchedule {
  matchId: string;
  startsAt: Date | null;
  durationMinutes: number;
  /** Fin estimée : début + durée ; null sans début. */
  endsAt: Date | null;
  /** D'où vient le début ; null s'il n'y en a pas. */
  startSource: StartSource | null;
  durationSource: DurationSource;
}

const roundKey = (stageId: string, round: number) => `${stageId}\u0000${round}`;

/**
 * Horaire et durée effectifs de chaque match, par la hiérarchie
 * « match > tour > phase > défaut du jeu > constante » :
 * - début : l'horaire du match s'il est MANUAL ; sinon celui de son tour s'il existe ; sinon
 *   l'horaire enregistré (match importé ou planifié avant #46) ; sinon aucun ;
 * - durée : celle du match, sinon celle du tour, de la phase, du jeu, puis la constante.
 * Ordre de sortie : celui de l'entrée.
 */
export function effectiveSchedule(
  matches: readonly SchedulableMatch[],
  rounds: readonly RoundSlot[],
  defaults: ScheduleDefaults,
): EffectiveSchedule[] {
  checkDuration(defaults.fallbackMinutes, "la constante");
  if (defaults.fallbackMinutes === null || defaults.fallbackMinutes === undefined) {
    throw new ScheduleError("invalid_duration", "Durée constante manquante.");
  }
  checkDuration(defaults.gameMinutes, "le jeu");
  const byRound = new Map<string, RoundSlot>();
  for (const r of rounds) {
    checkDate(r.startsAt, `le tour ${r.round}`);
    checkDuration(r.durationMinutes, `le tour ${r.round}`);
    byRound.set(roundKey(r.stageId, r.round), r);
  }
  return matches.map((m) => {
    checkDate(m.scheduledAt, `le match ${m.id}`);
    checkDuration(m.estimatedDurationMinutes, `le match ${m.id}`);
    const round = byRound.get(roundKey(m.stageId, m.round)) ?? null;
    const stageMinutes = defaults.stageMinutes?.[m.stageId] ?? null;
    checkDuration(stageMinutes, `la phase ${m.stageId}`);

    let startsAt: Date | null = null;
    let startSource: StartSource | null = null;
    if (m.scheduleSource === "MANUAL") {
      startsAt = m.scheduledAt;
      startSource = m.scheduledAt ? "match" : null;
    } else if (round) {
      startsAt = round.startsAt;
      startSource = "round";
    } else if (m.scheduledAt) {
      startsAt = m.scheduledAt;
      startSource = "match";
    }

    const [durationMinutes, durationSource]: [number, DurationSource] =
      m.estimatedDurationMinutes !== null
        ? [m.estimatedDurationMinutes, "match"]
        : round?.durationMinutes != null
          ? [round.durationMinutes, "round"]
          : stageMinutes !== null
            ? [stageMinutes, "stage"]
            : defaults.gameMinutes !== null
              ? [defaults.gameMinutes, "game"]
              : [defaults.fallbackMinutes, "default"];

    return {
      matchId: m.id,
      startsAt: startsAt ? new Date(startsAt) : null,
      durationMinutes,
      endsAt: startsAt ? new Date(startsAt.getTime() + durationMinutes * MINUTE) : null,
      startSource,
      durationSource,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Conflits
// ---------------------------------------------------------------------------------------------

/** Un match tel que la détection des conflits le voit (horaire effectif). */
export interface ConflictSlot {
  matchId: string;
  stageId: string;
  round: number;
  /**
   * Branche dans la phase : les tours ne se comparent qu'à l'intérieur d'une même branche
   * (élimination double : gagnants, perdants, finale ; autres formats : une seule).
   */
  branch: string;
  startsAt: Date | null;
  endsAt: Date | null;
  stationId: string | null;
  /** Équipes CONNUES du match (emplacements à déterminer exclus). */
  teamIds: readonly string[];
}

/** Le vainqueur (ou le perdant) de `fromMatchId` joue `toMatchId`. */
export interface FeedLink {
  fromMatchId: string;
  toMatchId: string;
}

export type ScheduleConflictCode =
  "STATION_OVERLAP" | "TEAM_OVERLAP" | "BEFORE_FEEDER_END" | "OUTSIDE_TOURNAMENT" | "ROUND_ORDER";

export type ScheduleConflictSeverity = "error" | "warning";

export interface ScheduleConflict {
  code: ScheduleConflictCode;
  /** error : bloquant sans confirmation ; warning : signalé, jamais bloquant. */
  severity: ScheduleConflictSeverity;
  /** Matchs concernés, triés. */
  matchIds: string[];
  /** Poste en conflit (STATION_OVERLAP). */
  stationId?: string;
  /** Équipe en conflit (TEAM_OVERLAP). */
  teamId?: string;
}

export interface ConflictInput {
  slots: readonly ConflictSlot[];
  feeds?: readonly FeedLink[];
  /** Dates du tournoi ; null : pas de contrôle. */
  window: { startsAt: Date; endsAt: Date } | null;
}

const SEVERITY: Record<ScheduleConflictCode, ScheduleConflictSeverity> = {
  STATION_OVERLAP: "error",
  TEAM_OVERLAP: "error",
  BEFORE_FEEDER_END: "warning",
  OUTSIDE_TOURNAMENT: "warning",
  ROUND_ORDER: "warning",
};

const CODE_ORDER: ScheduleConflictCode[] = [
  "STATION_OVERLAP",
  "TEAM_OVERLAP",
  "BEFORE_FEEDER_END",
  "OUTSIDE_TOURNAMENT",
  "ROUND_ORDER",
];

interface Timed extends ConflictSlot {
  start: number;
  end: number;
}

/** Créneaux semi-ouverts [début, fin) : deux créneaux adjacents ne se chevauchent pas. */
const overlaps = (a: Timed, b: Timed) => a.start < b.end && b.start < a.end;

/** Paires de créneaux qui se chevauchent dans une liste (balayage par début). */
function overlappingPairs(list: readonly Timed[]): [Timed, Timed][] {
  const sorted = [...list].sort((a, b) => a.start - b.start || byText(a.matchId, b.matchId));
  const pairs: [Timed, Timed][] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j]!;
      if (b.start >= a.end) break;
      if (overlaps(a, b)) pairs.push([a, b]);
    }
  }
  return pairs;
}

/**
 * Conflits de planification, typés :
 * - STATION_OVERLAP (erreur) : un même poste pour deux matchs dont les créneaux se chevauchent ;
 * - TEAM_OVERLAP (erreur) : une équipe connue dans deux matchs qui se chevauchent ;
 * - BEFORE_FEEDER_END (avertissement) : un match commence avant la fin estimée d'un match qui
 *   l'alimente ;
 * - OUTSIDE_TOURNAMENT (avertissement) : début avant le tournoi, ou fin estimée après ;
 * - ROUND_ORDER (avertissement) : un match commence avant le premier match d'un tour antérieur
 *   de la même branche.
 * Un match sans horaire n'est jamais en conflit.
 */
export function detectScheduleConflicts(input: ConflictInput): ScheduleConflict[] {
  const timed: Timed[] = [];
  for (const s of input.slots) {
    checkDate(s.startsAt, `le match ${s.matchId}`);
    checkDate(s.endsAt, `le match ${s.matchId}`);
    if (!s.startsAt || !s.endsAt) continue;
    timed.push({ ...s, start: s.startsAt.getTime(), end: s.endsAt.getTime() });
  }
  const conflicts: ScheduleConflict[] = [];
  const push = (code: ScheduleConflictCode, ids: string[], extra: object = {}) =>
    conflicts.push({ code, severity: SEVERITY[code], matchIds: [...ids].sort(byText), ...extra });

  // (a) Postes
  const byStation = new Map<string, Timed[]>();
  for (const s of timed) {
    if (s.stationId === null) continue;
    byStation.set(s.stationId, [...(byStation.get(s.stationId) ?? []), s]);
  }
  for (const [stationId, list] of byStation) {
    for (const [a, b] of overlappingPairs(list)) {
      push("STATION_OVERLAP", [a.matchId, b.matchId], { stationId });
    }
  }

  // (b) Équipes
  const byTeam = new Map<string, Timed[]>();
  for (const s of timed) {
    for (const teamId of new Set(s.teamIds)) {
      byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), s]);
    }
  }
  for (const [teamId, list] of byTeam) {
    for (const [a, b] of overlappingPairs(list)) {
      push("TEAM_OVERLAP", [a.matchId, b.matchId], { teamId });
    }
  }

  // (c) Match d'alimentation
  const byId = new Map(timed.map((s) => [s.matchId, s]));
  const seenFeeds = new Set<string>();
  for (const link of input.feeds ?? []) {
    const from = byId.get(link.fromMatchId);
    const to = byId.get(link.toMatchId);
    const key = `${link.fromMatchId}\u0000${link.toMatchId}`;
    if (!from || !to || seenFeeds.has(key)) continue;
    seenFeeds.add(key);
    if (to.start < from.end) push("BEFORE_FEEDER_END", [from.matchId, to.matchId]);
  }

  // (d) Dates du tournoi
  if (input.window) {
    checkDate(input.window.startsAt, "le début du tournoi");
    checkDate(input.window.endsAt, "la fin du tournoi");
    const start = input.window.startsAt.getTime();
    const end = input.window.endsAt.getTime();
    for (const s of timed) {
      if (s.start < start || s.end > end) push("OUTSIDE_TOURNAMENT", [s.matchId]);
    }
  }

  // (e) Ordre des tours d'une même branche
  const branches = new Map<string, Timed[]>();
  for (const s of timed) {
    const key = `${s.stageId}\u0000${s.branch}`;
    branches.set(key, [...(branches.get(key) ?? []), s]);
  }
  for (const list of branches.values()) {
    // Premier match de chaque tour
    const firstOfRound = new Map<number, Timed>();
    for (const s of list) {
      const current = firstOfRound.get(s.round);
      if (
        !current ||
        s.start < current.start ||
        (s.start === current.start && s.matchId < current.matchId)
      ) {
        firstOfRound.set(s.round, s);
      }
    }
    for (const s of list) {
      // Le plus tôt des premiers matchs des tours antérieurs
      let earliest: Timed | null = null;
      for (const [round, first] of firstOfRound) {
        if (round >= s.round) continue;
        if (!earliest || first.start < earliest.start) earliest = first;
      }
      if (earliest && s.start < earliest.start) push("ROUND_ORDER", [s.matchId, earliest.matchId]);
    }
  }

  return conflicts.sort(
    (a, b) =>
      CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code) ||
      byText(a.matchIds.join(","), b.matchIds.join(",")) ||
      byText(a.stationId ?? a.teamId ?? "", b.stationId ?? b.teamId ?? ""),
  );
}

/** Conflits bloquants (erreurs) d'une liste. */
export const blockingConflicts = (list: readonly ScheduleConflict[]): ScheduleConflict[] =>
  list.filter((c) => c.severity === "error");

// ---------------------------------------------------------------------------------------------
// Suggestion d'affectation des postes
// ---------------------------------------------------------------------------------------------

export interface StationCandidate {
  matchId: string;
  round: number;
  number: number;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface StationOption {
  id: string;
  order: number;
}

/** Créneau déjà occupé sur un poste (matchs hors de la suggestion). */
export interface StationBusy {
  stationId: string;
  startsAt: Date;
  endsAt: Date;
}

export type UnplacedReason = "NO_SCHEDULE" | "NO_FREE_STATION";

export interface StationSuggestion {
  assignments: { matchId: string; stationId: string }[];
  unplaced: { matchId: string; reason: UnplacedReason }[];
}

/**
 * Répartit les matchs sur les postes actifs, par ordre d'horaire (début, tour, numéro,
 * identifiant) : chaque match prend le premier poste (ordre, identifiant) libre sur tout son
 * créneau. Jamais deux matchs qui se chevauchent sur un même poste, en tenant compte des
 * créneaux déjà occupés (`busy`). Les matchs sans horaire ou sans poste libre sont listés.
 * Déterministe : même entrée, même sortie.
 */
export function suggestStations(
  matches: readonly StationCandidate[],
  stations: readonly StationOption[],
  busy: readonly StationBusy[] = [],
): StationSuggestion {
  const ordered = [...stations].sort((a, b) => a.order - b.order || byText(a.id, b.id));
  const occupied = new Map<string, { start: number; end: number }[]>(
    ordered.map((s) => [s.id, []]),
  );
  for (const b of busy) {
    checkDate(b.startsAt, `le poste ${b.stationId}`);
    checkDate(b.endsAt, `le poste ${b.stationId}`);
    occupied.get(b.stationId)?.push({ start: b.startsAt.getTime(), end: b.endsAt.getTime() });
  }
  const assignments: StationSuggestion["assignments"] = [];
  const unplaced: StationSuggestion["unplaced"] = [];
  const sorted = [...matches].sort(
    (a, b) =>
      (a.startsAt?.getTime() ?? Infinity) - (b.startsAt?.getTime() ?? Infinity) ||
      a.round - b.round ||
      a.number - b.number ||
      byText(a.matchId, b.matchId),
  );
  for (const m of sorted) {
    checkDate(m.startsAt, `le match ${m.matchId}`);
    checkDate(m.endsAt, `le match ${m.matchId}`);
    if (!m.startsAt || !m.endsAt) {
      unplaced.push({ matchId: m.matchId, reason: "NO_SCHEDULE" });
      continue;
    }
    const start = m.startsAt.getTime();
    const end = m.endsAt.getTime();
    const free = ordered.find((s) =>
      occupied.get(s.id)!.every((slot) => !(start < slot.end && slot.start < end)),
    );
    if (!free) {
      unplaced.push({ matchId: m.matchId, reason: "NO_FREE_STATION" });
      continue;
    }
    occupied.get(free.id)!.push({ start, end });
    assignments.push({ matchId: m.matchId, stationId: free.id });
  }
  return { assignments, unplaced };
}

// ---------------------------------------------------------------------------------------------
// Décalage groupé
// ---------------------------------------------------------------------------------------------

export interface ShiftedSchedule {
  matchId: string;
  before: Date;
  after: Date;
}

/**
 * Décale de `minutes` (positif : plus tard ; négatif : plus tôt) l'horaire des matchs donnés.
 * Les matchs sans horaire ne sont pas décalés (absents de la sortie). Ordre : celui de l'entrée.
 */
export function shiftSchedule(
  matches: readonly { matchId: string; startsAt: Date | null }[],
  minutes: number,
): ShiftedSchedule[] {
  if (!Number.isInteger(minutes)) {
    throw new ScheduleError("invalid_minutes", "Décalage invalide : nombre entier de minutes.");
  }
  return matches.flatMap((m) => {
    checkDate(m.startsAt, `le match ${m.matchId}`);
    if (!m.startsAt) return [];
    return [
      {
        matchId: m.matchId,
        before: new Date(m.startsAt),
        after: new Date(m.startsAt.getTime() + minutes * MINUTE),
      },
    ];
  });
}

/** Deux horaires diffèrent d'au moins une minute (seuil des notifications de changement). */
export function differsByAMinute(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a !== b;
  return Math.abs(a.getTime() - b.getTime()) >= MINUTE;
}
