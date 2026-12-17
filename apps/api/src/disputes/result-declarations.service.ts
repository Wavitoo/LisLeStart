/**
 * Déclaration du résultat par les camps et double confirmation (#44).
 *
 * Chaque camp (son capitaine ; le joueur en solo) déclare le résultat d'un match lancé. Le
 * moteur compare les déclarations (`reconcileDeclarations`) :
 * - accord : le résultat est enregistré tout de suite, dans la même transaction, par le chemin
 *   de la saisie de l'administrateur (#35, `MatchesService.recordResult`) : ResultEvent
 *   CONFIRMED avec la référence des déclarations, recalcul de l'étape, points des pronostics ;
 * - conflit : un litige s'ouvre automatiquement avec le détail des différences ;
 * - en attente : rien d'autre. Le silence ne valide jamais rien (pas de confirmation tacite).
 *
 * Toutes les écritures prennent le verrou de l'étape du match : deux camps qui déclarent au
 * même instant passent l'un après l'autre, et l'état final est le même dans les deux ordres.
 */
import { Injectable } from "@nestjs/common";
import { DeclarationError, reconcileDeclarations, type AgreedResult } from "@lislestart/engine";
import type { AuthUser } from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { ForfeitsRepository, type ForfeitsTransaction } from "../forfeits/forfeits.repository";
import { ConcurrentWriteError } from "../matches/matches.repository";
import { MatchesService } from "../matches/matches.service";
import { toJson } from "../matches/stage-recompute.service";
import {
  actingSide,
  assertCanRead,
  assertDeclarable,
  conflict,
  declarationView,
  disputeSummary,
  lockMatch,
  matchNotFound,
  MESSAGES,
  samePayload,
  type DeclarationView,
  type DisputeSummary,
  type MatchContext,
  type PublicDeclarationState,
} from "./disputes.common";
import type { ConfirmInput, ContestInput, DeclareInput } from "./disputes.schemas";
import {
  DisputesStore,
  isUniqueViolation,
  type DeclarationPayload,
  type StoredDeclaration,
  type StoredDispute,
} from "./disputes.store";

export interface DeclarationStateView {
  matchId: string;
  /** none : aucune déclaration en cours ; confirmed : résultat confirmé par tous les camps. */
  state: PublicDeclarationState | "confirmed";
  /** Camp de l'utilisateur ; null pour un administrateur qui ne joue pas le match. */
  myTeamId: string | null;
  /** Historique des déclarations du match, les plus anciennes d'abord. */
  declarations: DeclarationView[];
  /** Litige ouvert, ou le dernier litige clos. */
  dispute: DisputeSummary | null;
  /** Résultat enregistré par la double confirmation (événement CONFIRMED). */
  resultEventId: string | null;
  /** L'appel ne changeait rien (même déclaration, confirmation déjà enregistrée). */
  alreadyApplied: boolean;
}

export interface PublicDeclarationStatus {
  matchId: string;
  state: PublicDeclarationState;
}

const toPayload = (input: DeclareInput["games"]): DeclarationPayload => ({
  kind: "duel",
  games: input.map((g) => ({ scores: [g.scores[0], g.scores[1]], stats: { ...g.stats } })),
});

const agreedGames = (result: AgreedResult) =>
  result.kind === "duel"
    ? result.games.map((g) => ({ scores: g.scores, stats: { ...g.stats } }))
    : [];

@Injectable()
export class ResultDeclarationsService {
  constructor(
    private readonly repo: ForfeitsRepository,
    private readonly store: DisputesStore,
    private readonly matches: MatchesService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** PUT /matches/:id/result-declaration : déclare ou remplace la déclaration de mon camp. */
  declare(matchId: string, input: DeclareInput, user: AuthUser): Promise<DeclarationStateView> {
    return this.write(async (tx) => {
      const ctx = await lockMatch(tx, this.store, matchId);
      const teamId = await actingSide(ctx, user);
      const sides = assertDeclarable(ctx);
      if (await ctx.scope.openDispute(matchId))
        throw conflict("dispute_open", MESSAGES.disputeOpen);
      // Mêmes règles que la saisie de l'administrateur (#35) : statistiques du jeu, issue du BO
      await this.matches.validateResult(tx.matches, ctx.stage, ctx.match, sides, input.games);

      const payload = toPayload(input.games);
      const now = this.clock.now();
      const active = await ctx.scope.declarations(matchId, ["active"]);
      const mine = active.find((d) => d.teamId === teamId);
      if (mine && samePayload(mine.payload, payload)) {
        return this.state(ctx, teamId, { alreadyApplied: true });
      }
      if (mine) await ctx.scope.closeDeclarations([mine.id], "superseded", now);
      const created = await ctx.scope.createDeclaration({
        matchId,
        teamId,
        declaredById: user.id,
        payload,
        createdAt: now,
      });
      await this.audit.record(
        {
          actorId: user.id,
          action: "result.declared",
          target: `match:${matchId}`,
          before: mine ? { declarationId: mine.id } : undefined,
          after: {
            tournamentId: ctx.stage.tournament.id,
            matchId,
            teamId,
            declarationId: created.id,
          },
        },
        tx.db,
      );
      const resultEventId = await this.reconcile(tx, ctx, sides, user, now);
      return this.state(ctx, teamId, { resultEventId });
    });
  }

  /**
   * POST /matches/:id/result-declaration/confirm : je confirme EXACTEMENT la déclaration de
   * l'autre camp (identifiant fourni : une déclaration remplacée entre-temps est refusée).
   */
  confirm(matchId: string, input: ConfirmInput, user: AuthUser): Promise<DeclarationStateView> {
    return this.write(async (tx) => {
      const ctx = await lockMatch(tx, this.store, matchId);
      const teamId = await actingSide(ctx, user);
      const all = await ctx.scope.declarations(matchId);
      const target = all.find((d) => d.id === input.declarationId);
      if (!target)
        throw conflict("declaration_not_found", "Cette déclaration n'existe pas pour ce match.");
      if (target.teamId === teamId) {
        throw conflict(
          "own_declaration",
          "Tu ne confirmes pas ta propre déclaration : c'est l'autre camp qui la confirme.",
        );
      }
      // Idempotent : la confirmation est déjà enregistrée
      if (
        target.status === "confirmed" &&
        all.some((d) => d.teamId === teamId && d.status === "confirmed")
      ) {
        return this.state(ctx, teamId, { alreadyApplied: true });
      }
      if (target.status !== "active") {
        throw conflict(
          "declaration_changed",
          "Cette déclaration a été remplacée ou retirée : relis la déclaration en cours avant de confirmer.",
        );
      }
      const sides = assertDeclarable(ctx);
      if (await ctx.scope.openDispute(matchId))
        throw conflict("dispute_open", MESSAGES.disputeOpen);

      const now = this.clock.now();
      const mine = all.find((d) => d.teamId === teamId && d.status === "active");
      if (mine) await ctx.scope.closeDeclarations([mine.id], "superseded", now);
      await ctx.scope.createDeclaration({
        matchId,
        teamId,
        declaredById: user.id,
        payload: target.payload,
        createdAt: now,
      });
      const resultEventId = await this.reconcile(tx, ctx, sides, user, now);
      return this.state(ctx, teamId, { resultEventId });
    });
  }

  /** POST /matches/:id/result-declaration/contest : je conteste, un litige s'ouvre. */
  contest(matchId: string, input: ContestInput, user: AuthUser): Promise<DeclarationStateView> {
    return this.write(async (tx) => {
      const ctx = await lockMatch(tx, this.store, matchId);
      const teamId = await actingSide(ctx, user);
      const sides = assertDeclarable(ctx);
      if (await ctx.scope.openDispute(matchId))
        throw conflict("dispute_open", MESSAGES.disputeOpen);
      const active = await ctx.scope.declarations(matchId, ["active"]);
      if (!active.some((d) => d.teamId !== teamId)) {
        throw conflict(
          "nothing_to_contest",
          "L'autre camp n'a encore rien déclaré : il n'y a rien à contester.",
        );
      }
      const now = this.clock.now();
      const rec = this.reconcileState(ctx, sides, active);
      const dispute = await this.openDispute(tx, ctx, active, {
        trigger: "contest",
        differences: rec.status === "conflict" ? rec.differences : [],
        user,
        now,
      });
      await this.audit.record(
        {
          actorId: user.id,
          action: "result.contested",
          target: `match:${matchId}`,
          after: { tournamentId: ctx.stage.tournament.id, matchId, teamId, disputeId: dispute.id },
        },
        tx.db,
      );
      if (input.statement) {
        const statement = await ctx.scope.createStatement({
          disputeId: dispute.id,
          teamId,
          authorId: user.id,
          text: input.statement,
          createdAt: now,
        });
        await this.audit.record(
          {
            actorId: user.id,
            action: "dispute.statement.added",
            target: `dispute:${dispute.id}`,
            after: { matchId, teamId, statementId: statement.id },
          },
          tx.db,
        );
      }
      return this.state(ctx, teamId, {});
    });
  }

  /** DELETE /matches/:id/result-declaration : retire ma déclaration tant que rien n'est conclu. */
  withdraw(matchId: string, user: AuthUser): Promise<DeclarationStateView> {
    return this.write(async (tx) => {
      const ctx = await lockMatch(tx, this.store, matchId);
      const teamId = await actingSide(ctx, user);
      if (await ctx.scope.openDispute(matchId))
        throw conflict("dispute_open", MESSAGES.disputeOpen);
      const mine = (await ctx.scope.declarations(matchId, ["active"])).find(
        (d) => d.teamId === teamId,
      );
      if (!mine) {
        throw conflict(
          "no_declaration",
          "Ton équipe n'a aucune déclaration en cours sur ce match.",
        );
      }
      await ctx.scope.closeDeclarations([mine.id], "withdrawn", this.clock.now());
      await this.audit.record(
        {
          actorId: user.id,
          action: "result.declaration.withdrawn",
          target: `match:${matchId}`,
          after: { tournamentId: ctx.stage.tournament.id, matchId, teamId, declarationId: mine.id },
        },
        tx.db,
      );
      return this.state(ctx, teamId, {});
    });
  }

  /** GET /matches/:id/result-declaration : camps du match et administrateurs ; 404 sinon. */
  read(matchId: string, user: AuthUser): Promise<DeclarationStateView> {
    return this.repo.transaction(async (tx) => {
      const ctx = await lockMatch(tx, this.store, matchId);
      const teamId = await assertCanRead(ctx, user, matchNotFound);
      return this.state(ctx, teamId, {});
    });
  }

  /** GET /matches/:id/result-declaration/status : public, sans aucun détail ni score. */
  async publicStatus(matchId: string): Promise<PublicDeclarationStatus> {
    return this.repo.transaction(async (tx) => {
      const stageId = await tx.stageIdOfMatch(matchId);
      if (!stageId) throw matchNotFound();
      const scope = this.store.scope(tx.matches);
      if (!scope) return { matchId, state: "none" };
      if (await scope.openDispute(matchId)) return { matchId, state: "disputed" };
      const active = await scope.declarations(matchId, ["active"]);
      return { matchId, state: active.length > 0 ? "awaiting_confirmation" : "none" };
    });
  }

  // --- Interne ------------------------------------------------------------------------------

  private reconcileState(ctx: MatchContext, sides: [string, string], active: StoredDeclaration[]) {
    try {
      return reconcileDeclarations(
        { kind: "duel", sides, bestOf: ctx.match.bestOf },
        active.map((d) => ({ id: d.id, sideId: d.teamId, result: d.payload })),
      );
    } catch (error) {
      if (error instanceof DeclarationError) throw conflict("invalid_declaration", error.message);
      throw error;
    }
  }

  /**
   * Compare les déclarations actives et applique la conséquence. Renvoie l'événement CONFIRMED
   * écrit en cas d'accord, null sinon.
   */
  private async reconcile(
    tx: ForfeitsTransaction,
    ctx: MatchContext,
    sides: [string, string],
    user: AuthUser,
    now: Date,
  ): Promise<string | null> {
    const active = await ctx.scope.declarations(ctx.match.id, ["active"]);
    const rec = this.reconcileState(ctx, sides, active);
    if (rec.status === "pending") return null;
    if (rec.status === "conflict") {
      await this.openDispute(tx, ctx, active, {
        trigger: "conflict",
        differences: rec.differences,
        user,
        now,
      });
      return null;
    }
    // Accord : déclarations confirmées d'abord, puis le résultat par le chemin de #35
    await ctx.scope.closeDeclarations(
      active.map((d) => d.id),
      "confirmed",
      now,
    );
    const { eventId } = await this.matches.recordResult(tx.matches, {
      stage: ctx.stage,
      match: ctx.match,
      format: ctx.format,
      participants: sides,
      games: agreedGames(rec.result),
      actorId: user.id,
      type: "CONFIRMED",
      now,
      references: { declarationIds: rec.declarationIds },
      auditAction: "result.confirmed",
    });
    return eventId;
  }

  private async openDispute(
    tx: ForfeitsTransaction,
    ctx: MatchContext,
    active: StoredDeclaration[],
    options: {
      trigger: StoredDispute["trigger"];
      differences: StoredDispute["differences"];
      user: AuthUser;
      now: Date;
    },
  ): Promise<StoredDispute> {
    const dispute = await ctx.scope.createDispute({
      matchId: ctx.match.id,
      trigger: options.trigger,
      openedById: options.user.id,
      openedAt: options.now,
      differences: options.differences,
    });
    await ctx.scope.linkDeclarations(
      active.map((d) => d.id),
      dispute.id,
    );
    await this.audit.record(
      {
        actorId: options.user.id,
        action: "dispute.opened",
        target: `dispute:${dispute.id}`,
        after: toJson({
          tournamentId: ctx.stage.tournament.id,
          matchId: ctx.match.id,
          trigger: options.trigger,
          declarationIds: active.map((d) => d.id),
          fields: options.differences.map((d) => d.field),
        }),
      },
      tx.db,
    );
    return dispute;
  }

  private async state(
    ctx: MatchContext,
    myTeamId: string | null,
    extra: { alreadyApplied?: boolean; resultEventId?: string | null },
  ): Promise<DeclarationStateView> {
    const matchId = ctx.match.id;
    const declarations = await ctx.scope.declarations(matchId);
    const open = await ctx.scope.openDispute(matchId);
    const lastDisputeId = [...declarations].reverse().find((d) => d.disputeId)?.disputeId ?? null;
    const dispute = open ?? (lastDisputeId ? await ctx.scope.dispute(lastDisputeId) : null);
    const state: DeclarationStateView["state"] = open
      ? "disputed"
      : declarations.some((d) => d.status === "active")
        ? "awaiting_confirmation"
        : declarations.some((d) => d.status === "confirmed")
          ? "confirmed"
          : "none";
    return {
      matchId,
      state,
      myTeamId,
      declarations: declarations.map((d) =>
        declarationView(d, ctx.sides, ctx.match.bestOf, myTeamId),
      ),
      dispute: dispute ? disputeSummary(dispute) : null,
      resultEventId: extra.resultEventId ?? null,
      alreadyApplied: extra.alreadyApplied ?? false,
    };
  }

  private async write<T>(fn: (tx: ForfeitsTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.repo.transaction(fn);
    } catch (error) {
      if (error instanceof ConcurrentWriteError || isUniqueViolation(error)) {
        throw conflict(
          "concurrent_write",
          "Ce match vient d'être modifié par ailleurs : recharge-le et réessaie.",
        );
      }
      throw error;
    }
  }
}
