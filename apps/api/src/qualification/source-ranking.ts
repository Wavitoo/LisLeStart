/**
 * Classement final d'une phase source (#43), calculé depuis la base par les fonctions existantes
 * du moteur, puis mis sous la forme commune `SourceRanking`. Pur : aucune I/O.
 *
 * - Élimination simple ou double : l'arbre et l'historique (`resolveStageHistory`, #35 et #49).
 * - Poules, ronde suisse, FFA : l'API ne génère pas encore ces phases (#163). Ce module
 *   lit la forme de stockage documentée dans docs/tournament-formats.md, section « Qualifications
 *   et seeding » :
 *   - poules : `settings.groupAssignments` (identifiants par poule) ou, à défaut, la répartition en
 *     serpentin du moteur (`buildGroups`) sur `settings.groups` poules ; un match = deux
 *     emplacements, son résultat = le `ResultEvent` en vigueur (manches gagnées) ;
 *   - ronde suisse : un match par appariement (`round` = ronde), un exempt = un match dont l'autre
 *     emplacement est `isBye` ; `settings.rounds` rondes prévues ;
 *   - FFA : un match = un lobby (N emplacements), une manche = un `MatchGame` dont `result.ranking`
 *     liste les participants du 1er au dernier ; `settings.rounds` manches prévues.
 */
import { createHash } from "node:crypto";
import {
  buildGroups,
  buildLobbies,
  computeFfaStandings,
  computeStandings,
  computeSwissStandings,
  disqualificationPolicies,
  excludeFromRanking,
  groupName,
  rankElimination,
  rankFfa,
  rankRoundRobin,
  rankSwiss,
  replayResultEvents,
  type EffectiveResult,
  type RankingShape,
  type RoundRobinResult,
  type SourceRanking,
  type SwissPlayedRound,
  type SwissResult,
  type SwissWithdrawal,
} from "@lislestart/engine";
import type { Participant, Tiebreaker } from "@lislestart/shared";
import { isEliminationFormat, participantsOf } from "../matches/bracket";
import type { StageSnapshot, StageTeam, StoredMatch } from "../matches/matches.repository";
import { resolveStageHistory, stageDisqualifications } from "../matches/stage-recompute.service";

/** Classement source et empreinte de ses résultats (indicateur « périmé »). */
export interface SourceStanding {
  ranking: SourceRanking;
  /** Empreinte des résultats en vigueur de la phase source. */
  fingerprint: string;
}

const RR_TIEBREAKERS: ReadonlySet<Tiebreaker> = new Set(["head_to_head", "game_difference"]);

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

/** Résultats en vigueur de la phase (le plus récent effectif gagne, ADR 0005). */
function effectiveResults(stage: StageSnapshot): EffectiveResult[] {
  return replayResultEvents(
    stage.events.map((e) => ({ ...e, occurredAt: e.createdAt })),
    { matchIds: stage.matches.map((m) => m.id) },
  ).effective;
}

/**
 * Empreinte des résultats : identifiants des événements en vigueur, manches FFA et, s'il y en a,
 * disqualifications en vigueur (#45). Sans disqualification, l'empreinte est celle d'avant #45 :
 * aucune phase n'est déclarée périmée à tort.
 */
export function resultsFingerprint(stage: StageSnapshot): string {
  const effective = effectiveResults(stage)
    .map((r) => `${r.matchId}:${r.event.id}`)
    .sort();
  const ffa = stage.matches
    .filter((m) => m.games.some((g) => g.ranking))
    .map((m) => `${m.id}:${JSON.stringify(m.games.map((g) => g.ranking ?? null))}`)
    .sort();
  const disqualified = [...stageDisqualifications(stage).values()].map(
    (d) => `${d.participantId}:${d.eventId}`,
  );
  return createHash("sha256")
    .update(
      JSON.stringify(disqualified.length > 0 ? [effective, ffa, disqualified] : [effective, ffa]),
    )
    .digest("hex");
}

/** Participants présents dans les matchs de la phase, sinon les équipes données (ordre stable). */
function stageParticipants(stage: StageSnapshot, entrants: readonly StageTeam[]): Participant[] {
  const ids = new Set(stage.matches.flatMap((m) => m.slots.map((s) => s.participantId)));
  ids.delete(null);
  const teams = ids.size > 0 ? entrants.filter((t) => ids.has(t.id)) : entrants;
  return participantsOf(teams);
}

/** Poules de la phase : affectation enregistrée, sinon le serpentin du moteur. */
function roundRobinGroups(stage: StageSnapshot, participants: Participant[]): Participant[][] {
  const stored = stage.settings.groupAssignments;
  if (Array.isArray(stored) && stored.every((g) => Array.isArray(g))) {
    const byId = new Map(participants.map((p) => [p.id, p]));
    return stored.map((g) =>
      (g as unknown[]).flatMap((id) =>
        typeof id === "string" && byId.has(id) ? [byId.get(id)!] : [],
      ),
    );
  }
  return buildGroups(participants, num(stage.settings.groups) ?? 1);
}

const twoPlayers = (m: StoredMatch): [string, string] | null => {
  const [a, b] = m.slots;
  return a?.participantId && b?.participantId && !a.isBye && !b.isBye
    ? [a.participantId, b.participantId]
    : null;
};

/**
 * Résultat de chaque match en duel, dans l'ordre des emplacements enregistrés par l'événement.
 * Forfait ou double forfait (#45) : `outcome` et `forfeitingId`, sans manche comptée.
 */
function duelResults(stage: StageSnapshot): Map<string, RoundRobinResult> {
  const out = new Map<string, RoundRobinResult>();
  for (const r of effectiveResults(stage)) {
    const match = stage.matches.find((m) => m.id === r.matchId);
    const participants = r.event.payload.participants ?? (match ? twoPlayers(match) : null);
    if (!participants) continue;
    const { outcome, forfeitingId } = r.event.payload;
    out.set(r.matchId, {
      participants: [participants[0], participants[1]],
      scores: [r.event.payload.gamesWon[0], r.event.payload.gamesWon[1]],
      ...(outcome ? { outcome } : {}),
      ...(outcome === "forfeit" && forfeitingId ? { forfeitingId } : {}),
    });
  }
  return out;
}

/**
 * Classement de la phase source. `entrants` : les équipes qui y entrent (inscrits pour la
 * première phase). @throws Error (moteur) si les données sont incohérentes.
 */
export function sourceStanding(
  stage: StageSnapshot,
  entrants: readonly StageTeam[],
): SourceStanding {
  const { ranking, fingerprint } = rawStanding(stage, entrants);
  // Un disqualifié (#45) n'est jamais qualifié : retiré, le suivant prend sa place
  const excluded = new Set(stageDisqualifications(stage).keys());
  return { ranking: excludeFromRanking(ranking, excluded), fingerprint };
}

/**
 * Classement de la phase, disqualifiés compris (classés derniers, #45) : pour l'aperçu d'une
 * disqualification. @throws Error (moteur) si les données sont incohérentes.
 */
export function stageRanking(stage: StageSnapshot, entrants: readonly StageTeam[]): SourceRanking {
  return rawStanding(stage, entrants).ranking;
}

/** Classement de la phase, disqualifiés compris (classés derniers). */
function rawStanding(stage: StageSnapshot, entrants: readonly StageTeam[]): SourceStanding {
  const fingerprint = resultsFingerprint(stage);
  const disqualified = disqualificationPolicies(stageDisqualifications(stage));
  const dqOptions = disqualified.size > 0 ? { disqualified } : {};
  if (isEliminationFormat(stage.format)) {
    if (stage.matches.length === 0) {
      return {
        ranking: { groups: [{ id: "A", rows: [] }], complete: false, provisional: false },
        fingerprint,
      };
    }
    const { resolved } = resolveStageHistory(stage, stage.format);
    const participants = stage.matches
      .filter((m) => m.round === 1)
      .flatMap((m) => m.slots)
      .flatMap((s) => (s.participantId ? [{ id: s.participantId, seed: s.seed }] : []));
    return {
      ranking: rankElimination({
        format: stage.format,
        participants,
        championId: resolved.championId,
        matches: [...resolved.matches.values()].map((m) => ({
          bracket: m.bracket,
          bracketRound: m.bracketRound,
          state: m.state,
          isBye: m.isBye,
          winnerId: m.winnerId,
          participants: m.slots.map((s) => s.participantId),
        })),
      }),
      fingerprint,
    };
  }

  const participants = stageParticipants(stage, entrants);
  if (stage.format === "round_robin") {
    const results = [...duelResults(stage).values()];
    const tiebreakers = Array.isArray(stage.settings.tiebreakers)
      ? (stage.settings.tiebreakers as Tiebreaker[]).filter((t) => RR_TIEBREAKERS.has(t))
      : undefined;
    const points = stage.settings.points as { win: number; draw: number; loss: number } | undefined;
    const groups = roundRobinGroups(stage, participants).map((group) => {
      const ids = new Set(group.map((p) => p.id));
      const own: RoundRobinResult[] = results.filter(
        (r) => ids.has(r.participants[0]) && ids.has(r.participants[1]),
      );
      return computeStandings(
        group,
        own,
        {
          ...(tiebreakers ? { tiebreakers } : {}),
          ...(points ? { points } : {}),
        },
        dqOptions,
      );
    });
    return { ranking: rankRoundRobin(groups), fingerprint };
  }

  if (stage.format === "swiss") {
    const planned = num(stage.settings.rounds);
    const results = duelResults(stage);
    const byRound = new Map<number, StoredMatch[]>();
    for (const m of stage.matches) byRound.set(m.round, [...(byRound.get(m.round) ?? []), m]);
    let complete = planned !== null && byRound.size === planned;
    const rounds: SwissPlayedRound[] = [...byRound.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([round, matches]) => {
        const duels = matches.filter((m) => twoPlayers(m));
        const byeMatch = matches.find((m) => !twoPlayers(m) && m.slots.some((s) => s.isBye));
        const bye = byeMatch?.slots.find((s) => s.participantId)?.participantId ?? null;
        const played = duels.flatMap((m) => {
          const r = results.get(m.id);
          // Match d'un disqualifié sans résultat (#45) : décidé d'office par le moteur
          const withdrawn = twoPlayers(m)!.some((id) => disqualified.has(id));
          if (!r && withdrawn) return [];
          if (!r) {
            complete = false;
            return [];
          }
          const result: SwissResult = {
            round,
            number: m.number,
            slots: [
              { participantId: r.participants[0], score: r.scores[0] },
              { participantId: r.participants[1], score: r.scores[1] },
            ],
            ...(r.outcome ? { outcome: r.outcome } : {}),
            ...(r.forfeitingId ? { forfeitingId: r.forfeitingId } : {}),
          };
          return [result];
        });
        return {
          round,
          pairings: duels.map((m) => ({ round, number: m.number, slots: twoPlayers(m)! })),
          bye,
          results: played,
        };
      });
    // Disqualifiés (#45) : plus appariés après la dernière ronde où ils apparaissent
    const withdrawals: SwissWithdrawal[] = [...disqualified].map(([participantId, policy]) => ({
      participantId,
      policy,
      fromRound:
        Math.max(
          0,
          ...rounds
            .filter(
              (r) =>
                r.pairings.some((p) => p.slots.includes(participantId)) || r.bye === participantId,
            )
            .map((r) => r.round),
        ) + 1,
    }));
    const standings = computeSwissStandings(participants, rounds, {
      ...(planned ? { rounds: planned } : {}),
      ...(withdrawals.length > 0 ? { withdrawals } : {}),
    });
    return { ranking: rankSwiss(standings, complete), fingerprint };
  }

  // FFA : un lobby par match.
  const plannedGames = num(stage.settings.rounds) ?? 1;
  const placementPoints = Array.isArray(stage.settings.placementPoints)
    ? (stage.settings.placementPoints as number[])
    : undefined;
  const byId = new Map(participants.map((p) => [p.id, p]));
  const lobbies = [...stage.matches]
    .sort((a, b) => a.round - b.round || a.number - b.number)
    .map((m, index) => {
      const lobby = {
        number: index + 1,
        participants: m.slots.flatMap((s) =>
          s.participantId && byId.has(s.participantId) ? [byId.get(s.participantId)!] : [],
        ),
      };
      const games = m.games.flatMap((g) =>
        g.ranking ? [{ number: g.number, ranking: g.ranking }] : [],
      );
      return computeFfaStandings(
        lobby,
        games,
        {
          plannedGames,
          ...(placementPoints ? { placementPoints } : {}),
        },
        dqOptions,
      );
    });
  return { ranking: rankFfa(lobbies), fingerprint };
}

/**
 * Forme du classement source (poules et tailles) avant même tout résultat : pour valider une
 * règle de qualification dès son enregistrement. `entrants` : équipes qui entrent dans la phase.
 */
export function sourceShape(
  stage: StageSnapshot,
  entrants: readonly StageTeam[],
  entrantCount: number,
): RankingShape {
  const generated = stage.matches.length > 0;
  const participants: Participant[] = generated
    ? stageParticipants(stage, entrants)
    : Array.from({ length: entrantCount }, (_, i) => ({
        id: `place-${i + 1}`,
        name: "",
        seed: i + 1,
      }));
  if (stage.format === "round_robin") {
    const groups = generated
      ? roundRobinGroups(stage, participants)
      : buildGroups(participants, num(stage.settings.groups) ?? 1);
    return { groups: groups.map((g, i) => ({ id: groupName(i), size: g.length })) };
  }
  if (stage.format === "free_for_all") {
    const sizes = generated
      ? [...stage.matches]
          .sort((a, b) => a.round - b.round || a.number - b.number)
          .map((m) => m.slots.length)
      : buildLobbies(participants, num(stage.settings.lobbySize) ?? participants.length).map(
          (l) => l.participants.length,
        );
    return { groups: sizes.map((size, i) => ({ id: groupName(i), size })) };
  }
  if (isEliminationFormat(stage.format) && generated) {
    const count = stage.matches
      .filter((m) => m.round === 1)
      .flatMap((m) => m.slots)
      .filter((s) => s.participantId).length;
    return { groups: [{ id: "A", size: count }] };
  }
  return { groups: [{ id: "A", size: participants.length }] };
}
