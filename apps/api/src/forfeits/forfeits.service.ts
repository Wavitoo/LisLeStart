import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  compareResultEvents,
  replayResultEvents,
  type DisqualificationPolicy,
  type DisqualificationScope,
  type ResultPayload,
} from "@lislestart/engine";
import type { AuthUser } from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import {
  forfeitGamesWon,
  forfeitScoreOf,
  invalidations,
  isEliminationFormat,
  matchKey,
  type EliminationFormat,
  type InvalidationImpact,
} from "../matches/bracket";
import {
  ConcurrentWriteError,
  type StageSnapshot,
  type StageTeam,
  type StoredMatch,
  type StoredResultEvent,
  type StoredTeamEvent,
} from "../matches/matches.repository";
import {
  latenessOf,
  toView,
  withLateness,
  type LateMarkerView,
  type MatchView,
} from "../matches/matches.service";
import {
  engineCall,
  nextEventDate,
  resolveStageHistory,
  StageRecomputeService,
  toJson,
} from "../matches/stage-recompute.service";
import { resultsFingerprint, stageRanking } from "../qualification/source-ranking";
import { generationOf, readQualification } from "../qualification/stage-settings";
import { ForfeitsRepository, type ForfeitsTransaction } from "./forfeits.repository";
import type {
  DisqualificationPreviewInput,
  DisqualifyInput,
  ForfeitInput,
  LateInput,
  ReinstateInput,
} from "./forfeits.schemas";

/** Phase suivante déjà générée devenue périmée (#43) : jamais modifiée automatiquement. */
export interface StaleStageView {
  stageId: string;
  bracketPredictions: number;
}

export interface ForfeitView {
  match: MatchView;
  changed: MatchView[];
  invalidated: InvalidationImpact[];
  rescoredPredictions: number;
  rescoredBracketPredictions: number;
  staleStages: StaleStageView[];
  alreadyApplied: boolean;
  warnings: string[];
}

export interface StandingChange {
  teamId: string;
  group: string;
  before: number | null;
  after: number | null;
}

/** Effet d'une disqualification (ou d'une réintégration) sur une phase. */
export interface StageImpact {
  stageId: string;
  format: StageSnapshot["format"];
  affectedMatches: string[];
  /** Disqualification : matchs gagnés d'office ; réintégration : matchs qui ne le sont plus. */
  walkovers: string[];
  /** Matchs joués dont le résultat est annulé (politique ANNULER). */
  voidedResults: string[];
  invalidated: InvalidationImpact[];
  standingChanges: StandingChange[];
  matchPredictions: number;
  bracketPredictions: number;
}

export interface DisqualificationPreview {
  tournamentId: string;
  teamId: string;
  scope: DisqualificationScope;
  stageId: string | null;
  policy: DisqualificationPolicy;
  stages: StageImpact[];
  staleStages: StaleStageView[];
  requiresConfirmation: boolean;
  warnings: string[];
}

export interface DisqualificationView {
  tournamentId: string;
  teamId: string;
  scope: DisqualificationScope;
  stageId: string | null;
  policy: DisqualificationPolicy | null;
  eventId: string | null;
  alreadyApplied: boolean;
  stages: StageImpact[];
  staleStages: StaleStageView[];
  warnings: string[];
}

export interface LateView {
  match: MatchView;
  marker: LateMarkerView;
}

const matchNotFound = () => new NotFoundException("Match introuvable.");
const conflict = (code: string, message: string, extra: object = {}) =>
  new ConflictException({ statusCode: 409, code, message, ...extra });
const badRequest = (errors: FieldError[]) =>
  new BadRequestException({ statusCode: 400, message: "Certains champs sont invalides.", errors });

const IMPORTED =
  "Ce tournoi est importé, en lecture seule : la source fournit déjà forfaits et disqualifications.";

const FORFEIT_POINTS =
  "Forfait : les pronostics du bon vainqueur gagnent les points du tour, jamais le bonus de " +
  "score exact.";

/** Rejoue les événements d'une équipe pour une portée : dernier DISQUALIFIED ou REINSTATED. */
function scopeState(
  events: readonly StoredTeamEvent[],
  teamId: string,
  stageId: string | null,
): StoredTeamEvent | null {
  const own = events
    .filter(
      (e) =>
        e.teamId === teamId &&
        e.stageId === stageId &&
        (e.type === "DISQUALIFIED" || e.type === "REINSTATED"),
    )
    .map((e) => ({ ...e, occurredAt: e.createdAt }))
    .sort(compareResultEvents);
  return own.at(-1) ?? null;
}

const participates = (stage: StageSnapshot, teamId: string) =>
  stage.matches.some((m) => m.slots.some((s) => s.participantId === teamId));

/** Résultats en vigueur d'une étape, par match. */
const effectiveByMatch = (stage: StageSnapshot) =>
  new Map(
    replayResultEvents(
      stage.events.map((e) => ({ ...e, occurredAt: e.createdAt })),
      { matchIds: stage.matches.map((m) => m.id) },
    ).effective.map((r) => [r.matchId, r.event]),
  );

/**
 * Forfaits, disqualifications et retards (#45), réservés aux administrateurs. Chaque écriture
 * ajoute un événement (ResultEvent ou CompetitionEvent, en ajout seul), puis recalcule les phases
 * concernées par `StageRecomputeService`, l'unique chemin d'écriture de l'état dérivé (ADR 0005),
 * dans une seule transaction avec le journal d'audit.
 */
@Injectable()
export class ForfeitsService {
  constructor(
    private readonly repo: ForfeitsRepository,
    private readonly recomputer: StageRecomputeService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** POST /matches/:id/forfeit */
  async forfeit(matchId: string, input: ForfeitInput, actor: AuthUser): Promise<ForfeitView> {
    return this.write(async (tx) => {
      const { eventId, ...view } = await this.forfeitIn(tx, matchId, input, actor);
      void eventId; // interne : la réponse de #45 reste inchangée
      return view;
    });
  }

  /**
   * Forfait dans une transaction déjà ouverte : le chemin de POST /matches/:id/forfeit, réutilisé
   * par la décision FORFEIT sur un litige (#44) et par l'import de fichier (#47), qui ajoutent la
   * référence du litige ou du lot au payload.
   * `eventId` : événement écrit, null si le forfait était déjà appliqué.
   */
  async forfeitIn(
    tx: ForfeitsTransaction,
    matchId: string,
    input: ForfeitInput,
    actor: Pick<AuthUser, "id">,
    references?: { disputeId: string } | { importBatchId: string },
  ): Promise<ForfeitView & { eventId: string | null }> {
    const stageId = await tx.stageIdOfMatch(matchId);
    if (!stageId || !(await tx.matches.lockStage(stageId))) throw matchNotFound();
    const stage = await tx.matches.loadStage(stageId);
    const match = stage?.matches.find((m) => m.id === matchId);
    if (!stage || !match) throw matchNotFound();
    if (stage.tournament.readOnly || stage.tournament.source !== "internal") {
      throw conflict("tournoi_importe", IMPORTED);
    }
    const format = this.eliminationFormat(stage);

    const current = resolveStageHistory(stage, format);
    const engine = current.resolved.matches.get(matchKey(match));
    if (!engine || engine.isBye || engine.state === "bye" || engine.state === "skipped") {
      throw conflict("match_non_joue", "Ce match ne se joue pas (exempt ou reset inutile).");
    }
    if (match.status === "disputed") {
      throw conflict(
        "match_en_litige",
        "Ce match est en litige : l'administrateur doit d'abord le trancher.",
      );
    }
    const [a, b] = engine.slots.map((s) => s.participantId);
    if (!a || !b) {
      throw conflict(
        "emplacement_vide",
        "Ce match attend encore un participant : le forfait se déclare quand les deux équipes sont connues.",
      );
    }
    if (input.forfeitingTeamId !== undefined && ![a, b].includes(input.forfeitingTeamId)) {
      throw badRequest([
        { field: "forfeitingTeamId", message: "Cette équipe ne joue pas ce match." },
      ]);
    }
    const previous = current.applied.get(match.id);
    if (!previous && engine.state === "done" && engine.outcome) {
      throw conflict(
        "deja_gagne_d_office",
        "Ce match est déjà gagné d'office (équipe disqualifiée ou emplacement vide) : réintègre l'équipe pour le rejouer.",
      );
    }

    const both = input.both === true;
    const outcome = both ? "double_forfeit" : "forfeit";
    const same =
      previous?.payload.outcome === outcome &&
      (both || previous.payload.forfeitingId === input.forfeitingTeamId);
    if (same) {
      const resolved = current.resolved;
      return {
        eventId: null,
        match: withLateness(toView(match, resolved), stage),
        changed: [],
        invalidated: [],
        rescoredPredictions: 0,
        rescoredBracketPredictions: 0,
        staleStages: [],
        alreadyApplied: true,
        warnings: [],
      };
    }

    const forfeitingId = both ? null : input.forfeitingTeamId!;
    const winnerId = forfeitingId === null ? null : forfeitingId === a ? b : a;
    const winnerSlot = winnerId === null ? null : winnerId === a ? 0 : 1;
    const payload: ResultPayload = {
      outcome,
      ...(forfeitingId ? { forfeitingId } : {}),
      winnerId,
      participants: [a, b],
      gamesWon: forfeitGamesWon(match.bestOf, winnerSlot, forfeitScoreOf(stage.settings)),
      games: [],
      ...(input.reason ? { reason: input.reason } : {}),
      ...references,
    };
    const type = previous ? "CORRECTED" : "ENTERED";
    const createdAt = nextEventDate(stage.events, this.clock.now());

    // Simulation : l'historique plus le forfait, sans rien écrire (mécanisme de #49)
    const candidate: StoredResultEvent = {
      id: "forfait-en-attente",
      matchId: match.id,
      type,
      source: "INTERNAL",
      actorId: actor.id,
      createdAt,
      payload,
    };
    const simulated = resolveStageHistory(stage, format, [candidate]);
    const impacts = invalidations(stage.matches, simulated).filter((i) => i.matchId !== match.id);
    if (impacts.length > 0 && !input.confirmInvalidation) {
      throw conflict(
        "invalidation_required",
        `Ce forfait invalide ${impacts.length} résultat(s) en aval. Renvoie la requête avec ` +
          "confirmInvalidation: true pour les remettre à zéro.",
        { impacts },
      );
    }

    const eventId = await tx.matches.createResultEvent({
      matchId: match.id,
      actorId: actor.id,
      type,
      source: "INTERNAL",
      createdAt,
      payload: toJson(payload),
    });
    const out = await this.recomputer.recompute(tx.matches, stageId, format, {
      actorId: actor.id,
      eventId,
    });
    const saved = out.stage.matches.find((m) => m.id === match.id)!;
    const staleStages = await this.staleStages(tx, [out.stage]);

    await this.audit.record(
      {
        actorId: actor.id,
        action: "match.forfeit",
        target: `match:${match.id}`,
        before: toJson({
          status: match.status,
          eventId: previous?.id ?? null,
          winnerId: previous?.payload.winnerId ?? null,
        }),
        after: toJson({
          tournamentId: stage.tournament.id,
          stageId,
          eventId,
          outcome,
          forfeitingTeamId: forfeitingId,
          winnerId,
          status: saved.status,
          invalidated: out.invalidated.map((i) => i.matchId),
          ...references,
        }),
      },
      tx.db,
    );

    const resolved = out.resolution.resolved;
    return {
      eventId,
      match: withLateness(toView(saved, resolved), out.stage),
      changed: out.stage.matches
        .filter((m) => out.changed.has(m.id))
        .map((m) => toView(m, resolved)),
      invalidated: out.invalidated,
      rescoredPredictions: out.rescoredPredictions,
      rescoredBracketPredictions: out.rescoredBracketPredictions,
      staleStages,
      alreadyApplied: false,
      warnings: [FORFEIT_POINTS, ...staleWarnings(staleStages)],
    };
  }

  /** GET /tournaments/:id/teams/:teamId/disqualification-preview — aucune écriture. */
  async preview(
    tournamentId: string,
    teamId: string,
    query: DisqualificationPreviewInput,
  ): Promise<DisqualificationPreview> {
    return this.repo.transaction(async (tx) => {
      const ctx = await this.context(tx, tournamentId, teamId, query.scope, query.stageId, false);
      this.assertPolicy(ctx.affected, query.policy);
      const candidate = this.teamEvent(ctx, teamId, "DISQUALIFIED", { policy: query.policy });
      const stages = await this.simulate(tx, ctx, teamId, candidate);
      const staleStages = await this.staleStages(tx, stages.simulated);
      const requiresConfirmation = stages.impacts.some(
        (s) => s.invalidated.length > 0 || s.voidedResults.length > 0,
      );
      return {
        tournamentId,
        teamId,
        scope: query.scope,
        stageId: query.stageId ?? null,
        policy: query.policy,
        stages: stages.impacts,
        staleStages,
        requiresConfirmation,
        warnings: [...disqualificationWarnings(stages.impacts), ...staleWarnings(staleStages)],
      };
    });
  }

  /** POST /tournaments/:id/teams/:teamId/disqualify */
  async disqualify(
    tournamentId: string,
    teamId: string,
    input: DisqualifyInput,
    actor: AuthUser,
  ): Promise<DisqualificationView> {
    return this.write(async (tx) => {
      const ctx = await this.context(tx, tournamentId, teamId, input.scope, input.stageId, true);
      this.assertPolicy(ctx.affected, input.policy);
      const last = scopeState(ctx.teamEvents, teamId, input.stageId ?? null);
      const lastPolicy = (last?.payload as { policy?: unknown } | undefined)?.policy;
      if (last?.type === "DISQUALIFIED" && lastPolicy === input.policy) {
        return this.unchanged(tournamentId, teamId, input, input.policy);
      }
      const candidate = this.teamEvent(ctx, teamId, "DISQUALIFIED", {
        policy: input.policy,
        reason: input.reason,
      });
      return this.apply(tx, ctx, teamId, input, candidate, actor, "team.disqualified");
    });
  }

  /** POST /tournaments/:id/teams/:teamId/reinstate */
  async reinstate(
    tournamentId: string,
    teamId: string,
    input: ReinstateInput,
    actor: AuthUser,
  ): Promise<DisqualificationView> {
    return this.write(async (tx) => {
      const ctx = await this.context(tx, tournamentId, teamId, input.scope, input.stageId, true);
      const last = scopeState(ctx.teamEvents, teamId, input.stageId ?? null);
      if (last?.type === "REINSTATED") return this.unchanged(tournamentId, teamId, input, null);
      if (last?.type !== "DISQUALIFIED") {
        throw conflict(
          "non_disqualifiee",
          "Cette équipe n'est pas disqualifiée pour cette portée : rien à réintégrer.",
        );
      }
      const candidate = this.teamEvent(ctx, teamId, "REINSTATED", {
        ...(input.reason ? { reason: input.reason } : {}),
      });
      return this.apply(tx, ctx, teamId, input, candidate, actor, "team.reinstated");
    });
  }

  /** POST /matches/:id/late — marqueur informatif, aucun effet sur le résultat. */
  async late(matchId: string, input: LateInput, actor: AuthUser): Promise<LateView> {
    return this.write(async (tx) => {
      const stageId = await tx.stageIdOfMatch(matchId);
      if (!stageId || !(await tx.matches.lockStage(stageId))) throw matchNotFound();
      const stage = await tx.matches.loadStage(stageId);
      const match = stage?.matches.find((m) => m.id === matchId);
      if (!stage || !match) throw matchNotFound();
      if (stage.tournament.readOnly || stage.tournament.source !== "internal") {
        throw conflict("tournoi_importe", IMPORTED);
      }
      if (match.status === "done" || match.status === "forfeit") {
        throw conflict(
          "match_termine",
          "Ce match est déjà terminé : un retard ne peut plus être signalé.",
        );
      }
      if (!match.slots.some((s) => s.participantId === input.teamId)) {
        throw badRequest([{ field: "teamId", message: "Cette équipe ne joue pas ce match." }]);
      }
      const event = await tx.createTeamEvent({
        tournamentId: stage.tournament.id,
        stageId,
        teamId: input.teamId,
        matchId,
        type: "LATE",
        actorId: actor.id,
        createdAt: this.nextTeamEventDate(stage),
        payload: toJson({
          ...(input.note ? { note: input.note } : {}),
          ...(input.expectedDelayMinutes
            ? { expectedDelayMinutes: input.expectedDelayMinutes }
            : {}),
        }),
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: "match.late",
          target: `match:${matchId}`,
          after: toJson({
            tournamentId: stage.tournament.id,
            stageId,
            teamId: input.teamId,
            eventId: event.id,
            expectedDelayMinutes: input.expectedDelayMinutes ?? null,
          }),
        },
        tx.db,
      );
      const saved = (await tx.matches.loadStage(stageId))!;
      const view = this.viewOf(saved, match);
      return {
        match: view,
        marker: latenessOf(saved, matchId).find((l) => l.eventId === event.id)!,
      };
    });
  }

  // ---------------------------------------------------------------------------------------------

  /** Écrit l'événement, recalcule les phases à élimination touchées, journalise. */
  private async apply(
    tx: ForfeitsTransaction,
    ctx: Context,
    teamId: string,
    input: {
      scope: DisqualificationScope;
      stageId?: string | undefined;
      confirmInvalidation: boolean;
    },
    candidate: StoredTeamEvent,
    actor: AuthUser,
    action: "team.disqualified" | "team.reinstated",
  ): Promise<DisqualificationView> {
    const { impacts } = await this.simulate(tx, ctx, teamId, candidate);
    const lost = impacts.flatMap((s) => [
      ...s.invalidated.map((i) => i.matchId),
      ...s.voidedResults,
    ]);
    if (lost.length > 0 && !input.confirmInvalidation) {
      throw conflict(
        "invalidation_required",
        `Cette décision invalide ${lost.length} résultat(s) déjà joué(s). Vérifie l'aperçu, puis ` +
          "renvoie la requête avec confirmInvalidation: true.",
        {
          impacts: impacts.flatMap((s) => s.invalidated),
          voidedResults: impacts.flatMap((s) => s.voidedResults),
        },
      );
    }

    const event = await tx.createTeamEvent({
      tournamentId: ctx.tournamentId,
      stageId: candidate.stageId,
      teamId,
      matchId: null,
      type: candidate.type,
      actorId: actor.id,
      createdAt: candidate.createdAt,
      payload: toJson(candidate.payload),
    });

    // Recalcul : seules les phases à élimination ont un état dérivé écrit par l'API (#163)
    const savedStages: StageSnapshot[] = [];
    for (const stage of ctx.affected) {
      if (isEliminationFormat(stage.format)) {
        const out = await this.recomputer.recompute(tx.matches, stage.id, stage.format, {
          actorId: actor.id,
          eventId: null,
        });
        savedStages.push(out.stage);
      } else {
        savedStages.push((await tx.matches.loadStage(stage.id))!);
      }
    }
    const staleStages = await this.staleStages(tx, savedStages);
    const policy =
      candidate.type === "DISQUALIFIED"
        ? (candidate.payload as { policy: DisqualificationPolicy }).policy
        : null;

    await this.audit.record(
      {
        actorId: actor.id,
        action,
        target: `team:${teamId}`,
        after: toJson({
          tournamentId: ctx.tournamentId,
          scope: input.scope,
          stageId: input.stageId ?? null,
          policy,
          eventId: event.id,
          stages: impacts.map((s) => ({
            stageId: s.stageId,
            walkovers: s.walkovers,
            voidedResults: s.voidedResults,
            invalidated: s.invalidated.map((i) => i.matchId),
          })),
          staleStages: staleStages.map((s) => s.stageId),
        }),
      },
      tx.db,
    );

    return {
      tournamentId: ctx.tournamentId,
      teamId,
      scope: input.scope,
      stageId: input.stageId ?? null,
      policy,
      eventId: event.id,
      alreadyApplied: false,
      stages: impacts,
      staleStages,
      warnings: [...disqualificationWarnings(impacts), ...staleWarnings(staleStages)],
    };
  }

  private unchanged(
    tournamentId: string,
    teamId: string,
    input: { scope: DisqualificationScope; stageId?: string | undefined },
    policy: DisqualificationPolicy | null,
  ): DisqualificationView {
    return {
      tournamentId,
      teamId,
      scope: input.scope,
      stageId: input.stageId ?? null,
      policy,
      eventId: null,
      alreadyApplied: true,
      stages: [],
      staleStages: [],
      warnings: [],
    };
  }

  /**
   * Tournoi, équipe et phases concernées, verrouillées (écriture) puis relues. Refus :
   * 404 tournoi, équipe ou phase inconnus ; 409 tournoi importé, aucune phase générée, phase
   * pas encore générée ou sans l'équipe.
   */
  private async context(
    tx: ForfeitsTransaction,
    tournamentId: string,
    teamId: string,
    scope: DisqualificationScope,
    stageId: string | undefined,
    lock: boolean,
  ): Promise<Context> {
    const tournament = await tx.tournament(tournamentId);
    if (!tournament) throw new NotFoundException("Tournoi introuvable.");
    if (tournament.readOnly || tournament.source !== "internal") {
      throw conflict("tournoi_importe", IMPORTED);
    }
    const team = await tx.team(teamId);
    if (!team || team.tournamentId !== tournamentId) {
      throw new NotFoundException("Équipe introuvable dans ce tournoi.");
    }
    const infos = await tx.stagesOf(tournamentId);
    if (scope === "stage" && !infos.some((s) => s.id === stageId)) {
      throw new NotFoundException("Phase introuvable dans ce tournoi.");
    }
    // Verrou de toutes les phases du tournoi, dans un ordre fixe (pas d'interblocage)
    const ids = infos.map((s) => s.id).sort();
    if (lock) for (const id of ids) await tx.matches.lockStage(id);
    const stages: StageSnapshot[] = [];
    for (const info of infos) {
      const snapshot = await tx.matches.loadStage(info.id);
      if (snapshot) stages.push(snapshot);
    }
    const generated = stages.filter((s) => s.matches.length > 0);
    if (generated.length === 0) {
      throw conflict(
        "aucune_phase_generee",
        "Aucune phase n'est encore générée : retire l'équipe avec les inscriptions (#30) ou les " +
          "équipes (#31) plutôt que de la disqualifier.",
      );
    }
    let affected: StageSnapshot[];
    if (scope === "stage") {
      const stage = stages.find((s) => s.id === stageId)!;
      if (stage.matches.length === 0) {
        throw conflict(
          "phase_non_generee",
          "Cette phase n'est pas encore générée : l'équipe n'y figure pas encore.",
        );
      }
      if (!participates(stage, teamId)) {
        throw conflict("equipe_absente", "Cette équipe ne joue pas dans cette phase.");
      }
      affected = [stage];
    } else {
      affected = generated.filter((s) => participates(s, teamId));
    }
    const teamEvents = stages[0]?.teamEvents ?? [];
    const entrants = await tx.matches.teams(tournamentId);
    return { tournamentId, stageId: stageId ?? null, stages, affected, teamEvents, entrants };
  }

  /** ANNULER est refusée dès qu'une phase concernée est à élimination. */
  private assertPolicy(stages: readonly StageSnapshot[], policy: DisqualificationPolicy): void {
    if (policy === "void" && stages.some((s) => isEliminationFormat(s.format))) {
      throw badRequest([
        {
          field: "policy",
          message:
            "La politique ANNULER (void) ne s'applique pas à une phase à élimination : un match " +
            "d'arbre déjà joué ne peut pas être rejoué. Utilise CONSERVER (keep).",
        },
      ]);
    }
  }

  private teamEvent(
    ctx: Context,
    teamId: string,
    type: "DISQUALIFIED" | "REINSTATED",
    payload: Record<string, unknown>,
  ): StoredTeamEvent {
    return {
      id: "evenement-en-attente",
      type,
      teamId,
      stageId: ctx.stageId,
      matchId: null,
      actorId: null,
      createdAt: this.nextTeamEventDate(ctx.stages[0]),
      payload,
    };
  }

  /** Jamais avant le dernier événement d'équipe : l'ordre suit l'ordre de passage sous verrou. */
  private nextTeamEventDate(stage: StageSnapshot | undefined): Date {
    const last = (stage?.teamEvents ?? []).reduce(
      (max, e) => Math.max(max, e.createdAt.getTime()),
      -Infinity,
    );
    return new Date(Math.max(this.clock.now().getTime(), last + 1));
  }

  /** Effet de l'événement candidat sur chaque phase concernée, sans rien écrire. */
  private async simulate(
    tx: ForfeitsTransaction,
    ctx: Context,
    teamId: string,
    candidate: StoredTeamEvent,
  ): Promise<{ impacts: StageImpact[]; simulated: StageSnapshot[] }> {
    const impacts: StageImpact[] = [];
    const simulated: StageSnapshot[] = [];
    const policy =
      candidate.type === "DISQUALIFIED"
        ? (candidate.payload as { policy: DisqualificationPolicy }).policy
        : null;
    for (const stage of ctx.affected) {
      const after: StageSnapshot = {
        ...stage,
        teamEvents: [...(stage.teamEvents ?? []), candidate],
      };
      simulated.push(after);
      const own = stage.matches.filter((m) => m.slots.some((s) => s.participantId === teamId));
      let walkovers: string[] = [];
      let voidedResults: string[] = [];
      let invalidated: InvalidationImpact[] = [];
      if (isEliminationFormat(stage.format)) {
        const before = resolveStageHistory(stage, stage.format);
        const next = resolveStageHistory(after, stage.format);
        const decided = (r: typeof before, m: StoredMatch) => {
          const e = r.resolved.matches.get(matchKey(m));
          return !r.applied.has(m.id) && e?.state === "done" && e.outcome !== undefined;
        };
        walkovers = stage.matches
          .filter((m) => decided(before, m) !== decided(next, m))
          .map((m) => m.id);
        invalidated = invalidations(stage.matches, next);
      } else {
        const results = engineCall(() => effectiveByMatch(stage));
        const played = (m: StoredMatch) =>
          results.has(m.id) || m.games.some((g) => g.ranking && g.ranking.length > 0);
        const duel = (m: StoredMatch) =>
          m.slots.length === 2 && m.slots.every((s) => s.participantId && !s.isBye);
        if (policy === "void") voidedResults = own.filter(played).map((m) => m.id);
        if (policy === "keep")
          walkovers = own.filter((m) => duel(m) && !played(m)).map((m) => m.id);
        if (candidate.type === "REINSTATED") {
          walkovers = own.filter((m) => duel(m) && !played(m)).map((m) => m.id);
        }
      }
      const touched = [
        ...new Set([...walkovers, ...voidedResults, ...invalidated.map((i) => i.matchId)]),
      ];
      const matchPredictions = (await tx.matches.predictionsOf(touched)).length;
      const bracketPredictions = (await tx.matches.bracketPredictionsOf(stage.id)).filter((p) =>
        p.picks.some((pick) => pick.winnerTeamId === teamId),
      ).length;
      impacts.push({
        stageId: stage.id,
        format: stage.format,
        affectedMatches: own.map((m) => m.id),
        walkovers,
        voidedResults,
        invalidated,
        standingChanges: this.standingChanges(stage, after, ctx.entrants),
        matchPredictions,
        bracketPredictions,
      });
    }
    return { impacts, simulated };
  }

  /** Rangs qui changent ; classement impossible (données incohérentes) : aucun changement listé. */
  private standingChanges(
    before: StageSnapshot,
    after: StageSnapshot,
    entrants: readonly StageTeam[],
  ): StandingChange[] {
    const ranks = (stage: StageSnapshot) => {
      try {
        const ranking = stageRanking(stage, entrants);
        return new Map(
          ranking.groups.flatMap((g) =>
            g.rows.map((r) => [r.participantId, { group: g.id, rank: r.rank }] as const),
          ),
        );
      } catch {
        return new Map<string, { group: string; rank: number }>();
      }
    };
    const x = ranks(before);
    const y = ranks(after);
    const ids = [...new Set([...x.keys(), ...y.keys()])].sort();
    return ids.flatMap((teamId) => {
      const b = x.get(teamId)?.rank ?? null;
      const a = y.get(teamId)?.rank ?? null;
      if (a === b) return [];
      return [{ teamId, group: (y.get(teamId) ?? x.get(teamId))!.group, before: b, after: a }];
    });
  }

  /**
   * Phases déjà générées depuis l'une des phases `sources` (#43) dont l'empreinte des résultats
   * ne correspond plus : périmées, jamais modifiées automatiquement.
   */
  private async staleStages(
    tx: ForfeitsTransaction,
    sources: readonly StageSnapshot[],
  ): Promise<StaleStageView[]> {
    if (sources.length === 0) return [];
    const bySource = new Map(sources.map((s) => [s.id, s]));
    const stages = await tx.stagesOf(sources[0]!.tournament.id);
    const out: StaleStageView[] = [];
    for (const target of stages) {
      const q = readQualification(target.settings);
      const generation = generationOf(target.settings);
      const source = q ? bySource.get(q.sourceStageId) : undefined;
      if (!source || !generation?.sourceFingerprint) continue;
      if (generation.sourceFingerprint === resultsFingerprint(source)) continue;
      out.push({
        stageId: target.id,
        bracketPredictions: (await tx.matches.bracketPredictionsOf(target.id)).length,
      });
    }
    return out;
  }

  private eliminationFormat(stage: StageSnapshot): EliminationFormat {
    if (!isEliminationFormat(stage.format)) {
      throw conflict(
        "format_non_pris_en_charge",
        "Poules, ronde suisse et FFA : l'API ne gère pas encore leurs matchs (#163). Le moteur " +
          "applique déjà le forfait ; la saisie arrivera avec ces formats.",
      );
    }
    return stage.format;
  }

  private viewOf(stage: StageSnapshot, match: StoredMatch): MatchView {
    const saved = stage.matches.find((m) => m.id === match.id) ?? match;
    if (isEliminationFormat(stage.format)) {
      return withLateness(toView(saved, resolveStageHistory(stage, stage.format).resolved), stage);
    }
    // Poules, suisse, FFA : pas encore de résolution par l'API (#163), vue sans état moteur
    return withLateness(toView(saved, { championId: null, matches: new Map() }), stage);
  }

  private async write<T>(fn: (tx: ForfeitsTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.repo.transaction(fn);
    } catch (error) {
      if (error instanceof ConcurrentWriteError) {
        throw conflict("ecriture_concurrente", "Modifié en même temps par ailleurs : réessaie.");
      }
      throw error;
    }
  }
}

interface Context {
  tournamentId: string;
  stageId: string | null;
  /** Toutes les phases du tournoi, relues. */
  stages: StageSnapshot[];
  /** Phases générées où la décision s'applique. */
  affected: StageSnapshot[];
  teamEvents: StoredTeamEvent[];
  entrants: StageTeam[];
}

function staleWarnings(stale: readonly StaleStageView[]): string[] {
  return stale.map(
    (s) =>
      `La phase suivante ${s.stageId} est périmée (qualifiés changés) : elle n'est jamais ` +
      `modifiée automatiquement ; ${s.bracketPredictions} pronostic(s) d'arbre la concernent.`,
  );
}

function disqualificationWarnings(impacts: readonly StageImpact[]): string[] {
  const brackets = impacts.reduce((n, s) => n + s.bracketPredictions, 0);
  const matches = impacts.reduce((n, s) => n + s.matchPredictions, 0);
  const out: string[] = [];
  if (brackets > 0) {
    out.push(
      `${brackets} pronostic(s) d'arbre choisissent cette équipe : ils restent enregistrés mais ` +
        "ne rapportent plus rien sur les matchs qu'elle ne joue pas.",
    );
  }
  if (matches > 0) {
    out.push(
      `${matches} pronostic(s) de match sont recalculés : victoire d'office créditée au bon ` +
        "vainqueur (sans bonus de score exact), résultats annulés sans points.",
    );
  }
  return out;
}
