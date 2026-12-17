/**
 * Disqualifications (#45) : l'état « qui est disqualifié, avec quelle portée et quelle politique »
 * est DÉRIVÉ de la liste complète des événements d'équipe (ADR 0005), jamais stocké. Les
 * événements sont en ajout seul : une réintégration est un nouvel événement, pas un effacement.
 *
 * Fonctions pures : pas de base, pas d'horloge, entrées jamais modifiées ; le résultat ne dépend
 * pas de l'ordre de la liste fournie (tri par date puis identifiant, comme `compareResultEvents`).
 */
import { compareResultEvents } from "./result-events.js";

/**
 * Politique d'une disqualification :
 * - `keep` (CONSERVER, par défaut) : les matchs déjà joués restent, les matchs non joués sont
 *   gagnés d'office par l'adversaire ;
 * - `void` (ANNULER) : tous les matchs de l'équipe sont ignorés, comme si elle n'avait pas
 *   participé (poules, suisse, FFA ; refusée en élimination).
 */
export const DISQUALIFICATION_POLICIES = ["keep", "void"] as const;
export type DisqualificationPolicy = (typeof DISQUALIFICATION_POLICIES)[number];

/** Portée : une phase, ou tout le tournoi (toutes ses phases, et les qualifications). */
export type DisqualificationScope = "stage" | "tournament";

export const TEAM_EVENT_TYPES = ["DISQUALIFIED", "REINSTATED", "LATE"] as const;
export type TeamEventType = (typeof TEAM_EVENT_TYPES)[number];

/** Événement d'équipe tel que lu en base (`CompetitionEvent`). */
export interface TeamEventInput {
  id: string;
  type: TeamEventType;
  teamId: string;
  /** null : portée tournoi. */
  stageId: string | null;
  occurredAt: Date;
  /** Lu depuis du JSON : sa forme est vérifiée. */
  payload: unknown;
}

/** Disqualification en vigueur d'une équipe pour une phase. */
export interface Disqualification {
  participantId: string;
  scope: DisqualificationScope;
  policy: DisqualificationPolicy;
  /** Événement DISQUALIFIED en vigueur. */
  eventId: string;
  at: Date;
}

export type TeamEventErrorCode = "invalid_type" | "invalid_date" | "invalid_payload";

export class TeamEventError extends Error {
  constructor(
    readonly code: TeamEventErrorCode,
    message: string,
    readonly eventId: string | null = null,
  ) {
    super(message);
    this.name = "TeamEventError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validate(event: TeamEventInput): void {
  const at = `Événement d'équipe ${event.id} refusé`;
  if (!(TEAM_EVENT_TYPES as readonly string[]).includes(event.type)) {
    throw new TeamEventError("invalid_type", `${at} : type « ${event.type} » inconnu.`, event.id);
  }
  if (!(event.occurredAt instanceof Date) || Number.isNaN(event.occurredAt.getTime())) {
    throw new TeamEventError("invalid_date", `${at} : date invalide.`, event.id);
  }
  if (event.type !== "DISQUALIFIED") return;
  const p = event.payload;
  if (!isRecord(p) || !(DISQUALIFICATION_POLICIES as readonly unknown[]).includes(p.policy)) {
    throw new TeamEventError(
      "invalid_payload",
      `${at} : politique attendue (« keep » ou « void »).`,
      event.id,
    );
  }
}

/**
 * Disqualifications en vigueur pour la phase `stageId`, par équipe. Rejoue les événements dans
 * l'ordre chronologique :
 * - DISQUALIFIED de portée tournoi (stageId null) ou de cette phase : l'équipe est disqualifiée
 *   (un nouvel événement de même portée remplace le précédent, sa politique comprise) ;
 * - REINSTATED de même portée : la disqualification de cette portée est levée ;
 * - les événements d'une autre phase et les LATE sont sans effet ici.
 * Une disqualification de portée tournoi l'emporte sur une disqualification de phase.
 * @throws TeamEventError si un événement est invalide.
 */
export function deriveDisqualifications(
  events: readonly TeamEventInput[],
  options: { stageId: string },
): Map<string, Disqualification> {
  for (const event of events) validate(event);
  const sorted = [...events].sort(compareResultEvents);
  const tournament = new Map<string, Disqualification>();
  const stage = new Map<string, Disqualification>();
  for (const event of sorted) {
    if (event.type === "LATE") continue;
    const target =
      event.stageId === null ? tournament : event.stageId === options.stageId ? stage : null;
    if (!target) continue;
    if (event.type === "REINSTATED") {
      target.delete(event.teamId);
      continue;
    }
    target.set(event.teamId, {
      participantId: event.teamId,
      scope: event.stageId === null ? "tournament" : "stage",
      policy: (event.payload as { policy: DisqualificationPolicy }).policy,
      eventId: event.id,
      at: new Date(event.occurredAt.getTime()),
    });
  }
  const out = new Map(stage);
  for (const [id, d] of tournament) out.set(id, d);
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Équipes disqualifiées → politique, forme attendue par les moteurs de format. */
export const disqualificationPolicies = (
  disqualified: ReadonlyMap<string, Pick<Disqualification, "policy">>,
): Map<string, DisqualificationPolicy> =>
  new Map([...disqualified].map(([id, d]) => [id, d.policy]));
