/**
 * Règles d'écriture d'un événement importé, partagées par l'import (#56) et la synchronisation
 * (#57) : un set de la source donne la même ligne de match, le même résultat normalisé et les
 * mêmes réglages de phase, qu'il arrive à l'import ou à une synchronisation. Fonctions pures.
 */
import type { ResultPayload } from "@lislestart/engine";
import type { MatchStatusName, StoredSlot } from "../../matches/matches.repository";
import type {
  ConnectorWarning,
  ImportedMatch,
  ImportedStage,
  ImportedTournament,
} from "../connector.types";
import type { NewImportedMatch } from "./import.repository";

/** Statuts d'un match commencé : jamais ouvert aux pronostics (#54). */
export const STARTED: readonly MatchStatusName[] = ["live", "done", "forfeit"];

export type TeamOf = (ref: string | null) => string | null;

/**
 * Ligne d'un match importé. Terminé sans résultat exploitable : « en cours » (fermé aux
 * pronostics, sans résultat). Commencé sans date de début : l'heure du serveur fait foi.
 */
export function matchRow(
  m: ImportedMatch,
  teamOf: TeamOf,
  now: Date,
  warnings: ConnectorWarning[],
): NewImportedMatch {
  let status: MatchStatusName = m.status;
  const finished = m.status === "done" || m.status === "forfeit";
  if (finished && (teamOf(m.winnerRef) === null || m.gamesWon === null)) {
    // Terminé sans résultat exploitable : reste fermé aux pronostics, sans résultat
    status = "live";
    warnings.push({
      code: "result_missing",
      message: "Set terminé sans résultat exploitable : importé comme « en cours ».",
    });
  }
  const slots: StoredSlot[] = m.slots.map((s) => ({
    participantId: teamOf(s.participantRef),
    seed: s.seed,
    isBye: s.isBye,
    from: s.from,
    fromResult: s.fromResult,
    score: null,
  }));
  return {
    externalId: m.externalId,
    round: m.round,
    number: m.number,
    bestOf: m.bestOf,
    status,
    scheduledAt: m.scheduledAt,
    // Règle de #54 : un match commencé ou terminé à la source n'est jamais ouvert aux
    // pronostics ; sans date de début, l'heure du serveur fait foi
    startedAt: STARTED.includes(status) ? (m.startedAt ?? now) : m.startedAt,
    slots,
  };
}

/** Ce que `resultPayload` lit d'un match : celui de l'import ou celui d'une passe légère. */
export interface ResultSource {
  status: ImportedMatch["status"];
  winnerRef: string | null;
  gamesWon: [number, number] | null;
  games: ImportedMatch["games"];
  participantRefs: [string | null, string | null];
}

export const resultSourceOf = (m: ImportedMatch): ResultSource => ({
  status: m.status,
  winnerRef: m.winnerRef,
  gamesWon: m.gamesWon,
  games: m.games,
  participantRefs: [m.slots[0].participantRef, m.slots[1].participantRef],
});

/** Résultat NORMALISÉ (liste blanche) d'un match terminé ; null s'il n'en a pas. */
export function resultPayload(
  m: ImportedMatch | ResultSource,
  teamOf: TeamOf,
  statsAllowed: ReadonlySet<string>,
): ResultPayload | null {
  const src = "slots" in m ? resultSourceOf(m) : m;
  if (src.status !== "done" && src.status !== "forfeit") return null;
  const winnerId = teamOf(src.winnerRef);
  if (winnerId === null || src.gamesWon === null) return null;
  const a = teamOf(src.participantRefs[0]);
  const b = teamOf(src.participantRefs[1]);
  return {
    winnerId,
    gamesWon: [src.gamesWon[0], src.gamesWon[1]],
    games: src.games.map((g) => ({
      number: g.number,
      scores: [g.scores[0], g.scores[1]],
      winnerSlot: g.winnerSlot,
      stats: Object.fromEntries(Object.entries(g.stats).filter(([k]) => statsAllowed.has(k))),
    })),
    ...(a !== null && b !== null ? { participants: [a, b] as [string, string] } : {}),
  };
}

/** Réglages d'une phase importée (structure de la source), classement final sur la dernière. */
export function stageSettings(
  stage: ImportedStage,
  data: Pick<ImportedTournament, "standings">,
  lastOrder: number,
  teamOf: TeamOf,
): Record<string, unknown> {
  return {
    imported: true,
    name: stage.name,
    winnersRoundCount: stage.winnersRoundCount,
    bestOf: Math.max(1, ...stage.matches.map((m) => m.bestOf)),
    groups: stage.groups.map((g) => ({
      label: g.label,
      teamIds: g.participantRefs.flatMap((ref) => teamOf(ref) ?? []),
      matches: stage.matches
        .filter((m) => m.groupRef === g.externalId)
        .map((m) => ({ round: m.round, number: m.number })),
    })),
    // Classement final de l'événement, porté par la dernière phase
    ...(stage.order === lastOrder && data.standings.length > 0
      ? {
          standings: data.standings.flatMap((s) => {
            const teamId = teamOf(s.participantRef);
            return teamId ? [{ teamId, placement: s.placement }] : [];
          }),
        }
      : {}),
  };
}

/**
 * Égalité de deux valeurs JSON, quel que soit l'ordre des clés (PostgreSQL réordonne les clés
 * d'un `jsonb`) : une charge utile relue en base se compare à celle recalculée.
 */
export function sameJsonValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
