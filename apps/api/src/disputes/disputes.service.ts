/**
 * Litiges (#44) : déclaration écrite et liens de chaque camp, lecture réservée aux camps et aux
 * administrateurs, files de l'administrateur et décision.
 *
 * La décision passe par les chemins existants, dans UNE transaction avec la clôture du litige :
 * - ACCEPT_DECLARATION et SET_RESULT : `MatchesService.recordResult` (saisie de #35), événement
 *   ENTERED avec la référence du litige ;
 * - FORFEIT : `ForfeitsService.forfeitIn` (forfait de #45), même référence ;
 * - REPLAY : déclarations archivées, le match reste lancé et se redéclare.
 */
import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { ForfeitsRepository, type ForfeitsTransaction } from "../forfeits/forfeits.repository";
import { ForfeitsService } from "../forfeits/forfeits.service";
import { ConcurrentWriteError } from "../matches/matches.repository";
import { MatchesService } from "../matches/matches.service";
import { toJson } from "../matches/stage-recompute.service";
import { DISPUTES_CONFIG, type DisputesConfig } from "./disputes.config";
import {
  assertDeclarable,
  conflict,
  declarationView,
  disputeNotFound,
  evidenceView,
  forbidden,
  lockMatch,
  MESSAGES,
  sideOf,
  statementView,
  type DeclarationView,
  type EvidenceView,
  type MatchContext,
  type StatementView,
} from "./disputes.common";
import type { LinkInput, ResolveInput, StatementInput } from "./disputes.schemas";
import {
  DisputesStore,
  isUniqueViolation,
  type DisputeDecisionName,
  type DisputeStatusName,
  type StoredDispute,
} from "./disputes.store";

export interface DisputeView {
  id: string;
  matchId: string;
  stageId: string;
  tournamentId: string;
  status: DisputeStatusName;
  trigger: StoredDispute["trigger"];
  openedAt: string;
  /** Différences entre les déclarations, champ par champ. */
  differences: StoredDispute["differences"];
  /** Camps du litige (équipes du match). */
  teamIds: string[];
  /** Camp de l'utilisateur ; null pour un administrateur. */
  myTeamId: string | null;
  declarations: DeclarationView[];
  statements: StatementView[];
  evidence: EvidenceView[];
  decision: DisputeDecisionName | null;
  decidedTeamId: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  resultEventId: string | null;
  /** Décision : l'appel ne changeait rien (même décision déjà enregistrée). */
  alreadyApplied?: boolean;
}

export interface DisputeQueueItem {
  id: string;
  matchId: string;
  stageId: string;
  status: DisputeStatusName;
  trigger: StoredDispute["trigger"];
  openedAt: string;
  /** Depuis combien de temps le litige est ouvert (ou l'est resté), en secondes. */
  ageSeconds: number;
  differenceCount: number;
  decision: DisputeDecisionName | null;
  resolvedAt: string | null;
}

export interface PendingConfirmation {
  matchId: string;
  stageId: string;
  declaredTeamIds: string[];
  /** Camps qui n'ont encore ni déclaré ni confirmé. */
  waitingTeamIds: string[];
  /** Première déclaration en attente. */
  since: string;
  waitingSeconds: number;
}

/** Litige et son match, verrouillés. */
interface DisputeContext extends MatchContext {
  dispute: StoredDispute;
}

const tournamentNotFound = () => new NotFoundException("Tournoi introuvable.");

@Injectable()
export class DisputesService {
  constructor(
    private readonly repo: ForfeitsRepository,
    private readonly store: DisputesStore,
    private readonly matches: MatchesService,
    private readonly forfeits: ForfeitsService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(DISPUTES_CONFIG) private readonly config: DisputesConfig,
  ) {}

  /** GET /disputes/:id : camps du litige et administrateurs ; 404 pour les autres. */
  get(disputeId: string, user: AuthUser): Promise<DisputeView> {
    return this.repo.transaction(async (tx) => {
      const ctx = await this.lockDispute(tx, disputeId);
      const myTeamId = await this.readerSide(ctx, user);
      return this.view(ctx, myTeamId);
    });
  }

  /** POST /disputes/:id/statements : une déclaration écrite par camp, tant que le litige est ouvert. */
  addStatement(disputeId: string, input: StatementInput, user: AuthUser): Promise<DisputeView> {
    return this.write(async (tx) => {
      const ctx = await this.lockDispute(tx, disputeId);
      const teamId = await this.writerSide(ctx, user);
      const existing = await ctx.scope.statements(disputeId);
      if (existing.some((s) => s.teamId === teamId)) {
        throw conflict(
          "statement_exists",
          "Ton équipe a déjà sa déclaration écrite dans ce litige (une seule par camp).",
        );
      }
      const statement = await ctx.scope.createStatement({
        disputeId,
        teamId,
        authorId: user.id,
        text: input.text,
        createdAt: this.clock.now(),
      });
      await this.audit.record(
        {
          actorId: user.id,
          action: "dispute.statement.added",
          target: `dispute:${disputeId}`,
          after: { matchId: ctx.match.id, teamId, statementId: statement.id },
        },
        tx.db,
      );
      return this.view(ctx, teamId);
    });
  }

  /** POST /disputes/:id/evidence-links : lien https, jamais suivi par le serveur. */
  addLink(disputeId: string, input: LinkInput, user: AuthUser): Promise<DisputeView> {
    return this.write(async (tx) => {
      const ctx = await this.lockDispute(tx, disputeId);
      const teamId = await this.writerSide(ctx, user);
      const links = (await ctx.scope.evidence(disputeId)).filter(
        (e) => e.teamId === teamId && e.kind === "link",
      );
      if (links.length >= this.config.maxLinksPerTeam) {
        throw conflict(
          "too_many_links",
          `Ton équipe a déjà ${this.config.maxLinksPerTeam} lien(s) dans ce litige (maximum).`,
        );
      }
      const evidence = await ctx.scope.createEvidence({
        kind: "link",
        disputeId,
        teamId,
        uploadedById: user.id,
        url: input.url,
        createdAt: this.clock.now(),
      });
      await this.audit.record(
        {
          actorId: user.id,
          action: "dispute.evidence.added",
          target: `dispute:${disputeId}`,
          after: { matchId: ctx.match.id, teamId, evidenceId: evidence.id, kind: "link" },
        },
        tx.db,
      );
      return this.view(ctx, teamId);
    });
  }

  /** GET /tournaments/:id/disputes : file de l'administrateur, filtrable par statut. */
  queue(tournamentId: string, status: DisputeStatusName | null): Promise<DisputeQueueItem[]> {
    return this.repo.transaction(async (tx) => {
      if (!(await tx.tournament(tournamentId))) throw tournamentNotFound();
      const scope = this.scopeOf(tx);
      const now = this.clock.now().getTime();
      return (await scope.disputesOfTournament(tournamentId, status)).map((d) => ({
        id: d.id,
        matchId: d.matchId,
        stageId: d.stageId,
        status: d.status,
        trigger: d.trigger,
        openedAt: d.openedAt.toISOString(),
        ageSeconds: Math.max(
          0,
          Math.floor(((d.resolvedAt?.getTime() ?? now) - d.openedAt.getTime()) / 1000),
        ),
        differenceCount: d.differences.length,
        decision: d.decision,
        resolvedAt: d.resolvedAt?.toISOString() ?? null,
      }));
    });
  }

  /** GET /tournaments/:id/result-declarations/pending : matchs en attente de confirmation. */
  pending(tournamentId: string): Promise<PendingConfirmation[]> {
    return this.repo.transaction(async (tx) => {
      if (!(await tx.tournament(tournamentId))) throw tournamentNotFound();
      const scope = this.scopeOf(tx);
      // Une déclaration liée à un litige est dans la file des litiges, pas ici
      const active = (await scope.activeDeclarationsOfTournament(tournamentId)).filter(
        (d) => d.disputeId === null,
      );
      const byMatch = new Map<string, typeof active>();
      for (const d of active) byMatch.set(d.matchId, [...(byMatch.get(d.matchId) ?? []), d]);
      const now = this.clock.now().getTime();
      const out: PendingConfirmation[] = [];
      const stages = new Map<string, Awaited<ReturnType<typeof tx.matches.loadStage>>>();
      for (const [matchId, declarations] of byMatch) {
        const stageId = declarations[0]!.stageId;
        if (!stages.has(stageId)) stages.set(stageId, await tx.matches.loadStage(stageId));
        const match = stages.get(stageId)?.matches.find((m) => m.id === matchId);
        const sides = (match?.slots ?? []).flatMap((s) =>
          s.participantId ? [s.participantId] : [],
        );
        const declared = [...new Set(declarations.map((d) => d.teamId))].sort();
        const since = declarations[0]!.createdAt;
        out.push({
          matchId,
          stageId,
          declaredTeamIds: declared,
          waitingTeamIds: sides.filter((s) => !declared.includes(s)).sort(),
          since: since.toISOString(),
          waitingSeconds: Math.max(0, Math.floor((now - since.getTime()) / 1000)),
        });
      }
      return out.sort(
        (a, b) => a.since.localeCompare(b.since) || a.matchId.localeCompare(b.matchId),
      );
    });
  }

  /** POST /disputes/:id/resolve : décision de l'administrateur, auditée. */
  resolve(disputeId: string, input: ResolveInput, admin: AuthUser): Promise<DisputeView> {
    return this.write(async (tx) => {
      const ctx = await this.lockDispute(tx, disputeId);
      const { dispute, scope, match } = ctx;
      if (dispute.status !== "open") {
        if (dispute.status === "resolved" && this.sameDecision(dispute, input)) {
          return { ...(await this.view(ctx, null)), alreadyApplied: true };
        }
        throw conflict("dispute_closed", MESSAGES.disputeClosed);
      }
      const now = this.clock.now();
      const active = await scope.declarations(match.id, ["active"]);
      const decidedTeamId =
        input.decision === "ACCEPT_DECLARATION"
          ? input.teamId
          : input.decision === "FORFEIT"
            ? (input.forfeitingTeamId ?? null)
            : null;

      let games: { scores: [number, number]; stats: Record<string, string | number> }[] | null =
        null;
      if (input.decision === "ACCEPT_DECLARATION") {
        if (!ctx.sides.includes(input.teamId)) {
          throw conflict("unknown_team", "Cette équipe ne joue pas ce match.");
        }
        const accepted = active.find((d) => d.teamId === input.teamId);
        if (!accepted) {
          throw conflict(
            "no_declaration",
            "Cette équipe n'a pas de déclaration dans ce litige : utilise SET_RESULT.",
          );
        }
        games = accepted.payload.games;
      } else if (input.decision === "SET_RESULT") {
        games = input.games;
      }
      if (input.decision === "FORFEIT" && decidedTeamId && !ctx.sides.includes(decidedTeamId)) {
        throw conflict("unknown_team", "Cette équipe ne joue pas ce match.");
      }
      const sides = input.decision === "REPLAY" ? null : assertDeclarable(ctx);

      // 1. Clôture du litige et des déclarations AVANT d'écrire le résultat : le recalcul ne les
      //    voit plus « en cours » et ne les clôt pas comme remplacées
      if (
        !(await scope.closeDispute(disputeId, {
          status: "resolved",
          decision: input.decision,
          decidedTeamId,
          resolvedById: admin.id,
          resolvedAt: now,
          resolutionNote: input.note,
        }))
      ) {
        throw conflict("dispute_closed", MESSAGES.disputeClosed);
      }
      await scope.closeDeclarations(
        active.map((d) => d.id),
        input.decision === "REPLAY" ? "archived" : "superseded",
        now,
      );
      await scope.setEvidenceExpiry(disputeId, new Date(now.getTime() + this.config.retentionMs));

      // 2. Le résultat, par le chemin existant (même transaction)
      let resultEventId: string | null = null;
      if (games && sides) {
        const out = await this.matches.recordResult(tx.matches, {
          stage: ctx.stage,
          match,
          format: ctx.format,
          participants: sides,
          games: games.map((g) => ({ scores: [g.scores[0], g.scores[1]], stats: { ...g.stats } })),
          actorId: admin.id,
          type: "ENTERED",
          now,
          references: { disputeId },
        });
        resultEventId = out.eventId;
      } else if (input.decision === "FORFEIT") {
        const out = await this.forfeits.forfeitIn(
          tx,
          match.id,
          {
            ...(input.both ? { both: true } : { forfeitingTeamId: input.forfeitingTeamId! }),
            // La note reste dans le litige : jamais recopiée dans l'historique des résultats
            reason: undefined,
            confirmInvalidation: false,
          },
          admin,
          { disputeId },
        );
        resultEventId = out.eventId;
      }
      if (resultEventId) await scope.setDisputeResultEvent(disputeId, resultEventId);

      // 3. Journal d'audit : décision et identifiants, jamais la note
      await this.audit.record(
        {
          actorId: admin.id,
          action: "dispute.resolved",
          target: `dispute:${disputeId}`,
          before: { status: "open" },
          after: toJson({
            tournamentId: ctx.stage.tournament.id,
            matchId: match.id,
            decision: input.decision,
            decidedTeamId,
            resultEventId,
            closedDeclarationIds: active.map((d) => d.id),
          }),
        },
        tx.db,
      );
      const reread = await scope.dispute(disputeId);
      return this.view({ ...ctx, dispute: reread! }, null);
    });
  }

  // --- Interne ------------------------------------------------------------------------------

  private sameDecision(dispute: StoredDispute, input: ResolveInput): boolean {
    if (dispute.decision !== input.decision) return false;
    if (input.decision === "ACCEPT_DECLARATION") return dispute.decidedTeamId === input.teamId;
    if (input.decision === "FORFEIT") {
      return dispute.decidedTeamId === (input.forfeitingTeamId ?? null);
    }
    return true;
  }

  private scopeOf(tx: ForfeitsTransaction) {
    const scope = this.store.scope(tx.matches);
    if (!scope) throw new Error("Stockage des litiges indisponible dans cette transaction.");
    return scope;
  }

  /** Verrouille l'étape du match du litige, puis relit le litige. 404 s'il n'existe pas. */
  async lockDispute(tx: ForfeitsTransaction, disputeId: string): Promise<DisputeContext> {
    const first = await this.scopeOf(tx).dispute(disputeId);
    if (!first) throw disputeNotFound();
    const ctx = await lockMatch(tx, this.store, first.matchId);
    const dispute = await ctx.scope.dispute(disputeId);
    if (!dispute) throw disputeNotFound();
    return { ...ctx, dispute };
  }

  /** Lecteur : administrateur, ou membre d'une équipe du match ; 404 pour tout autre. */
  async readerSide(ctx: DisputeContext, user: AuthUser): Promise<string | null> {
    const teamId = await sideOf(ctx, user);
    if (teamId) return teamId;
    if (user.role === "admin") return null;
    throw disputeNotFound();
  }

  /** Auteur d'un ajout : capitaine d'un camp, litige ouvert. */
  async writerSide(ctx: DisputeContext, user: AuthUser): Promise<string> {
    const teamId = await sideOf(ctx, user);
    if (!teamId) {
      // Un étranger au litige ne sait même pas qu'il existe ; un administrateur ne s'exprime pas
      // au nom d'un camp
      if (user.role === "admin") throw forbidden("not_a_side", MESSAGES.notSide);
      throw disputeNotFound();
    }
    const captains = await ctx.scope.captains([teamId]);
    if (captains.get(teamId) !== user.id) throw forbidden("not_captain", MESSAGES.notCaptain);
    if (ctx.dispute.status !== "open") throw conflict("dispute_closed", MESSAGES.disputeClosed);
    return teamId;
  }

  async view(ctx: DisputeContext, myTeamId: string | null): Promise<DisputeView> {
    const { dispute, scope } = ctx;
    const declarations = (await scope.declarations(dispute.matchId)).filter(
      (d) => d.disputeId === dispute.id,
    );
    return {
      id: dispute.id,
      matchId: dispute.matchId,
      stageId: ctx.stage.id,
      tournamentId: ctx.stage.tournament.id,
      status: dispute.status,
      trigger: dispute.trigger,
      openedAt: dispute.openedAt.toISOString(),
      differences: dispute.differences,
      teamIds: ctx.sides,
      myTeamId,
      declarations: declarations.map((d) =>
        declarationView(d, ctx.sides, ctx.match.bestOf, myTeamId),
      ),
      statements: (await scope.statements(dispute.id)).map(statementView),
      evidence: (await scope.evidence(dispute.id)).map(evidenceView),
      decision: dispute.decision,
      decidedTeamId: dispute.decidedTeamId,
      resolvedAt: dispute.resolvedAt?.toISOString() ?? null,
      resolutionNote: dispute.resolutionNote,
      resultEventId: dispute.resultEventId,
    };
  }

  private async write<T>(fn: (tx: ForfeitsTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.repo.transaction(fn);
    } catch (error) {
      if (error instanceof ConcurrentWriteError || isUniqueViolation(error)) {
        throw conflict(
          "concurrent_write",
          "Ce litige vient d'être modifié par ailleurs : recharge-le et réessaie.",
        );
      }
      throw error;
    }
  }
}
