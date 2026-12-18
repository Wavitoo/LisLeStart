import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  computeQualification,
  getPredictionLock,
  placementFromOrder,
  QualificationError,
  qualifierCount,
  validateManualSeeding,
  validateQualification,
  type QualificationOutcome,
  type QualificationIssue,
  type SourceRanking,
} from "@lislestart/engine";
import type {
  AuthUser,
  InvalidatedPredictionCounts,
  PlacementSlotView,
  QualificationPreview,
  QualificationWarning,
  LostScheduleWarning,
  StageGenerationView,
  StageQualificationSettings,
  StageQualificationView,
  StageSeedingMode,
  StageSeedingView,
  StaleReason,
} from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { CheckInGate } from "../check-in/check-in.gate";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import {
  generateMatches,
  isEliminationFormat,
  matchKey,
  sameJson,
  type EliminationFormat,
} from "../matches/bracket";
import { checkPicks, stageBracket } from "../matches/bracket-structure";
import {
  ConcurrentWriteError,
  type NewMatch,
  type StageSnapshot,
  type StageTeam,
  type StoredMatch,
} from "../matches/matches.repository";
import { engineCall, StageRecomputeService, toJson } from "../matches/stage-recompute.service";
import { type QualificationInputBody } from "./qualification.schemas";
import {
  generationOf,
  readQualification,
  seedingModeOf,
  seedingOrderOf,
  type GenerationRecord,
} from "./stage-settings";
import {
  QualificationRepository,
  type QualificationTransaction,
  type StageInfo,
} from "./qualification.repository";
import { sourceShape, sourceStanding } from "./source-ranking";
import { assertTeamsComplete } from "../matches/incomplete-teams";

const stageNotFound = () => new NotFoundException("Phase introuvable.");

const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  new ConflictException({ statusCode: 409, code, message, ...extra });

const badRequest = (errors: FieldError[], message = "Certains champs sont invalides.") =>
  new BadRequestException({ statusCode: 400, message, errors });

const issuesToFields = (issues: readonly QualificationIssue[]): FieldError[] =>
  issues.map((i) => ({ field: i.path.join("."), message: i.message }));

const keyOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Résumé d'une règle pour le journal d'audit : places et comptes, aucun nom d'équipe. */
function auditSummary(q: StageQualificationSettings | null, count: number | null) {
  if (!q) return null;
  return {
    sourceStageId: q.sourceStageId,
    rule: q.rule,
    placement: q.placement.kind,
    pairs: q.placement.kind === "explicit_pairs" ? q.placement.pairs.length : 0,
    tiebreaks: q.tiebreaks.length,
    qualifiers: count,
  };
}

/** Corps de PUT /stages/:stageId/seeding, validé. */
export interface SeedingBody {
  mode: StageSeedingMode;
  order?: string[] | undefined;
  confirmInvalidation: boolean;
}

/** Qualifiés calculés pour une phase cible. */
interface Computed {
  q: StageQualificationSettings;
  source: StageSnapshot;
  ranking: SourceRanking;
  outcome: QualificationOutcome;
  fingerprint: string;
}

/** Équipes avec leur tête de série dans la phase cible, prêtes pour `generateMatches`. */
interface ResolvedSeeds {
  teams: StageTeam[];
  warnings: QualificationWarning[];
  computed: Computed | null;
}

/**
 * Qualifications entre étapes et seeding (#43). Chaque écriture est une transaction qui verrouille
 * la phase cible ; la génération réutilise `generateMatches` (#35) et le recalcul unique
 * (`StageRecomputeService`, ADR 0005). Toute décision de verrouillage lit l'horloge du serveur.
 */
@Injectable()
export class QualificationService {
  constructor(
    private readonly repo: QualificationRepository,
    private readonly audit: AuditService,
    private readonly recomputer: StageRecomputeService,
    private readonly clock: Clock,
    /** Garde-fou du check-in (#32) ; absent dans les tests qui construisent le service. */
    @Optional()
    @Inject(CheckInGate)
    private readonly checkIn: CheckInGate | null = null,
  ) {}

  /** PUT /stages/:stageId/qualification */
  async setQualification(
    stageId: string,
    body: QualificationInputBody,
    actor: AuthUser,
  ): Promise<StageQualificationView> {
    return this.write(async (tx) => {
      const target = await this.lockTarget(tx, stageId);
      this.assertWritable(target);
      const stages = await tx.stagesOf(target.tournament.id);
      const teams = await tx.matches.teams(target.tournament.id);
      const sourceInfo = stages.find((s) => s.id === body.sourceStageId);
      if (!sourceInfo) {
        throw badRequest([
          { field: "sourceStageId", message: "Phase source introuvable dans ce tournoi." },
        ]);
      }
      if (sourceInfo.order >= target.order) {
        throw badRequest([
          {
            field: "sourceStageId",
            message: `La phase source doit précéder la phase cible (phase ${sourceInfo.order} pour la phase ${target.order}).`,
          },
        ]);
      }
      const source = await tx.matches.loadStage(sourceInfo.id);
      if (!source) throw stageNotFound();
      const shape = engineCall(() =>
        sourceShape(source, teams, this.entrants(sourceInfo, stages, teams)),
      );
      const issues = validateQualification(body, shape);
      if (issues.length > 0)
        throw badRequest(issuesToFields(issues), "Règle de qualification refusée.");
      const count = qualifierCount(body.rule, shape);
      const expected = sourceInfo.settings.qualifiers;
      if (typeof expected === "number" && expected !== count) {
        throw badRequest(
          [
            {
              field: "rule",
              message: `La règle qualifie ${count} équipe(s), mais la phase source en annonce ${expected} (réglage « qualifiers ») : ajuste la règle.`,
            },
          ],
          "Règle de qualification refusée.",
        );
      }

      const previous = readQualification(target.settings);
      const qualification: StageQualificationSettings = body;
      if (!sameJson(previous, qualification)) {
        await tx.setStageSettings(stageId, { ...target.settings, qualification });
        await this.audit.record(
          {
            actorId: actor.id,
            action: "stage.qualification.changed",
            target: `stage:${stageId}`,
            before: toJson(
              auditSummary(previous, previous ? qualifierCount(previous.rule, shape) : null),
            ),
            after: toJson(auditSummary(qualification, count)),
          },
          tx.db,
        );
      }
      return { stageId, qualification, seedingMode: seedingModeOf(target.settings) };
    });
  }

  /** GET /stages/:stageId/qualification-preview — lecture seule, aucune écriture. */
  async preview(stageId: string): Promise<QualificationPreview> {
    return this.repo.transaction(async (tx) => {
      const target = await tx.matches.loadStage(stageId);
      if (!target) throw stageNotFound();
      this.assertInternal(target);
      const q = readQualification(target.settings);
      if (!q) {
        throw conflict(
          "QUALIFICATION_ABSENTE",
          "Aucune règle de qualification sur cette phase : enregistre-la avec PUT /stages/{stageId}/qualification.",
        );
      }
      const teams = await tx.matches.teams(target.tournament.id);
      const computed = await this.compute(tx, target, q, teams);
      const { outcome } = computed;
      const mode = seedingModeOf(target.settings);
      let placement = outcome.placement;
      let qualifiers = outcome.qualifiers;
      const seedingErrors: FieldError[] = [];
      const order = seedingOrderOf(target.settings);
      if (
        mode === "MANUAL" &&
        order &&
        outcome.status !== "manual_decision_required" &&
        placement
      ) {
        const errors = await this.manualErrors(
          tx,
          target,
          order,
          outcome.qualifiers.map((x) => x.teamId),
          teams,
        );
        seedingErrors.push(...errors);
        if (errors.length === 0) {
          placement = placementFromOrder(order);
          const seedOf = new Map(placement.seeds.map((s) => [s.participantId, s.seed]));
          qualifiers = [...qualifiers]
            .map((x) => ({ ...x, seed: seedOf.get(x.teamId) ?? null }))
            .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0));
        }
      }
      const labelOf = new Map(qualifiers.map((x) => [x.teamId, x.origin.label]));
      const generation = generationOf(target.settings);
      const staleReasons: StaleReason[] = [];
      if (generation) {
        if (
          generation.sourceFingerprint !== null &&
          generation.sourceFingerprint !== computed.fingerprint
        ) {
          staleReasons.push("source_results_changed");
        }
        if (generation.qualificationKey !== null && generation.qualificationKey !== keyOf(q)) {
          staleReasons.push("rule_changed");
        }
        const current =
          placement?.seeds.map((s) => ({ teamId: s.participantId, seed: s.seed })) ?? null;
        if (current && !sameJson(current, generation.seeds)) staleReasons.push("placement_changed");
      }
      const startedMatches = target.matches.filter(
        (m) => !m.slots.some((s) => s.isBye) && (m.status !== "scheduled" || m.startedAt !== null),
      ).length;
      const warnings = [...outcome.warnings];
      if (staleReasons.length > 0) {
        warnings.push({
          code: "stale",
          message:
            "Les matchs générés ne correspondent plus aux qualifiés actuels : ils ne sont jamais " +
            "modifiés automatiquement ; regénère la phase (POST /stages/{stageId}/generate) si besoin.",
        });
        if (startedMatches > 0) {
          warnings.push({
            code: "target_started",
            message: `${startedMatches} match(s) de la phase cible ont déjà commencé : la regénération est refusée, une correction manuelle est nécessaire.`,
          });
        }
      }
      return {
        stageId,
        sourceStageId: q.sourceStageId,
        status: outcome.status,
        sourceComplete: computed.ranking.complete,
        seedingMode: mode,
        qualifiers,
        placement: placement
          ? placement.positions.map((teamId, position): PlacementSlotView => ({
              position: position + 1,
              teamId,
              seed: teamId
                ? (placement!.seeds.find((s) => s.participantId === teamId)?.seed ?? null)
                : null,
              label: teamId ? (labelOf.get(teamId) ?? teamId) : "exempt",
            }))
          : null,
        ties: outcome.ties,
        warnings,
        seedingErrors,
        generated: target.matches.length > 0,
        generatedAt: generation?.generatedAt ?? null,
        stale: staleReasons.length > 0,
        staleReasons,
        startedMatches,
      };
    });
  }

  /** PUT /stages/:stageId/seeding */
  async setSeeding(stageId: string, body: SeedingBody, actor: AuthUser): Promise<StageSeedingView> {
    return this.write((tx) => this.setSeedingIn(tx, stageId, body, actor));
  }

  /**
   * Seeding dans une transaction déjà ouverte : le chemin de PUT /stages/:stageId/seeding,
   * réutilisé tel quel par l'import de fichier (#47) et son retour arrière.
   */
  async setSeedingIn(
    tx: QualificationTransaction,
    stageId: string,
    body: SeedingBody,
    actor: Pick<AuthUser, "id">,
  ): Promise<StageSeedingView> {
    const target = await this.lockTarget(tx, stageId);
    const format = this.assertWritable(target);
    const teams = await tx.matches.teams(target.tournament.id);
    const q = readQualification(target.settings);

    if (body.mode === "MANUAL") {
      let expected: string[];
      if (q) {
        const computed = await this.compute(tx, target, q, teams);
        if (computed.outcome.status !== "ready") {
          throw this.notReady(computed);
        }
        expected = computed.outcome.qualifiers.map((x) => x.teamId);
      } else if (target.order === 1) {
        expected = teams.map((t) => t.id);
      } else {
        throw this.noQualification();
      }
      const errors = await this.manualErrors(tx, target, body.order!, expected, teams);
      if (errors.length > 0) throw badRequest(errors, "Seeding manuel refusé.");
    }

    const before = {
      mode: seedingModeOf(target.settings),
      teams: seedingOrderOf(target.settings)?.length ?? null,
    };
    const rest = { ...target.settings };
    delete rest.seedingOrder;
    const settings: Record<string, unknown> = {
      ...rest,
      seeding: body.mode === "MANUAL" ? "manual" : "auto",
      ...(body.mode === "MANUAL" ? { seedingOrder: body.order } : {}),
    };
    await tx.setStageSettings(stageId, settings);

    let generation: StageGenerationView | null = null;
    if (target.matches.length > 0) {
      const updated = await tx.matches.loadStage(stageId);
      if (!updated) throw stageNotFound();
      generation = await this.generateIn(tx, updated, format, body.confirmInvalidation, actor);
    }
    await this.audit.record(
      {
        actorId: actor.id,
        action: "stage.seeding.changed",
        target: `stage:${stageId}`,
        before: toJson(before),
        after: toJson({
          mode: body.mode,
          teams: body.order?.length ?? null,
          regenerated: generation !== null,
          invalidated: generation?.invalidated ?? null,
        }),
      },
      tx.db,
    );
    return { stageId, mode: body.mode, order: body.order ?? null, generation };
  }

  /** POST /stages/:stageId/generate */
  async generate(
    stageId: string,
    confirmInvalidation: boolean,
    actor: AuthUser,
    confirmExcludeUnchecked = false,
  ): Promise<StageGenerationView> {
    // Check-in (#32) : traitement et garde-fou avant la transaction de génération de la première
    // phase (verrou du tournoi, puis de l'étape, jamais l'inverse). Sans plage : rien.
    if (this.checkIn) {
      const stage = await this.repo.transaction((tx) => tx.matches.loadStage(stageId));
      if (stage?.tournament.hasCheckIn && stage.order === 1 && stage.matches.length === 0) {
        await this.checkIn.beforeGeneration(stage.tournament.id, {
          confirmExcludeUnchecked,
          actorId: actor.id,
        });
      }
    }
    return this.write(async (tx) => {
      const target = await this.lockTarget(tx, stageId);
      const format = this.assertWritable(target);
      return this.generateIn(tx, target, format, confirmInvalidation, actor);
    });
  }

  /**
   * Génère (ou regénère) les matchs de la phase cible : qualifiés, têtes de série, puis
   * `generateMatches` (#35) — l'unique générateur. Vérifications avant toute écriture.
   */
  private async generateIn(
    tx: QualificationTransaction,
    target: StageSnapshot,
    format: EliminationFormat,
    confirmInvalidation: boolean,
    actor: Pick<AuthUser, "id">,
  ): Promise<StageGenerationView> {
    const teams = await tx.matches.teams(target.tournament.id);
    // Première phase : ses participants sont les équipes acceptées, qui doivent être complètes
    if (target.order === 1) {
      assertTeamsComplete(await tx.matches.incompleteTeams(target.tournament.id));
    }
    const seeded = await this.resolveSeeds(tx, target, teams);
    const rows = engineCall(() => generateMatches(format, seeded.teams, target.settings));
    // Planification (#46) : horaires fixés à la main sur des matchs que la regénération supprime
    const kept = new Set(rows.map(matchKey));
    const scheduleWarnings: LostScheduleWarning[] = target.matches
      .filter((m) => m.scheduleSource === "MANUAL" && !kept.has(matchKey(m)))
      .map((m) => ({
        code: "MANUAL_SCHEDULE_LOST" as const,
        round: m.round,
        number: m.number,
        scheduledAt: m.scheduledAt?.toISOString() ?? null,
        message:
          `Le match M${m.round}.${m.number} est supprimé par la regénération : son horaire ` +
          "fixé à la main est perdu.",
      }));
    const { regenerated, invalidated } = await this.writeMatches(
      tx,
      target,
      rows,
      confirmInvalidation,
    );
    // Horaires par tour (#46) recopiés sur les matchs créés ou gardés (jamais un horaire MANUAL)
    await tx.matches.applyRoundSchedules?.(target.id);

    const seeds = [...seeded.teams]
      .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0))
      .map((t) => ({ teamId: t.id, seed: t.seed! }));
    const record: GenerationRecord = {
      generatedAt: this.clock.now().toISOString(),
      sourceStageId: seeded.computed?.q.sourceStageId ?? null,
      sourceFingerprint: seeded.computed?.fingerprint ?? null,
      qualificationKey: seeded.computed ? keyOf(seeded.computed.q) : null,
      seeds,
    };
    const current = await tx.matches.loadStage(target.id);
    if (!current) throw stageNotFound();
    await tx.setStageSettings(target.id, { ...current.settings, generation: record });
    await this.recomputer.recompute(tx.matches, target.id, format, {
      actorId: actor.id,
      eventId: null,
    });

    await this.audit.record(
      {
        actorId: actor.id,
        action: "stage.generated",
        target: `stage:${target.id}`,
        after: toJson({
          sourceStageId: record.sourceStageId,
          qualifiers: seeds.length,
          matches: rows.length,
          regenerated,
          seedingMode: seedingModeOf(target.settings),
          invalidated,
        }),
      },
      tx.db,
    );
    return {
      stageId: target.id,
      regenerated,
      matchCount: rows.length,
      seeds,
      invalidated,
      warnings: seeded.warnings,
      ...(scheduleWarnings.length > 0 ? { scheduleWarnings } : {}),
    };
  }

  /** Qualifiés et têtes de série ; 409 précis si la phase ne peut pas encore être générée. */
  private async resolveSeeds(
    tx: QualificationTransaction,
    target: StageSnapshot,
    teams: StageTeam[],
  ): Promise<ResolvedSeeds> {
    const q = readQualification(target.settings);
    const mode = seedingModeOf(target.settings);
    const order = seedingOrderOf(target.settings);
    const byId = new Map(teams.map((t) => [t.id, t]));
    const withSeeds = (ids: readonly string[]): StageTeam[] =>
      ids.map((id, i) => ({ id, name: byId.get(id)?.name ?? id, seed: i + 1 }));

    if (!q) {
      if (target.order !== 1) throw this.noQualification();
      if (mode === "MANUAL" && order) {
        const errors = await this.manualErrors(
          tx,
          target,
          order,
          teams.map((t) => t.id),
          teams,
        );
        if (errors.length > 0) throw this.invalidSeeding(errors);
        return { teams: withSeeds(order), warnings: [], computed: null };
      }
      // Première phase en automatique : Team.seed puis identifiant, comme #35.
      return { teams, warnings: [], computed: null };
    }

    const computed = await this.compute(tx, target, q, teams);
    if (!computed.ranking.complete) {
      throw conflict(
        "PHASE_SOURCE_NON_TERMINEE",
        "La phase source n'est pas terminée : les qualifiés ne sont pas encore connus.",
      );
    }
    if (computed.outcome.status !== "ready" || !computed.outcome.placement) {
      throw this.notReady(computed);
    }
    if (mode === "MANUAL") {
      if (!order) {
        throw conflict(
          "SEEDING_INVALIDE",
          "Seeding manuel sans ordre : envoie l'ordre des qualifiés avec PUT /stages/{stageId}/seeding.",
        );
      }
      const expected = computed.outcome.qualifiers.map((x) => x.teamId);
      const errors = await this.manualErrors(tx, target, order, expected, teams);
      if (errors.length > 0) throw this.invalidSeeding(errors);
      return { teams: withSeeds(order), warnings: computed.outcome.warnings, computed };
    }
    const ordered = computed.outcome.placement.seeds.map((s) => s.participantId);
    return { teams: withSeeds(ordered), warnings: computed.outcome.warnings, computed };
  }

  /**
   * Écrit les matchs générés. Première génération : `createMatches` (#35). Regénération : mise à
   * jour par (tour, numéro) — les identifiants de match, donc les pronostics, sont conservés —,
   * ajout ou suppression des matchs qui changent. Pronostics devenus invalides : 409 sans
   * `confirmInvalidation` ; avec, ils restent (signalés en lecture), jamais supprimés.
   */
  private async writeMatches(
    tx: QualificationTransaction,
    target: StageSnapshot,
    rows: NewMatch[],
    confirmInvalidation: boolean,
  ): Promise<{ regenerated: boolean; invalidated: InvalidatedPredictionCounts }> {
    const none = { bracketPredictions: 0, matchPredictions: 0 };
    if (target.matches.length === 0) {
      await tx.matches.createMatches(target.id, rows);
      return { regenerated: false, invalidated: none };
    }
    const existing = new Map(target.matches.map((m) => [matchKey(m), m]));
    const wanted = new Map(rows.map((r) => [matchKey(r), r]));
    const removed = target.matches.filter((m) => !wanted.has(matchKey(m)));
    const added = rows.filter((r) => !existing.has(matchKey(r)));

    const predictions = await tx.matches.predictionsOf(target.matches.map((m) => m.id));
    const removedIds = new Set(removed.map((m) => m.id));
    const lost = predictions.filter((p) => removedIds.has(p.matchId));
    if (lost.length > 0) {
      throw conflict(
        "PRONOSTICS_SUR_MATCHS_SUPPRIMES",
        `La nouvelle forme de l'arbre supprimerait ${removed.length} match(s) qui portent ` +
          `${lost.length} pronostic(s) : refusé, les pronostics ne sont jamais supprimés. Garde le ` +
          "même nombre de qualifiés.",
        { matchPredictions: lost.length },
      );
    }

    const simulated: StoredMatch[] = [
      ...target.matches
        .filter((m) => !removedIds.has(m.id))
        .map((m) => {
          const row = wanted.get(matchKey(m))!;
          return { ...m, status: row.status, slots: row.slots };
        }),
      ...added.map((r) => ({
        ...r,
        id: `nouveau-${matchKey(r)}`,
        stageId: target.id,
        scheduledAt: null,
        startedAt: null,
        games: [],
      })),
    ].sort((a, b) => a.round - b.round || a.number - b.number);

    const after = new Map(simulated.map((m) => [m.id, m]));
    const matchPredictions = predictions.filter((p) => {
      const before = target.matches.find((m) => m.id === p.matchId)!;
      const now = after.get(p.matchId)!;
      const ids = (m: StoredMatch) => m.slots.map((s) => s.participantId);
      return !sameJson(ids(before), ids(now)) && !ids(now).includes(p.winner);
    }).length;

    let bracketPredictions = 0;
    const brackets = await tx.matches.bracketPredictionsOf(target.id);
    if (brackets.length > 0) {
      const oldTree = engineCall(() => stageBracket(target));
      const newTree = engineCall(() => stageBracket({ ...target, matches: simulated }));
      for (const prediction of brackets) {
        const key = (i: { index: number; code: string }) => `${i.index}:${i.code}`;
        const before = new Set(
          oldTree
            ? engineCall(() => checkPicks(oldTree, prediction.picks, "match_removed")).issues.map(
                key,
              )
            : [],
        );
        const issues = newTree
          ? engineCall(() => checkPicks(newTree, prediction.picks, "match_removed")).issues
          : prediction.picks.map((_, index) => ({ index, code: "match_removed" }));
        if (issues.some((i) => !before.has(key(i)))) bracketPredictions++;
      }
    }

    const invalidated = { bracketPredictions, matchPredictions };
    if ((bracketPredictions > 0 || matchPredictions > 0) && !confirmInvalidation) {
      throw conflict(
        "invalidation_required",
        `Cette génération invalide ${bracketPredictions} pronostic(s) d'arbre et ${matchPredictions} ` +
          "pronostic(s) de match (équipes qui ne jouent plus le match choisi). Renvoie la requête " +
          "avec confirmInvalidation: true : ils seront conservés et signalés, jamais supprimés.",
        { invalidated },
      );
    }

    for (const m of target.matches) {
      const row = wanted.get(matchKey(m));
      if (!row) continue;
      if (row.status === m.status && sameJson(row.slots, m.slots)) continue;
      const written = await tx.matches.updateMatch(m.id, m.status, {
        status: row.status,
        slots: row.slots,
      });
      if (!written) throw new ConcurrentWriteError();
    }
    await tx.addMatches(target.id, added);
    await tx.deleteMatches([...removedIds]);
    return { regenerated: true, invalidated };
  }

  /** Classement source puis qualifiés ; erreurs du moteur traduites en 409 explicites. */
  private async compute(
    tx: QualificationTransaction,
    target: StageSnapshot,
    q: StageQualificationSettings,
    teams: StageTeam[],
  ): Promise<Computed> {
    const source = await tx.matches.loadStage(q.sourceStageId);
    if (!source || source.tournament.id !== target.tournament.id) {
      throw conflict(
        "PHASE_SOURCE_INTROUVABLE",
        "La phase source de la règle n'existe plus dans ce tournoi.",
      );
    }
    let standing;
    try {
      standing = engineCall(() => sourceStanding(source, teams));
    } catch (error) {
      if (error instanceof ConflictException || !(error instanceof Error)) throw error;
      throw conflict(
        "CLASSEMENT_SOURCE_IMPOSSIBLE",
        `Classement de la phase source impossible : ${error.message}`,
      );
    }
    try {
      const outcome = computeQualification(standing.ranking, q);
      return { q, source, ranking: standing.ranking, outcome, fingerprint: standing.fingerprint };
    } catch (error) {
      if (error instanceof QualificationError) {
        throw conflict(
          "REGLE_INAPPLICABLE",
          "La règle de qualification ne s'applique pas au classement actuel de la phase source.",
          { errors: issuesToFields(error.issues) },
        );
      }
      throw error;
    }
  }

  /** Erreurs d'un seeding manuel, avec le champ (« order.3 ») pour le formulaire. */
  private async manualErrors(
    tx: QualificationTransaction,
    target: StageSnapshot,
    order: readonly string[],
    expected: readonly string[],
    teams: readonly StageTeam[],
  ): Promise<FieldError[]> {
    const tournamentTeams = new Set(teams.map((t) => t.id));
    const outside = order.filter((id) => !tournamentTeams.has(id));
    const known = await tx.teamsByIds(outside);
    const other = new Set(
      known.filter((t) => t.tournamentId !== target.tournament.id).map((t) => t.id),
    );
    return validateManualSeeding(order, {
      expected,
      tournamentTeams,
      otherTournamentTeams: other,
    }).map((issue) => ({
      field: issue.index === null ? "order" : `order.${issue.index}`,
      message: issue.message,
    }));
  }

  private notReady(computed: Computed): ConflictException {
    if (computed.outcome.status === "manual_decision_required") {
      return conflict(
        "EGALITE_A_TRANCHER",
        "Égalité à la limite de qualification : un administrateur doit la trancher (champ « tiebreaks » de PUT /stages/{stageId}/qualification).",
        { ties: computed.outcome.ties },
      );
    }
    return conflict(
      "PHASE_SOURCE_NON_TERMINEE",
      "La phase source n'est pas terminée : les qualifiés ne sont pas encore connus.",
    );
  }

  private noQualification(): ConflictException {
    return conflict(
      "QUALIFICATION_ABSENTE",
      "Cette phase n'est pas la première : enregistre d'abord sa règle de qualification (PUT /stages/{stageId}/qualification).",
    );
  }

  private invalidSeeding(errors: FieldError[]): ConflictException {
    return conflict(
      "SEEDING_INVALIDE",
      "Le seeding manuel ne correspond plus aux qualifiés : renvoie l'ordre avec PUT /stages/{stageId}/seeding.",
      { errors },
    );
  }

  /** Équipes qui entrent dans une phase : inscrits pour la première, qualifiés annoncés sinon. */
  private entrants(
    stage: StageInfo,
    stages: readonly StageInfo[],
    teams: readonly StageTeam[],
  ): number {
    if (stage.order === 1) return teams.length;
    const previous = [...stages].reverse().find((s) => s.order < stage.order);
    const announced = previous?.settings.qualifiers;
    return typeof announced === "number" ? announced : teams.length;
  }

  private async lockTarget(tx: QualificationTransaction, stageId: string): Promise<StageSnapshot> {
    if (!(await tx.matches.lockStage(stageId))) throw stageNotFound();
    const stage = await tx.matches.loadStage(stageId);
    if (!stage) throw stageNotFound();
    return stage;
  }

  private assertInternal(stage: StageSnapshot): void {
    if (stage.tournament.readOnly || stage.tournament.source !== "internal") {
      throw conflict(
        "TOURNOI_IMPORTE",
        "Ce tournoi est importé, en lecture seule : ses phases viennent de la source.",
      );
    }
  }

  /** Tournoi interne, phase à élimination, pas encore commencée (verrou de phase #54). */
  private assertWritable(stage: StageSnapshot): EliminationFormat {
    this.assertInternal(stage);
    if (!isEliminationFormat(stage.format)) {
      throw conflict(
        "FORMAT_INCOMPATIBLE",
        "Seules les phases à élimination simple ou double reçoivent des qualifiés et un seeding : " +
          "les générateurs de poules, de ronde suisse et de FFA ne sont pas encore branchés sur l'API.",
      );
    }
    const lock = getPredictionLock({
      scope: "stage",
      now: this.clock.now(),
      matches: stage.matches,
    });
    if (!lock.open || stage.events.length > 0) {
      throw conflict(
        "PHASE_COMMENCEE",
        "La phase a commencé : qualifiés, seeding et matchs sont figés.",
        {
          lockAt: lock.lockAt?.toISOString() ?? null,
        },
      );
    }
    return stage.format;
  }

  private async write<T>(fn: (tx: QualificationTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.repo.transaction(fn);
    } catch (error) {
      if (error instanceof ConcurrentWriteError) {
        throw conflict("ECRITURE_CONCURRENTE", "La phase a changé pendant l'opération : réessaie.");
      }
      throw error;
    }
  }
}
