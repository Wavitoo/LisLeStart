import { Injectable, NotFoundException, Optional } from "@nestjs/common";
import type {
  AdminMatch,
  AdminOverview,
  AdminTournamentDetail,
  AdminTournamentSummary,
  Dispute,
  ImportKind,
  MatchStatus,
  PredictionSettings,
  Source,
  StageFormat,
  StartggImport,
  StageSeeding,
  StartggStatusResponse,
} from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import { Clock } from "../common/clock";
import { ConnectorRegistry } from "../connectors/connector.registry";
import { sourceAttribution } from "../connectors/source-attribution";
import { StartggConnector } from "../connectors/startgg/startgg.connector";
import type { StoredMatch, StoredSlot } from "../matches/matches.repository";
import { stageScoring } from "../matches/prediction-points";
import { PrismaService } from "../prisma/prisma.service";
import { QualificationService } from "../qualification/qualification.service";
import { stageTeamsWhere } from "../matches/matches.repository";
import { seedingModeOf, seedingOrderOf } from "../qualification/stage-settings";
import { SYNC_ERROR_MESSAGES } from "../sync/sync.planner";
import {
  PublicTournamentsService,
  summarySelect,
  toSummary,
  winnerOf,
} from "../tournaments/public-tournaments.service";
import { roundLabel } from "../tournaments/round-labels";
import {
  registrationAnswers,
  registrationCheckIn,
  registrationStatus,
  scoresOf,
  syncStatus,
} from "./admin.views";

const adminSelect = {
  ...summarySelect,
  gameId: true,
  readOnly: true,
  sourceSlug: true,
} satisfies Prisma.TournamentSelect;

const matchSelect = {
  id: true,
  round: true,
  number: true,
  bestOf: true,
  status: true,
  scheduledAt: true,
  estimatedDurationMinutes: true,
  slots: true,
  station: { select: { id: true, name: true } },
} satisfies Prisma.MatchSelect;

type MatchRow = Prisma.MatchGetPayload<{ select: typeof matchSelect }>;
interface StageInfo {
  order: number;
  format: StageFormat;
  roundCount: number;
}

const lower = <T extends string>(value: string) => value.toLowerCase() as T;
const iso = (d: Date | null) => d?.toISOString() ?? null;
type ResultGames = { participants?: string[]; games?: { scores: number[] }[] };

/**
 * Lectures du back-office : vues agrégées dont les pages d'administration ont besoin, sans
 * aucune écriture (les modifications passent par les routes métier existantes).
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publicTournaments: PublicTournamentsService,
    @Optional() private readonly connectors?: ConnectorRegistry,
    @Optional() private readonly clock?: Clock,
    @Optional() private readonly qualification?: QualificationService,
  ) {}

  private summary(
    row: Prisma.TournamentGetPayload<{ select: typeof adminSelect }>,
  ): AdminTournamentSummary {
    const source = lower<Source>(row.source);
    return {
      ...toSummary(row),
      gameId: row.gameId,
      readOnly: row.readOnly,
      sourceUrl:
        sourceAttribution(source, row.sourceSlug, this.connectors ?? null).sourceUrl ?? null,
    };
  }

  private match(
    m: MatchRow,
    stage: StageInfo,
    names: Map<string, string>,
    late: string[],
  ): AdminMatch {
    const slots = m.slots as unknown as StoredSlot[];
    return {
      id: m.id,
      stageName: `Phase ${stage.order}`,
      roundLabel: roundLabel(stage.format, m.round, stage.roundCount),
      bestOf: m.bestOf,
      scheduledAt: iso(m.scheduledAt),
      durationMinutes: m.estimatedDurationMinutes,
      station: m.station?.name ?? null,
      stationId: m.station?.id ?? null,
      status: lower<MatchStatus>(m.status),
      slots: slots.map((s) => ({
        participantId: s.participantId,
        name: s.participantId ? (names.get(s.participantId) ?? null) : null,
        score: s.score,
      })),
      winnerId: winnerOf({ status: lower(m.status), slots } as StoredMatch),
      lateParticipantIds: late,
    };
  }

  async tournaments(): Promise<AdminTournamentSummary[]> {
    const rows = await this.prisma.tournament.findMany({
      select: adminSelect,
      orderBy: [{ startsAt: "desc" }, { id: "asc" }],
      take: 200,
    });
    return rows.map((row) => this.summary(row));
  }

  async tournament(id: string): Promise<AdminTournamentDetail> {
    const detail = await this.publicTournaments.detail(id, true);
    const row = await this.prisma.tournament.findUniqueOrThrow({
      where: { id },
      select: {
        ...adminSelect,
        checkInOpensAt: true,
        checkInClosesAt: true,
        registrationFields: { select: { key: true, label: true }, orderBy: { order: "asc" } },
        registrations: {
          select: {
            id: true,
            status: true,
            answers: true,
            checkedInAt: true,
            noShowAt: true,
            createdAt: true,
            teamId: true,
            user: { select: { displayName: true } },
            team: { select: { name: true, seed: true } },
          },
          orderBy: { createdAt: "asc" },
        },
        teams: { select: { id: true, name: true } },
        stations: {
          where: { active: true },
          select: { id: true, name: true },
          orderBy: { order: "asc" },
        },
        stages: {
          orderBy: { order: "asc" },
          select: {
            id: true,
            order: true,
            format: true,
            settings: true,
            matches: { select: matchSelect, orderBy: [{ round: "asc" }, { number: "asc" }] },
          },
        },
        competitionEvents: { where: { type: "LATE" }, select: { matchId: true, teamId: true } },
        importBatches: {
          where: { status: "COMMITTED" },
          select: { id: true, kind: true, rowCount: true, committedAt: true, createdAt: true },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    const names = new Map(row.teams.map((t) => [t.id, t.name]));
    const lateOf = (matchId: string) =>
      row.competitionEvents.filter((e) => e.matchId === matchId).map((e) => e.teamId);
    // Même liste que la génération (équipes importées comprises), triée par tête de série
    const seedable = await this.prisma.team.findMany({
      where: stageTeamsWhere(id, row.checkInClosesAt),
      select: { id: true, name: true, seed: true },
      orderBy: { id: "asc" },
    });
    const accepted = seedable
      .sort((a, b) => (a.seed ?? Infinity) - (b.seed ?? Infinity))
      .map((t) => ({ id: t.id, name: t.name }));
    const seeding = await Promise.all(
      row.stages.map((stage, index) =>
        this.stageSeeding(stage, index === 0 ? accepted : null, names),
      ),
    );
    return {
      tournament: { ...this.summary(row), ...detail },
      registrations: row.registrations.flatMap((r) => {
        const status = registrationStatus(r.status);
        if (!status) return [];
        return [
          {
            id: r.id,
            teamId: r.teamId,
            name: r.team?.name ?? r.user.displayName,
            status,
            checkIn: registrationCheckIn(r),
            seed: r.team?.seed ?? null,
            answers: registrationAnswers(r.answers, row.registrationFields),
            registeredAt: r.createdAt.toISOString(),
          },
        ];
      }),
      checkIn:
        row.checkInOpensAt && row.checkInClosesAt
          ? {
              opensAt: row.checkInOpensAt.toISOString(),
              closesAt: row.checkInClosesAt.toISOString(),
            }
          : null,
      seeding,
      matches: row.stages.flatMap((stage) => {
        const info = {
          order: stage.order,
          format: lower<StageFormat>(stage.format),
          roundCount: Math.max(0, ...stage.matches.map((m) => m.round)),
        };
        return stage.matches.map((m) => this.match(m, info, names, lateOf(m.id)));
      }),
      imports: row.importBatches.map((b) => ({
        id: b.id,
        kind: lower<ImportKind>(b.kind === "TOURNAMENT" ? "PARTICIPANTS" : b.kind),
        rowCount: b.rowCount,
        importedAt: (b.committedAt ?? b.createdAt).toISOString(),
        // L'API refuse l'annulation (409) si un résultat l'a recouvert depuis
        undoable: true,
      })),
      stations: row.stations,
    };
  }

  /**
   * Seeding d'une phase : la première classe les acceptés ; les suivantes, les qualifiés calculés
   * par la règle de qualification (liste vide et note tant qu'ils ne sont pas connus).
   */
  private async stageSeeding(
    stage: { id: string; settings: Prisma.JsonValue },
    accepted: { id: string; name: string }[] | null,
    names: Map<string, string>,
  ): Promise<StageSeeding> {
    const settings = stage.settings as Record<string, unknown>;
    const mode = seedingModeOf(settings) === "MANUAL";
    const base = { stageId: stage.id, mode: mode ? ("manual" as const) : ("auto" as const) };
    // Ordre manuel enregistré (PUT /stages/:id/seeding) ; les équipes hors de cet ordre restent à la fin
    const order = mode ? seedingOrderOf(settings) : null;
    const rank = (id: string) => (order?.includes(id) ? order.indexOf(id) : Infinity);
    const inOrder = (list: { id: string; name: string }[]) =>
      order ? [...list].sort((a, b) => rank(a.id) - rank(b.id)) : list;
    if (accepted) return { ...base, entrants: inOrder(accepted), note: null };
    if (!this.qualification) return { ...base, entrants: [], note: null };
    try {
      const preview = await this.qualification.preview(stage.id);
      const entrants = inOrder(
        preview.qualifiers.map((q) => ({ id: q.teamId, name: names.get(q.teamId) ?? q.teamId })),
      );
      return {
        ...base,
        entrants,
        note: entrants.length ? null : "Les qualifiés de cette phase ne sont pas encore connus.",
      };
    } catch {
      return {
        ...base,
        entrants: [],
        note: "Aucune règle de qualification : enregistre-la avant de régler le seeding.",
      };
    }
  }

  async overview(): Promise<AdminOverview> {
    const [tournaments, live, openDisputes, startgg] = await Promise.all([
      this.tournaments(),
      this.prisma.match.findMany({
        where: { status: { in: ["LIVE", "DISPUTED"] } },
        select: {
          ...matchSelect,
          stage: {
            select: {
              order: true,
              format: true,
              matches: { select: { round: true } },
              tournament: {
                select: { id: true, name: true, teams: { select: { id: true, name: true } } },
              },
            },
          },
        },
        orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
        take: 50,
      }),
      this.disputes(true),
      this.startgg(),
    ]);
    return {
      serverTime: (this.clock?.now() ?? new Date()).toISOString(),
      tournaments,
      awaitingResults: live.map((m) => {
        const { tournament, ...stage } = m.stage;
        const info = {
          order: stage.order,
          format: lower<StageFormat>(stage.format),
          roundCount: Math.max(0, ...stage.matches.map((x) => x.round)),
        };
        const names = new Map(tournament.teams.map((t) => [t.id, t.name]));
        return {
          ...this.match(m, info, names, []),
          tournamentId: tournament.id,
          tournamentName: tournament.name,
        };
      }),
      openDisputes,
      recentImports: startgg.imports.slice(0, 5),
    };
  }

  async predictionSettings(id: string): Promise<PredictionSettings[]> {
    const row = await this.prisma.tournament.findUnique({
      where: { id },
      select: {
        stages: {
          orderBy: { order: "asc" },
          select: { id: true, order: true, format: true, settings: true, predictionMode: true },
        },
      },
    });
    if (!row) throw new NotFoundException("Tournoi introuvable.");
    return row.stages.map((stage) => {
      const scoring = stageScoring(stage.settings as Record<string, unknown>);
      return {
        stageId: stage.id,
        stageName: `Phase ${stage.order}`,
        format: lower<StageFormat>(stage.format),
        matchMode: stage.predictionMode !== "BRACKET",
        bracketMode: stage.predictionMode !== "MATCH",
        points: scoring.winnerPoints,
        exactScoreBonus: scoring.exactScoreBonus,
        risingPoints: scoring.progression.type !== "none",
      };
    });
  }

  /** Litiges, du plus récent au plus ancien : ouverts seulement, ou ouverts et tranchés. */
  async disputes(openOnly = false): Promise<Dispute[]> {
    const rows = await this.prisma.dispute.findMany({
      where: { status: openOnly ? "OPEN" : { in: ["OPEN", "RESOLVED"] } },
      orderBy: [{ openedAt: "desc" }, { id: "asc" }],
      take: 100,
      select: {
        id: true,
        status: true,
        openedAt: true,
        resolvedAt: true,
        resolutionNote: true,
        match: {
          select: {
            id: true,
            round: true,
            number: true,
            bestOf: true,
            slots: true,
            stage: { select: { order: true, tournament: { select: { id: true, name: true } } } },
          },
        },
        declarations: {
          where: { status: { not: "WITHDRAWN" } },
          orderBy: { createdAt: "asc" },
          select: {
            teamId: true,
            payload: true,
            createdAt: true,
            team: { select: { name: true } },
            declaredBy: { select: { displayName: true } },
          },
        },
        statements: { select: { teamId: true, text: true }, orderBy: { createdAt: "desc" } },
        evidence: { where: { url: { not: null } }, select: { teamId: true, url: true } },
        resultEvent: { select: { payload: true } },
      },
    });
    const slotIdsOf = (slots: unknown) =>
      (slots as StoredSlot[]).flatMap((s) => (s.participantId ? [s.participantId] : []));
    const teamNames = new Map(
      (
        await this.prisma.team.findMany({
          where: { id: { in: [...new Set(rows.flatMap((d) => slotIdsOf(d.match.slots)))] } },
          select: { id: true, name: true },
        })
      ).map((t) => [t.id, t.name]),
    );
    return rows.map((d) => {
      const { match } = d;
      const slotIds = (match.slots as unknown as StoredSlot[]).map((s) => s.participantId);
      // Les manches d'un résultat suivent `participants` : remises dans l'ordre des emplacements
      const inSlotOrder = (result: ResultGames) => {
        const scores = scoresOf(result.games ?? [], match.bestOf);
        return result.participants?.[0] === slotIds[1] ? [...scores].reverse() : scores;
      };
      const decided = d.resultEvent?.payload as ResultGames | undefined;
      return {
        id: d.id,
        tournamentId: match.stage.tournament.id,
        tournamentName: match.stage.tournament.name,
        matchId: match.id,
        matchLabel: `Phase ${match.stage.order} · tour ${match.round}, match ${match.number}`,
        bestOf: match.bestOf,
        status: d.status === "OPEN" ? "open" : "resolved",
        openedAt: d.openedAt.toISOString(),
        participants: slotIdsOf(match.slots).map((id) => ({ id, name: teamNames.get(id) ?? id })),
        declarations: d.declarations.map((decl) => ({
          participantId: decl.teamId,
          participantName: decl.team.name,
          declaredBy: decl.declaredBy?.displayName ?? decl.team.name,
          // Une déclaration donne ses manches dans l'ordre des emplacements du match
          scores: scoresOf((decl.payload as ResultGames).games ?? [], match.bestOf),
          evidence: {
            note: d.statements.find((s) => s.teamId === decl.teamId)?.text ?? null,
            url: d.evidence.find((e) => e.teamId === decl.teamId)?.url ?? null,
          },
          declaredAt: decl.createdAt.toISOString(),
        })),
        decision:
          d.status === "RESOLVED" && d.resolvedAt
            ? {
                scores: decided ? inSlotOrder(decided) : [],
                comment: d.resolutionNote ?? "",
                decidedAt: d.resolvedAt.toISOString(),
              }
            : null,
      };
    });
  }

  /**
   * Tournois importés de start.gg et l'état de leur synchronisation. `available` : faux quand le
   * disjoncteur d'une synchronisation est ouvert (start.gg ne répond plus).
   */
  async startgg(): Promise<StartggStatusResponse> {
    const rows = await this.prisma.tournament.findMany({
      where: { source: "STARTGG" },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 50,
      select: {
        id: true,
        name: true,
        sourceSlug: true,
        sync: {
          select: {
            status: true,
            consecutiveFailures: true,
            lastSuccessAt: true,
            nextRunAt: true,
            lastErrorCode: true,
            circuitOpenedAt: true,
          },
        },
      },
    });
    const imports = rows.map((t): StartggImport => {
      const status = syncStatus(t.sync);
      const code = t.sync?.lastErrorCode as keyof typeof SYNC_ERROR_MESSAGES | null | undefined;
      return {
        tournamentId: t.id,
        name: t.name,
        sourceUrl:
          sourceAttribution("startgg", t.sourceSlug, this.connectors ?? null).sourceUrl ?? "",
        syncStatus: status,
        lastSyncAt: iso(t.sync?.lastSuccessAt ?? null),
        nextSyncAt: iso(t.sync?.nextRunAt ?? null),
        error:
          status === "error"
            ? (code && SYNC_ERROR_MESSAGES[code]) || "Dernière synchronisation en échec."
            : null,
      };
    });
    const connector = this.connectors?.list().find((c) => c.id === "startgg");
    const startgg = connector instanceof StartggConnector ? connector : null;
    return {
      // Sans jeton, la recherche et l'import répondent 503 : le connecteur ne « répond » pas
      available: !!startgg?.isConfigured() && !rows.some((t) => t.sync?.circuitOpenedAt),
      configured: !!startgg?.isConfigured(),
      checkedAt: (this.clock?.now() ?? new Date()).toISOString(),
      rateLimit: await this.startggQuota(startgg),
      imports,
    };
  }

  private async startggQuota(
    connector: StartggConnector | null,
  ): Promise<StartggStatusResponse["rateLimit"]> {
    if (!connector) return null;
    const usage = await connector.quota().catch(() => null);
    return usage && { ...usage, resetsAt: new Date(usage.resetsAt).toISOString() };
  }
}
