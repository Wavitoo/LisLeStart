/**
 * Rejeu de l'historique des résultats (ADR 0005) : à partir de tous les événements d'une étape,
 * le résultat en vigueur de chaque match. Fonction pure : pas de base, pas d'horloge, entrées
 * jamais modifiées ; le résultat ne dépend pas de l'ordre de la liste fournie.
 */

export const RESULT_EVENT_TYPES = [
  "ENTERED",
  "DECLARED",
  "CONFIRMED",
  "CORRECTED",
  "IMPORTED",
  "SYNCED",
  "VOIDED",
] as const;
export type ResultEventType = (typeof RESULT_EVENT_TYPES)[number];

/**
 * Types qui fixent le résultat d'un match. DECLARED (déclaration d'un joueur) n'en fait pas
 * partie : il attend la double confirmation (issue #44), qui produit un CONFIRMED.
 */
export const EFFECTIVE_RESULT_EVENT_TYPES: readonly ResultEventType[] = [
  "ENTERED",
  "CONFIRMED",
  "CORRECTED",
  "IMPORTED",
  "SYNCED",
];

/** Une manche telle qu'enregistrée dans le payload d'un événement. */
export interface ResultEventGame {
  number: number;
  scores: [number, number];
  winnerSlot: 0 | 1;
  stats: Record<string, string | number>;
}

/**
 * Nature d'un résultat décidé sans jeu (#45) : forfait d'une équipe (l'autre gagne) ou double
 * forfait (aucune des deux ne gagne). Absent pour un match joué : comportement d'avant #45.
 */
export const RESULT_OUTCOMES = ["forfeit", "double_forfeit"] as const;
export type ResultOutcome = (typeof RESULT_OUTCOMES)[number];

/** Types qui peuvent porter un forfait : la saisie d'un administrateur et sa correction. */
export const FORFEIT_RESULT_EVENT_TYPES: readonly ResultEventType[] = ["ENTERED", "CORRECTED"];

/** Résultat complet d'un match : de quoi reconstruire le match et ses manches. */
export interface ResultPayload {
  /** Vainqueur ; null seulement pour un double forfait (`outcome: "double_forfeit"`). */
  winnerId: string | null;
  /** Manches gagnées par emplacement (0, 1). */
  gamesWon: [number, number];
  games: ResultEventGame[];
  /** Occupants des emplacements quand le résultat a été saisi ; absent avant l'issue #49. */
  participants?: [string, string];
  /** Motif d'une correction. */
  reason?: string;
  /** Forfait ou double forfait (#45) : `games` est alors vide, `participants` obligatoire. */
  outcome?: ResultOutcome;
  /** Équipe qui déclare forfait (`outcome: "forfeit"`). */
  forfeitingId?: string;
}

export interface ResultEventInput {
  id: string;
  matchId: string;
  type: ResultEventType;
  source: string;
  occurredAt: Date;
  /** Lu depuis du JSON : sa forme est vérifiée. */
  payload: unknown;
}

export interface ValidResultEvent extends Omit<ResultEventInput, "payload"> {
  payload: ResultPayload;
}

export interface EffectiveResult {
  matchId: string;
  event: ValidResultEvent;
}

export interface IgnoredResultEvent {
  eventId: string;
  matchId: string;
  /** `declared` : en attente de confirmation ; `superseded` : remplacé par un plus récent. */
  reason: "declared" | "superseded";
  /** Événement en vigueur qui le remplace (pour `superseded`). */
  supersededBy: string | null;
}

export interface ReplayOutcome {
  /** Un résultat par match ayant au moins un événement effectif, trié par matchId. */
  effective: EffectiveResult[];
  /** Dans l'ordre chronologique. */
  ignored: IgnoredResultEvent[];
}

export type ResultEventErrorCode =
  "missing_id" | "unknown_match" | "invalid_type" | "invalid_date" | "invalid_payload";

export class ResultEventError extends Error {
  constructor(
    readonly code: ResultEventErrorCode,
    message: string,
    readonly eventId: string | null = null,
  ) {
    super(message);
    this.name = "ResultEventError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const isPair = (value: unknown, item: (v: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length === 2 && value.every(item);

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function isGame(value: unknown): value is ResultEventGame {
  return (
    isRecord(value) &&
    isCount(value.number) &&
    isPair(value.scores, (v) => typeof v === "number" && Number.isFinite(v)) &&
    (value.winnerSlot === 0 || value.winnerSlot === 1) &&
    isRecord(value.stats) &&
    Object.values(value.stats).every((v) => typeof v === "string" || typeof v === "number")
  );
}

/** Raison pour laquelle le payload est incomplet, ou null s'il est valide. */
/**
 * Types dont le résultat vient d'une source externe (import, synchronisation) : la source peut
 * donner le vainqueur et le score sans détailler les manches (forfait, disqualification, set
 * saisi sans manches). Pour eux seuls, `games` peut être vide.
 */
export const SOURCE_RESULT_EVENT_TYPES: readonly ResultEventType[] = ["IMPORTED", "SYNCED"];

/**
 * Résultat retiré par la source (synchronisation start.gg, #57) : le set n'est plus terminé à la
 * source. Ajouté à l'historique comme les autres (rien n'est effacé) ; s'il est le plus récent,
 * le match n'a plus de résultat en vigueur. Seule la synchronisation l'écrit.
 */
export const VOIDING_RESULT_EVENT_TYPES: readonly ResultEventType[] = ["VOIDED"];

/** Problème d'un forfait (#45), ou null s'il est bien formé. */
function forfeitProblem(payload: Record<string, unknown>, type: ResultEventType): string | null {
  if (!(RESULT_OUTCOMES as readonly unknown[]).includes(payload.outcome)) {
    return "« outcome » doit valoir « forfeit » ou « double_forfeit »";
  }
  if (!FORFEIT_RESULT_EVENT_TYPES.includes(type)) {
    return "un forfait ne s'enregistre que par une saisie ou une correction";
  }
  const participants = payload.participants as [string, string];
  if (!isPair(participants, isId) || participants[0] === participants[1]) {
    return "« participants » doit contenir les deux équipes du match";
  }
  if (!isPair(payload.gamesWon, isCount)) return "« gamesWon » doit être deux entiers positifs";
  if (!Array.isArray(payload.games) || payload.games.length > 0) {
    return "un forfait n'a aucune manche (« games » vide)";
  }
  if (payload.outcome === "double_forfeit") {
    if (payload.winnerId !== null && payload.winnerId !== undefined) {
      return "un double forfait n'a pas de vainqueur (« winnerId » à null)";
    }
    if (payload.forfeitingId !== undefined) return "un double forfait n'a pas de « forfeitingId »";
  } else {
    if (!isId(payload.forfeitingId) || !participants.includes(payload.forfeitingId)) {
      return "« forfeitingId » doit être l'une des deux équipes du match";
    }
    const other = participants.find((p) => p !== payload.forfeitingId);
    if (payload.winnerId !== other)
      return "le vainqueur d'un forfait est l'adversaire de l'équipe forfait";
  }
  if (payload.reason !== undefined && typeof payload.reason !== "string") {
    return "« reason » doit être un texte";
  }
  return null;
}

/** Raison pour laquelle le payload est incomplet, ou null s'il est valide. */
function payloadProblem(payload: unknown, type: ResultEventType): string | null {
  if (!isRecord(payload)) return "le payload n'est pas un objet";
  if (payload.outcome !== undefined) return forfeitProblem(payload, type);
  if (!isId(payload.winnerId)) return "« winnerId » manque";
  if (!isPair(payload.gamesWon, isCount)) return "« gamesWon » doit être deux entiers positifs";
  if (!Array.isArray(payload.games)) return "« games » doit être une liste de manches";
  if (payload.games.length === 0 && !SOURCE_RESULT_EVENT_TYPES.includes(type)) {
    return "« games » doit contenir au moins une manche";
  }
  if (!payload.games.every(isGame)) return "une manche est mal formée (scores, winnerSlot, stats)";
  if (payload.participants !== undefined) {
    if (!isPair(payload.participants, isId))
      return "« participants » doit contenir deux identifiants";
    if (!(payload.participants as string[]).includes(payload.winnerId)) {
      return "le vainqueur ne fait pas partie des participants";
    }
  }
  if (payload.reason !== undefined && typeof payload.reason !== "string") {
    return "« reason » doit être un texte";
  }
  return null;
}

function validate(event: ResultEventInput, matchIds: ReadonlySet<string> | null): void {
  if (!isId(event.id)) {
    throw new ResultEventError(
      "missing_id",
      "Événement de résultat refusé : identifiant manquant.",
    );
  }
  const at = `Événement ${event.id} refusé`;
  if (!isId(event.matchId)) {
    throw new ResultEventError("unknown_match", `${at} : aucun match indiqué.`, event.id);
  }
  if (matchIds && !matchIds.has(event.matchId)) {
    throw new ResultEventError(
      "unknown_match",
      `${at} : le match ${event.matchId} n'existe pas dans cette étape.`,
      event.id,
    );
  }
  if (!(RESULT_EVENT_TYPES as readonly string[]).includes(event.type)) {
    throw new ResultEventError("invalid_type", `${at} : type « ${event.type} » inconnu.`, event.id);
  }
  if (!(event.occurredAt instanceof Date) || Number.isNaN(event.occurredAt.getTime())) {
    throw new ResultEventError("invalid_date", `${at} : date invalide.`, event.id);
  }
  if (event.type === "DECLARED") return; // forme vérifiée par la double confirmation (#44)
  if (event.type === "VOIDED") {
    // Aucun résultat : un objet, avec au plus un motif
    if (
      !isRecord(event.payload) ||
      (event.payload.reason !== undefined && typeof event.payload.reason !== "string")
    ) {
      throw new ResultEventError(
        "invalid_payload",
        `${at} : retrait de résultat mal formé (objet attendu, « reason » facultatif).`,
        event.id,
      );
    }
    return;
  }
  const problem = payloadProblem(event.payload, event.type);
  if (problem) {
    throw new ResultEventError(
      "invalid_payload",
      `${at} : résultat incomplet, ${problem}.`,
      event.id,
    );
  }
}

/** Ordre chronologique déterministe : date, puis identifiant pour départager une égalité. */
export function compareResultEvents(
  a: Pick<ResultEventInput, "id" | "occurredAt">,
  b: Pick<ResultEventInput, "id" | "occurredAt">,
): number {
  const byDate = a.occurredAt.getTime() - b.occurredAt.getTime();
  if (byDate !== 0) return byDate;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Résultat en vigueur de chaque match : le plus récent de ses événements effectifs
 * (ENTERED, CONFIRMED, CORRECTED, IMPORTED, SYNCED), sauf si un VOIDED plus récent l'a retiré.
 * Les DECLARED sont ignorés, les effectifs plus anciens sont « remplacés ».
 * @throws ResultEventError si un événement est invalide.
 */
export function replayResultEvents(
  events: readonly ResultEventInput[],
  options: { matchIds?: readonly string[] } = {},
): ReplayOutcome {
  const matchIds = options.matchIds ? new Set(options.matchIds) : null;
  for (const event of events) validate(event, matchIds);

  const sorted = structuredClone([...events]).sort(compareResultEvents);
  // Dernier événement qui décide du match : un effectif, ou un retrait (VOIDED)
  const deciding = new Map<string, ResultEventInput>();
  for (const event of sorted) {
    if (
      EFFECTIVE_RESULT_EVENT_TYPES.includes(event.type) ||
      VOIDING_RESULT_EVENT_TYPES.includes(event.type)
    ) {
      deciding.set(event.matchId, event);
    }
  }
  const latest = new Map<string, ValidResultEvent>();
  for (const [matchId, event] of deciding) {
    if (EFFECTIVE_RESULT_EVENT_TYPES.includes(event.type)) {
      latest.set(matchId, event as ValidResultEvent);
    }
  }

  const ignored: IgnoredResultEvent[] = [];
  for (const event of sorted) {
    const current = deciding.get(event.matchId);
    if (event.type === "DECLARED") {
      ignored.push({
        eventId: event.id,
        matchId: event.matchId,
        reason: "declared",
        supersededBy: null,
      });
    } else if (current && current.id !== event.id) {
      ignored.push({
        eventId: event.id,
        matchId: event.matchId,
        reason: "superseded",
        supersededBy: current.id,
      });
    }
  }

  const effective = [...latest.values()]
    .sort((a, b) => (a.matchId < b.matchId ? -1 : a.matchId > b.matchId ? 1 : 0))
    .map((event) => ({ matchId: event.matchId, event }));
  return { effective, ignored };
}
