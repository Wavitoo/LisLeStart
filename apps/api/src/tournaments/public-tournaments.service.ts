import { Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type {
  BracketMatch,
  BracketRound,
  BracketSide,
  BracketSlot,
  LocationType,
  MatchStatus,
  Source,
  StageFormat,
  StageStandings,
  StandingsGroup,
  TournamentBracketResponse,
  TournamentDetail,
  TournamentListResponse,
  TournamentParticipantsResponse,
  TournamentSummary,
} from "@lislestart/shared";
import { Prisma } from "@prisma/client";
import { Clock } from "../common/clock";
import { rebuild } from "../matches/bracket";
import { isImportedStage } from "../matches/imported-bracket";
import {
  MatchesRepository,
  toStoredMatch,
  type StageSnapshot,
  type StageTeam,
  type StoredMatch,
} from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";
import { stageRanking } from "../qualification/source-ranking";
import { roundLabel } from "./round-labels";

export type TournamentStatusFilter = "live" | "upcoming" | "finished" | "all";

export const summarySelect = {
  id: true,
  name: true,
  source: true,
  location: true,
  startsAt: true,
  endsAt: true,
  game: { select: { name: true } },
  _count: { select: { teams: true } },
} satisfies Prisma.TournamentSelect;

type SummaryRow = Prisma.TournamentGetPayload<{ select: typeof summarySelect }>;

export const toSummary = (row: SummaryRow): TournamentSummary => ({
  id: row.id,
  name: row.name,
  game: row.game.name,
  source: row.source.toLowerCase() as Source,
  location: row.location.toLowerCase() as LocationType,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  participantCount: row._count.teams,
});

/** Vainqueur d'un duel terminé : l'emplacement qui a gagné le plus de manches, s'il est unique. */
export function winnerOf(match: StoredMatch): string | null {
  if (match.status !== "done" && match.status !== "forfeit") return null;
  const top = Math.max(-1, ...match.slots.map((s) => s.score ?? -1));
  const leaders = match.slots.filter((s) => s.score !== null && s.score === top);
  return leaders.length === 1 ? leaders[0]!.participantId : null;
}

/** Lecture publique des tournois : liste, page d'un tournoi et arbre, sans session. */
@Injectable()
export class PublicTournamentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly clock?: Clock,
    @Optional() @Inject(MatchesRepository) private readonly matches?: MatchesRepository,
  ) {}

  private now(): Date {
    return this.clock?.now() ?? new Date();
  }

  async list(status: TournamentStatusFilter): Promise<TournamentListResponse> {
    const now = this.now();
    const when: Prisma.TournamentWhereInput =
      status === "live"
        ? { startsAt: { lte: now }, endsAt: { gte: now } }
        : status === "upcoming"
          ? { startsAt: { gt: now } }
          : status === "finished"
            ? { endsAt: { lt: now } }
            : {};
    const rows = await this.prisma.tournament.findMany({
      where: { isPublic: true, ...when },
      select: summarySelect,
      orderBy: [{ startsAt: status === "upcoming" ? "asc" : "desc" }, { id: "asc" }],
      take: 100,
    });
    return { serverTime: now.toISOString(), tournaments: rows.map(toSummary) };
  }

  /**
   * Tournoi sur invitation ou inconnu : même 404, pour ne rien divulguer. `includePrivate` : lecture
   * du back-office (route réservée aux administrateurs).
   */
  async detail(id: string, includePrivate = false): Promise<TournamentDetail> {
    const row = await this.prisma.tournament.findFirst({
      where: includePrivate ? { id } : { id, isPublic: true },
      select: {
        ...summarySelect,
        teamSize: true,
        capacity: true,
        description: true,
        stages: {
          orderBy: { order: "asc" },
          select: {
            id: true,
            order: true,
            format: true,
            matches: { select: { round: true, bestOf: true } },
          },
        },
      },
    });
    if (!row) throw new NotFoundException("Tournoi introuvable.");
    const last = row.stages[row.stages.length - 1];
    const lastRound = Math.max(0, ...(last?.matches.map((m) => m.round) ?? []));
    const final = last?.matches.find((m) => m.round === lastRound);
    return {
      ...toSummary(row),
      participantMode: row.teamSize > 1 ? "team" : "solo",
      capacity: row.capacity,
      description: row.description,
      stages: row.stages.map((s) => ({
        id: s.id,
        name: `Phase ${s.order}`,
        format: s.format.toLowerCase() as StageFormat,
      })),
      finalBestOf: final?.bestOf ?? null,
    };
  }

  /** Les phases d'un tournoi public, tour par tour. */
  async bracket(id: string): Promise<TournamentBracketResponse> {
    const row = await this.prisma.tournament.findFirst({
      where: { id, isPublic: true },
      select: {
        ...summarySelect,
        teams: { select: { id: true, name: true } },
        stages: {
          orderBy: { order: "asc" },
          include: {
            matches: {
              include: {
                games: { orderBy: { number: "asc" } },
                station: { select: { name: true } },
              },
              orderBy: [{ round: "asc" }, { number: "asc" }],
            },
          },
        },
      },
    });
    if (!row) throw new NotFoundException("Tournoi introuvable.");
    const names = new Map(row.teams.map((t) => [t.id, t.name]));
    const now = this.now();

    return {
      serverTime: now.toISOString(),
      tournament: toSummary(row),
      stages: row.stages.map((stage) => {
        const format = stage.format.toLowerCase() as StageFormat;
        const stored = stage.matches.map((m) => ({
          stored: toStoredMatch(m),
          station: m.station?.name ?? null,
        }));
        const sideOf = sidesOf(
          format,
          row.source.toLowerCase(),
          stage.settings,
          stored.map((s) => s.stored),
        );
        const roundCount = Math.max(0, ...stored.map((s) => s.stored.round));
        const rounds = new Map<string, BracketRound>();
        for (const { stored: match, station } of stored) {
          const side = sideOf.get(match.id) ?? undefined;
          const key = `${side ?? ""}:${match.round}`;
          let round = rounds.get(key);
          if (!round) {
            round = {
              round: match.round,
              label: roundLabel(format, match.round, roundCount, side),
              matches: [],
              ...(side ? { side } : {}),
            };
            rounds.set(key, round);
          }
          round.matches.push(toBracketMatch(match, station, names));
        }
        return {
          id: stage.id,
          name: `Phase ${stage.order}`,
          format,
          rounds: [...rounds.values()],
        };
      }),
    };
  }

  /** Équipes (ou joueurs) admis, tête de série d'abord, avec l'état de leur check-in. */
  async participants(id: string): Promise<TournamentParticipantsResponse> {
    const row = await this.prisma.tournament.findFirst({
      where: { id, isPublic: true },
      select: {
        teamSize: true,
        checkInClosesAt: true,
        teams: {
          // Même règle que l'entrée dans les phases : sans inscription (importée) ou acceptée
          where: {
            sourceRemovedAt: null,
            OR: [
              { registrations: { none: {} } },
              { registrations: { some: { status: "ACCEPTED" } } },
            ],
          },
          select: {
            id: true,
            name: true,
            seed: true,
            checkedIn: true,
            _count: { select: { members: true } },
          },
          orderBy: [{ seed: { sort: "asc", nulls: "last" } }, { name: "asc" }],
        },
      },
    });
    if (!row) throw new NotFoundException("Tournoi introuvable.");
    const closed = row.checkInClosesAt !== null && row.checkInClosesAt <= this.now();
    const team = row.teamSize > 1;
    return {
      participantMode: team ? "team" : "solo",
      participants: row.teams.map((t) => ({
        id: t.id,
        name: t.name,
        seed: t.seed,
        rosterSize: team ? t._count.members : null,
        checkIn: t.checkedIn ? "checked_in" : closed ? "absent" : "pending",
      })),
    };
  }

  /** Classement de chaque étape commencée ; une étape aux données incohérentes est omise. */
  async standings(id: string): Promise<{ stages: StageStandings[] }> {
    const row = await this.prisma.tournament.findFirst({
      where: { id, isPublic: true },
      select: {
        teams: { select: { id: true, name: true, seed: true } },
        stages: { orderBy: { order: "asc" }, select: { id: true, order: true } },
      },
    });
    if (!row || !this.matches) throw new NotFoundException("Tournoi introuvable.");
    const stages: StageStandings[] = [];
    for (const { id: stageId, order } of row.stages) {
      const stage = await this.matches.findStage(stageId);
      if (!stage || stage.matches.length === 0) continue;
      let groups: StandingsGroup[];
      try {
        groups = standingGroups(stage, row.teams);
      } catch {
        continue; // Données incohérentes (moteur) : le reste du tournoi reste lisible
      }
      stages.push({
        stageId,
        stageName: `Phase ${order}`,
        format: stage.format as StageFormat,
        groups,
      });
    }
    return { stages };
  }
}

/**
 * Classement d'une étape pour la page publique, depuis le classement du moteur (celui des
 * qualifications, disqualifiés classés derniers). Élimination pas encore finie : aucun rang connu,
 * donc aucun groupe. Victoires, défaites et nuls : comptés sur les duels terminés.
 */
export function standingGroups(
  stage: StageSnapshot,
  teams: readonly StageTeam[],
): StandingsGroup[] {
  const inStage = new Set(stage.matches.flatMap((m) => m.slots.map((s) => s.participantId)));
  const ranking = stageRanking(
    stage,
    teams.filter((t) => inStage.has(t.id)),
  );
  if (!ranking.complete && !ranking.provisional) return [];
  const names = new Map(teams.map((t) => [t.id, t.name]));
  const record = new Map<string, { wins: number; losses: number; draws: number }>();
  const of = (id: string) =>
    record.get(id) ?? record.set(id, { wins: 0, losses: 0, draws: 0 }).get(id)!;
  for (const match of stage.matches) {
    const ids = match.slots.flatMap((s) => (s.participantId ? [s.participantId] : []));
    if (ids.length !== 2 || match.slots.length !== 2) continue;
    if (match.status !== "done" && match.status !== "forfeit") continue;
    const winner = winnerOf(match);
    for (const id of ids) {
      if (winner === null) of(id).draws += 1;
      else if (winner === id) of(id).wins += 1;
      else of(id).losses += 1;
    }
  }
  const elimination =
    stage.format === "single_elimination" || stage.format === "double_elimination";
  const label = stage.format === "free_for_all" ? "Lobby" : "Poule";
  return ranking.groups.map((group) => ({
    id: group.id,
    name: ranking.groups.length > 1 ? `${label} ${group.id}` : null,
    rows: group.rows.map((row) => {
      const r = record.get(row.participantId) ?? { wins: 0, losses: 0, draws: 0 };
      return {
        rank: row.rank,
        participantId: row.participantId,
        name: names.get(row.participantId) ?? "Participant retiré",
        wins: r.wins,
        losses: r.losses,
        draws: stage.format === "round_robin" ? r.draws : null,
        points: elimination ? null : row.stats.points,
      };
    }),
  }));
}

/** Côté de chaque match d'une élimination double ; vide sinon (ou si l'arbre est illisible). */
function sidesOf(
  format: StageFormat,
  source: string,
  settings: unknown,
  matches: StoredMatch[],
): Map<string, BracketSide> {
  const sides = new Map<string, BracketSide>();
  if (format !== "double_elimination" || matches.length === 0) return sides;
  const record = (settings ?? {}) as Record<string, unknown>;
  try {
    if (isImportedStage({ tournament: { source } } as never)) {
      const k =
        typeof record.winnersRoundCount === "number"
          ? record.winnersRoundCount
          : Math.max(1, ...matches.map((m) => m.round));
      for (const m of matches) {
        sides.set(m.id, m.round <= k ? "winners" : m.round <= 3 * k - 2 ? "losers" : "grand_final");
      }
      return sides;
    }
    const built = rebuild("double_elimination", matches, record);
    const ids = new Map(matches.map((m) => [`${m.round}:${m.number}`, m.id]));
    const bracket = (built as Extract<typeof built, { format: "double_elimination" }>).bracket;
    for (const m of bracket.matches) {
      sides.set(ids.get(`${m.round}:${m.number}`)!, m.bracket);
    }
  } catch {
    // Arbre incohérent : les tours restent affichés, sans côté
  }
  return sides;
}

function toBracketMatch(
  match: StoredMatch,
  station: string | null,
  names: Map<string, string>,
): BracketMatch {
  const winnerId = winnerOf(match);
  return {
    id: match.id,
    number: match.number,
    bestOf: match.bestOf,
    status: match.status as MatchStatus,
    scheduledAt: match.scheduledAt?.toISOString() ?? null,
    slots: match.slots.map((slot): BracketSlot => ({
      participantId: slot.participantId,
      name: slot.participantId ? (names.get(slot.participantId) ?? null) : null,
      seed: slot.seed,
      score: slot.score,
      isBye: slot.isBye,
      placeholder:
        slot.participantId === null && slot.from
          ? `${slot.fromResult === "loser" ? "Perdant" : "Vainqueur"} tour ${slot.from.round}, match ${slot.from.number}`
          : null,
    })),
    winnerId,
    station,
  };
}
