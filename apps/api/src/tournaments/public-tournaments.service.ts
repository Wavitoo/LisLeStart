import { Injectable, NotFoundException, Optional } from "@nestjs/common";
import type {
  BracketMatch,
  BracketRound,
  BracketSide,
  BracketSlot,
  LocationType,
  MatchStatus,
  Source,
  StageFormat,
  TournamentBracketResponse,
  TournamentDetail,
  TournamentListResponse,
  TournamentSummary,
} from "@lislestart/shared";
import { Prisma } from "@prisma/client";
import { Clock } from "../common/clock";
import { rebuild } from "../matches/bracket";
import { isImportedStage } from "../matches/imported-bracket";
import { toStoredMatch, type StoredMatch } from "../matches/matches.repository";
import { PrismaService } from "../prisma/prisma.service";
import { roundLabel } from "./round-labels";

export type TournamentStatusFilter = "live" | "upcoming" | "finished" | "all";

const summarySelect = {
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

const toSummary = (row: SummaryRow): TournamentSummary => ({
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
function winnerOf(match: StoredMatch): string | null {
  if (match.status !== "done" && match.status !== "forfeit") return null;
  const top = Math.max(-1, ...match.slots.map((s) => s.score ?? -1));
  const leaders = match.slots.filter((s) => s.score !== null && s.score === top);
  return leaders.length === 1 ? (leaders[0]?.participantId ?? null) : null;
}

/** Lecture publique des tournois : liste, page d'un tournoi et arbre, sans session. */
@Injectable()
export class PublicTournamentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly clock?: Clock,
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

  /** Tournoi sur invitation ou inconnu : même 404, pour ne rien divulguer. */
  async detail(id: string): Promise<TournamentDetail> {
    const row = await this.prisma.tournament.findFirst({
      where: { id, isPublic: true },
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
    if (built.format === "double_elimination") {
      const ids = new Map(matches.map((m) => [`${m.round}:${m.number}`, m.id]));
      for (const m of built.bracket.matches) {
        const id = ids.get(`${m.round}:${m.number}`);
        if (id) sides.set(id, m.bracket);
      }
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
