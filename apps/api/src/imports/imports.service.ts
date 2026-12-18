/**
 * Import de fichiers CSV/JSON validé ligne par ligne (#47) : aperçu, validation tout ou rien,
 * annulation avant validation, retour arrière après validation, expiration.
 *
 * Un fichier fourni par un administrateur n'est PAS fiable : il est lu borné, typé par ses
 * octets, décodé en UTF-8 strict, analysé par des fonctions pures (`parse/`, `formats.ts`) ;
 * aucun contenu n'est exécuté, interprété ni suivi, aucun appel réseau n'a lieu. Le fichier brut
 * n'est jamais stocké ni journalisé : seules les lignes normalisées vivent le temps de l'aperçu.
 *
 * Même mécanique qu'une saisie : un résultat importé passe par `MatchesService.enterResultIn`
 * (#35), `correctResultIn` (#49) ou `ForfeitsService.forfeitIn` (#45), un seeding par
 * `QualificationService.setSeedingIn` (#43), un tournoi par `TournamentsService.createFromImport`.
 * L'aperçu rejoue ces règles sans rien écrire ; la validation les applique dans UNE transaction,
 * après avoir vérifié que l'état n'a pas changé depuis l'aperçu (empreinte `stateVersion`).
 */
import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  teamNameKey,
  type AuthUser,
  type ImportBatchView,
  type ImportFileFormat,
  type ImportIssue,
  type ImportKind,
  type ImportRowView,
  type ImportSummary,
  type StageSeedingMode,
} from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { ForfeitsService } from "../forfeits/forfeits.service";
import { invalidations, isEliminationFormat, type EliminationFormat } from "../matches/bracket";
import {
  ConcurrentWriteError,
  type StageSnapshot,
  type StoredResultEvent,
} from "../matches/matches.repository";
import { MatchesService } from "../matches/matches.service";
import {
  nextEventDate,
  resolveStageHistory,
  StageRecomputeService,
  toJson,
} from "../matches/stage-recompute.service";
import { QualificationService } from "../qualification/qualification.service";
import {
  createTournamentSchema,
  type CreateTournamentInput,
} from "../tournaments/tournaments.schemas";
import { TournamentsService } from "../tournaments/tournaments.service";
import {
  formatOf,
  parseImport,
  type ParticipantRow,
  type ResultRow,
  type SeedingRow,
  type SourceRow,
} from "./formats";
import { IMPORTS_CONFIG, type ImportsConfig } from "./imports.config";
import {
  ActiveBatchExistsError,
  ImportsRepository,
  type ImportsTransaction,
  type ImportTournament,
  type NewImportTeam,
  type StoredBatch,
} from "./imports.repository";
import { decodeImportFile } from "./parse/bytes";
import { error, FileRejectedError } from "./parse/issues";
import { checkParticipants } from "./rules/participants";
import { simulateResults, type PlannedResult } from "./rules/results";
import { TeamIndex } from "./rules/teams";

// --- Erreurs HTTP -------------------------------------------------------------------------

const batchNotFound = () => new NotFoundException("Import introuvable.");
const tournamentNotFound = () => new NotFoundException("Tournoi introuvable.");
const stageNotFound = () => new NotFoundException("Phase introuvable dans ce tournoi.");

const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  new ConflictException({ statusCode: 409, code, message, ...extra });

/** Fichier refusé en entier : 400, 413 ou 415, avec ses problèmes (sans valeur dans les logs). */
export function fileRejected(e: FileRejectedError): HttpException {
  const first = e.issues[0];
  return new HttpException(
    {
      statusCode: e.status,
      code: first?.code ?? "invalid_value",
      message: first?.message ?? "Fichier refusé.",
      issues: e.issues,
    },
    e.status,
  );
}

// --- Plan et stockage d'un lot ------------------------------------------------------------

/** Ce que la validation fera, recalculé à l'identique sous verrou au moment de valider. */
type Plan =
  | { kind: "participants"; teams: NewImportTeam[] }
  | { kind: "tournament"; tournament: CreateTournamentInput; teams: NewImportTeam[] }
  | { kind: "seeding"; stageId: string; order: string[] }
  | { kind: "results"; stageId: string; planned: PlannedResult[] };

interface Evaluation {
  stateVersion: string;
  rows: SourceRow[];
  /** Problèmes du lot hors lignes (bloquants). */
  blocking: ImportIssue[];
  summary: ImportSummary;
  requiresConfirmation: boolean;
  plan: Plan;
}

/** Contenu de `ImportBatch.rows` pendant l'aperçu : lignes normalisées, jamais le fichier. */
interface StoredRows {
  /** Lignes telles que lues (avant les règles), pour réévaluer à la validation. */
  source: SourceRow[];
  /** Tournoi validé (import de tournoi), dates en ISO. */
  tournament: unknown;
  /** Phase indiquée dans le document JSON (seeding). */
  documentStageId: string | null;
  view: ImportRowView[];
  issues: ImportIssue[];
  issueTotal: number;
  warningCount: number;
  requiresConfirmation: boolean;
  canCommit: boolean;
}

/** Données gardées dans `summary` pour le retour arrière (identifiants seulement). */
interface RevertData {
  teamIds?: string[];
  tournamentId?: string;
  seeding?: { stageId: string; mode: StageSeedingMode; order: string[] | null };
  results?: {
    stageId: string;
    entries: { matchId: string; eventId: string; previousEventId: string | null }[];
  };
}

export interface PreviewInput {
  tournamentId: string | null;
  kind: ImportKind;
  stageId: string | null;
  allowCorrections: boolean;
  file: Buffer;
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Empreinte d'un état : JSON canonique (clés triées) puis SHA-256. */
function fingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === "object" && !(v instanceof Date)
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, x]) => [k, canonical(x)]),
          )
        : v instanceof Date
          ? v.toISOString()
          : v;
  return sha256(JSON.stringify(canonical(value)));
}

/** État d'une phase qui compte pour un import : matchs, historique, événements d'équipe. */
const stageState = (stage: StageSnapshot) => ({
  id: stage.id,
  settings: stage.settings,
  matches: stage.matches.map((m) => ({ id: m.id, status: m.status, slots: m.slots })),
  events: stage.events.map((e) => e.id),
  teamEvents: (stage.teamEvents ?? []).map((e) => e.id),
});

const isValid = (row: SourceRow) => row.data !== null && row.errors.length === 0;

const rowView = (row: SourceRow): ImportRowView => ({
  line: row.line,
  path: row.path,
  valid: isValid(row),
  data: (row.data ?? {}) as Record<string, unknown>,
  errors: row.errors,
  warnings: row.warnings,
});

/** Mode et ordre de seeding enregistrés dans les réglages d'une phase (#43). */
const seedingOf = (settings: Record<string, unknown>) => ({
  mode: (settings.seeding === "manual" ? "MANUAL" : "AUTO") as StageSeedingMode,
  order: Array.isArray(settings.seedingOrder)
    ? settings.seedingOrder.filter((x): x is string => typeof x === "string")
    : null,
});

@Injectable()
export class ImportsService {
  private readonly logger = new Logger("Imports");

  constructor(
    private readonly repo: ImportsRepository,
    private readonly audit: AuditService,
    private readonly matches: MatchesService,
    private readonly forfeits: ForfeitsService,
    private readonly qualification: QualificationService,
    private readonly tournaments: TournamentsService,
    private readonly recomputer: StageRecomputeService,
    private readonly clock: Clock,
    @Inject(IMPORTS_CONFIG) private readonly config: ImportsConfig,
  ) {}

  // --- Aperçu -----------------------------------------------------------------------------

  /** POST /tournaments/:id/imports et POST /imports (tournoi). Aucune donnée métier écrite. */
  async preview(input: PreviewInput, actor: AuthUser): Promise<ImportBatchView> {
    if ((input.kind === "tournament") !== (input.tournamentId === null)) {
      throw new BadRequestException(
        input.kind === "tournament"
          ? "Un import de tournoi se fait par POST /imports (sans tournoi existant)."
          : "Cet import se fait sur un tournoi : POST /tournaments/{id}/imports.",
      );
    }
    if ((input.kind === "seeding" || input.kind === "results") && !input.stageId) {
      throw new BadRequestException({
        statusCode: 400,
        message: "Indique la phase concernée (paramètre stageId).",
        errors: [{ field: "stageId", message: "Phase obligatoire pour ce type d'import." }],
      });
    }
    if (input.allowCorrections && input.kind !== "results") {
      throw new BadRequestException({
        statusCode: 400,
        message: "allowCorrections ne s'applique qu'à un import de résultats.",
        errors: [{ field: "allowCorrections", message: "Réservé à l'import de résultats." }],
      });
    }

    // 1. Lecture stricte du fichier (pure) : 400, 413 ou 415 pour un fichier inutilisable
    let parsed;
    let format: ImportFileFormat;
    try {
      const text = decodeImportFile(input.file);
      format = formatOf(text);
      parsed = parseImport(input.kind, format, text, this.config.limits);
    } catch (e) {
      if (e instanceof FileRejectedError) throw fileRejected(e);
      throw e;
    }
    const fileSha256 = sha256(input.file);
    const now = this.clock.now();
    const source = structuredClone(parsed.rows);
    const tournamentJson = parsed.tournament ? toJson(parsed.tournament) : null;
    const evalInput = {
      kind: input.kind,
      tournamentId: input.tournamentId,
      stageId: input.stageId,
      documentStageId: parsed.stageId,
      allowCorrections: input.allowCorrections,
      tournament: parsed.tournament,
      actorId: actor.id,
      now,
    };

    // 2. Règles du tournoi, sans rien écrire
    const evaluation = await this.repo.transaction((tx) =>
      this.evaluate(tx, { ...evalInput, rows: structuredClone(source) }),
    );

    // 3. Seeding : le chemin de #43 rejoué puis annulé, pour ses erreurs et ses effets exacts
    if (
      evaluation.plan.kind === "seeding" &&
      evaluation.blocking.length === 0 &&
      evaluation.rows.every(isValid)
    ) {
      await this.seedingEffects(evaluation, actor);
    }

    // 4. Lot en aperçu (un seul actif par tournoi et par type : le précédent est remplacé)
    const errorRows = evaluation.rows.filter((r) => !isValid(r)).length;
    const errors = [...evaluation.blocking, ...evaluation.rows.flatMap((r) => r.errors)];
    const warnings = evaluation.rows.flatMap((r) => r.warnings);
    const all = [...errors, ...warnings];
    const canCommit =
      errors.length === 0 &&
      errorRows === 0 &&
      (evaluation.rows.length > 0 || input.kind === "tournament");
    const stored: StoredRows = {
      source,
      tournament: tournamentJson,
      documentStageId: parsed.stageId,
      view: evaluation.rows.map(rowView),
      issues: all.slice(0, this.config.limits.maxIssues),
      issueTotal: all.length,
      warningCount: warnings.length,
      requiresConfirmation: evaluation.requiresConfirmation,
      canCommit,
    };
    const activeKey = `${input.tournamentId ?? `new:${actor.id}`}:${input.kind}`;
    try {
      const batch = await this.repo.transaction(async (tx) => {
        const previous = await tx.activeBatch(activeKey);
        if (previous) {
          await this.finish(tx, previous, "cancelled", null, { replacedBy: "new_preview" });
        }
        const created = await tx.createBatch({
          tournamentId: input.tournamentId,
          kind: input.kind,
          format,
          stageId: input.stageId,
          allowCorrections: input.allowCorrections,
          activeKey,
          createdById: actor.id,
          expiresAt: new Date(now.getTime() + this.config.previewTtlMs),
          stateVersion: evaluation.stateVersion,
          fileSha256,
          fileSize: input.file.length,
          rowCount: evaluation.rows.length,
          errorCount: errors.length,
          summary: toJson(evaluation.summary),
          rows: toJson(stored),
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: "import.previewed",
            target: `import:${created.id}`,
            after: {
              tournamentId: input.tournamentId,
              stageId: input.stageId,
              kind: input.kind,
              format,
              rowCount: evaluation.rows.length,
              errorCount: errors.length,
              warningCount: warnings.length,
              fileSha256,
              fileSize: input.file.length,
            },
          },
          tx.db,
        );
        return created;
      });
      return this.view(batch);
    } catch (e) {
      if (e instanceof ActiveBatchExistsError) {
        throw conflict(
          "import_in_progress",
          "Un autre aperçu de ce type vient d'être créé pour ce tournoi : recharge-le ou réessaie.",
        );
      }
      throw e;
    }
  }

  /** GET /imports/:id */
  async get(id: string, actor: AuthUser): Promise<ImportBatchView> {
    const batch = await this.repo.findBatch(id);
    if (!batch) throw batchNotFound();
    this.assertReader(batch, actor);
    return this.view(batch);
  }

  // --- Validation -------------------------------------------------------------------------

  /** POST /imports/:id/commit : tout ou rien, une seule fois. */
  async commit(
    id: string,
    confirmInvalidation: boolean,
    actor: AuthUser,
  ): Promise<ImportBatchView> {
    try {
      const batch = await this.repo.transaction(
        async (tx) => {
          const batch = await tx.lockBatch(id);
          if (!batch) throw batchNotFound();
          this.assertReader(batch, actor);
          this.assertPreview(batch, "valider");
          const now = this.clock.now();
          if (batch.expiresAt.getTime() <= now.getTime()) {
            throw conflict("preview_expired", "Cet aperçu a expiré : renvoie le fichier.");
          }
          const stored = batch.rows as unknown as StoredRows | null;
          if (!stored || batch.errorCount > 0 || !stored.canCommit) {
            throw conflict(
              "import_has_errors",
              "Cet aperçu contient des erreurs : corrige le fichier et renvoie-le (aucune ligne n'est " +
                "importée à moitié).",
            );
          }

          // Mêmes règles, sous verrou : l'état doit être celui de l'aperçu
          const evaluation = await this.evaluate(tx, {
            kind: batch.kind,
            tournamentId: batch.tournamentId,
            stageId: batch.stageId,
            documentStageId: stored.documentStageId,
            allowCorrections: batch.allowCorrections,
            tournament: stored.tournament ? createTournamentSchema.parse(stored.tournament) : null,
            rows: structuredClone(stored.source),
            actorId: batch.createdById ?? actor.id,
            now,
          });
          if (
            evaluation.stateVersion !== batch.stateVersion ||
            evaluation.blocking.length > 0 ||
            !evaluation.rows.every(isValid)
          ) {
            throw conflict(
              "preview_stale",
              "Aperçu périmé : le tournoi a changé depuis l'aperçu. Renvoie le fichier pour un " +
                "nouvel aperçu.",
            );
          }
          if (stored.requiresConfirmation && !confirmInvalidation) {
            throw conflict(
              "invalidation_required",
              "Cet import invalide des résultats ou des pronostics d'arbre déjà enregistrés. " +
                "Renvoie la validation avec confirmInvalidation: true pour l'appliquer.",
              { summary: batch.summary },
            );
          }

          const revert = await this.apply(
            tx,
            batch,
            evaluation.plan,
            confirmInvalidation,
            actor,
            now,
          );
          const summary = { ...batch.summary, revert };
          const committed = await tx.updateBatch(batch.id, "preview", {
            status: "committed",
            committedAt: now,
            summary: toJson(summary),
            ...(revert.tournamentId ? { tournamentId: revert.tournamentId } : {}),
          });
          if (!committed) throw conflict("already_committed", "Cet import est déjà validé.");
          await this.audit.record(
            {
              actorId: actor.id,
              action: "import.committed",
              target: `import:${batch.id}`,
              after: toJson({
                tournamentId: revert.tournamentId ?? batch.tournamentId,
                stageId: batch.stageId,
                kind: batch.kind,
                format: batch.format,
                rowCount: batch.rowCount,
                fileSha256: batch.fileSha256,
                counts: this.counts(evaluation.plan),
                confirmInvalidation,
              }),
            },
            tx.db,
          );
          return (await tx.lockBatch(batch.id))!;
        },
        { timeoutMs: this.config.transactionTimeoutMs },
      );
      return this.view(batch);
    } catch (e) {
      if (e instanceof ConcurrentWriteError) {
        throw conflict("concurrent_write", "Le tournoi vient d'être modifié : renvoie le fichier.");
      }
      throw e;
    }
  }

  /** Applique le plan par les services existants ; renvoie de quoi revenir en arrière. */
  private async apply(
    tx: ImportsTransaction,
    batch: StoredBatch,
    plan: Plan,
    confirmInvalidation: boolean,
    actor: AuthUser,
    now: Date,
  ): Promise<RevertData> {
    const references = { importBatchId: batch.id };
    switch (plan.kind) {
      case "participants": {
        const teamIds = await tx.createTeams(batch.tournamentId!, batch.id, plan.teams);
        return { teamIds };
      }
      case "tournament": {
        const tournament = await this.tournaments.createFromImport(
          tx.db,
          plan.tournament,
          actor,
          batch.id,
        );
        const teamIds = await tx.createTeams(tournament.id, batch.id, plan.teams);
        return { tournamentId: tournament.id, teamIds };
      }
      case "seeding": {
        const stage = await tx.matches.loadStage(plan.stageId);
        if (!stage) throw stageNotFound();
        const before = seedingOf(stage.settings);
        await this.qualification.setSeedingIn(
          tx.qualification,
          plan.stageId,
          { mode: "MANUAL", order: plan.order, confirmInvalidation },
          actor,
        );
        return { seeding: { stageId: plan.stageId, ...before } };
      }
      case "results": {
        const stage = await tx.matches.loadStage(plan.stageId);
        if (!stage || !isEliminationFormat(stage.format)) throw stageNotFound();
        const base = resolveStageHistory(stage, stage.format);
        const entries: NonNullable<RevertData["results"]>["entries"] = [];
        for (const step of plan.planned) {
          const previousEventId = base.applied.get(step.matchId)?.id ?? null;
          let eventId: string | null;
          if (step.action === "enter") {
            ({ eventId } = await this.matches.enterResultIn(
              tx.matches,
              plan.stageId,
              step.matchId,
              { games: step.games! },
              actor,
              { now, references },
            ));
          } else if (step.action === "correct") {
            ({ eventId } = await this.matches.correctResultIn(
              tx.matches,
              plan.stageId,
              step.matchId,
              {
                games: step.games!,
                reason: `Import de fichier (lot ${batch.id})`,
                confirmInvalidation,
              },
              actor,
              { now, references },
            ));
          } else {
            ({ eventId } = await this.forfeits.forfeitIn(
              tx.forfeits,
              step.matchId,
              {
                ...step.forfeit!,
                reason: undefined, // comme un forfait saisi sans motif : la référence du lot suffit
                confirmInvalidation,
              },
              actor,
              references,
            ));
          }
          if (eventId) entries.push({ matchId: step.matchId, eventId, previousEventId });
        }
        return { results: { stageId: plan.stageId, entries } };
      }
    }
  }

  private counts(plan: Plan): Record<string, number> {
    switch (plan.kind) {
      case "participants":
        return { teams: plan.teams.length };
      case "tournament":
        return { tournaments: 1, teams: plan.teams.length };
      case "seeding":
        return { teams: plan.order.length };
      case "results":
        return {
          entered: plan.planned.filter((p) => p.action === "enter").length,
          corrected: plan.planned.filter((p) => p.action === "correct").length,
          forfeits: plan.planned.filter((p) => p.action === "forfeit").length,
        };
    }
  }

  // --- Annulation, retour arrière, expiration ---------------------------------------------

  /** DELETE /imports/:id : annulation avant validation ; lignes effacées. */
  async cancel(id: string, actor: AuthUser): Promise<void> {
    await this.repo.transaction(async (tx) => {
      const batch = await tx.lockBatch(id);
      if (!batch) throw batchNotFound();
      this.assertReader(batch, actor);
      this.assertPreview(batch, "annuler");
      await this.finish(tx, batch, "cancelled", actor.id);
    });
  }

  /** POST /imports/:id/revert : annulation après validation, quand l'état le permet. */
  async revert(
    id: string,
    confirmInvalidation: boolean,
    actor: AuthUser,
  ): Promise<ImportBatchView> {
    const batch = await this.repo.transaction(
      async (tx) => {
        const batch = await tx.lockBatch(id);
        if (!batch) throw batchNotFound();
        this.assertReader(batch, actor);
        if (batch.status !== "committed") {
          throw conflict(
            "not_committed",
            batch.status === "preview"
              ? "Cet import n'est pas validé : annule l'aperçu (DELETE /imports/{id})."
              : "Cet import n'est plus validé : rien à annuler.",
          );
        }
        const revert = (batch.summary.revert ?? {}) as RevertData;
        const now = this.clock.now();
        const details = await this.undo(tx, batch, revert, confirmInvalidation, actor, now);
        const ok = await tx.updateBatch(batch.id, "committed", {
          status: "reverted",
          revertedAt: now,
          ...(batch.kind === "tournament" ? { tournamentId: null } : {}),
        });
        if (!ok) throw conflict("already_reverted", "Cet import est déjà annulé.");
        await this.audit.record(
          {
            actorId: actor.id,
            action: "import.reverted",
            target: `import:${batch.id}`,
            after: toJson({
              tournamentId: batch.tournamentId,
              stageId: batch.stageId,
              kind: batch.kind,
              confirmInvalidation,
              ...details,
            }),
          },
          tx.db,
        );
        return (await tx.lockBatch(batch.id))!;
      },
      { timeoutMs: this.config.transactionTimeoutMs },
    );
    return this.view(batch);
  }

  private async undo(
    tx: ImportsTransaction,
    batch: StoredBatch,
    revert: RevertData,
    confirmInvalidation: boolean,
    actor: AuthUser,
    now: Date,
  ): Promise<Record<string, unknown>> {
    const unsafe = (message: string) => conflict("revert_unsafe", message);
    switch (batch.kind) {
      case "participants": {
        const t = await tx.lockTournament(batch.tournamentId!);
        if (!t) throw tournamentNotFound();
        if (await tx.isGenerated(t.id)) {
          throw unsafe("Une phase est déjà générée : les équipes importées y jouent.");
        }
        return { deletedTeams: await tx.deleteBatchTeams(batch.id) };
      }
      case "tournament": {
        const tournamentId = revert.tournamentId ?? batch.tournamentId;
        if (!tournamentId) return { deletedTournament: null };
        const t = await tx.lockTournament(tournamentId);
        if (!t) return { deletedTournament: null };
        if (await tx.isGenerated(t.id)) {
          throw unsafe("Une phase du tournoi est déjà générée : supprime-le à la main si besoin.");
        }
        if (await tx.hasActivity(t.id)) {
          throw unsafe("Le tournoi a des inscriptions ou des pronostics : il n'est pas supprimé.");
        }
        await tx.deleteTournament(t.id);
        return { deletedTournament: t.id };
      }
      case "seeding": {
        const seeding = revert.seeding;
        if (!seeding) throw unsafe("Rien à restaurer pour ce seeding.");
        const t = await tx.lockTournament(batch.tournamentId!);
        if (!t) throw tournamentNotFound();
        if (!(await tx.matches.lockStage(seeding.stageId))) throw stageNotFound();
        const stage = await tx.matches.loadStage(seeding.stageId);
        if (!stage) throw stageNotFound();
        if (stage.matches.length > 0) {
          throw unsafe(
            "La phase est déjà générée : change son seeding par PUT /stages/{stageId}/seeding " +
              "(regénération et invalidations signalées).",
          );
        }
        await this.qualification.setSeedingIn(
          tx.qualification,
          seeding.stageId,
          seeding.mode === "MANUAL" && seeding.order
            ? { mode: "MANUAL", order: seeding.order, confirmInvalidation }
            : { mode: "AUTO", confirmInvalidation },
          actor,
        );
        return { restoredMode: seeding.mode };
      }
      case "results": {
        const results = revert.results;
        if (!results || results.entries.length === 0) return { compensated: 0 };
        await this.lockEditable(tx, batch.tournamentId!);
        if (!(await tx.matches.lockStage(results.stageId))) throw stageNotFound();
        const stage = await tx.matches.loadStage(results.stageId);
        if (!stage || !isEliminationFormat(stage.format)) throw stageNotFound();
        const format: EliminationFormat = stage.format;

        // Sûr seulement si l'événement du lot est toujours le dernier de chacun de ses matchs
        for (const entry of results.entries) {
          const events = stage.events.filter((e) => e.matchId === entry.matchId);
          if (events.at(-1)?.id !== entry.eventId) {
            throw unsafe(
              "Un résultat importé a été modifié depuis (saisie, correction, forfait ou litige) : " +
                "corrige ce match par POST /matches/{id}/result/correct.",
            );
          }
        }
        // Événements de compensation, du dernier match joué au premier : l'historique reste
        const reason = `Retour arrière de l'import (lot ${batch.id})`;
        const first = nextEventDate(stage.events, now).getTime();
        const compensations: StoredResultEvent[] = [...results.entries]
          .reverse()
          .map((entry, i) => {
            const previous = entry.previousEventId
              ? stage.events.find((e) => e.id === entry.previousEventId)
              : undefined;
            return {
              id: `retour-${i}`,
              matchId: entry.matchId,
              type: previous ? "CORRECTED" : "VOIDED",
              source: "INTERNAL",
              actorId: actor.id,
              createdAt: new Date(first + i),
              payload: previous
                ? {
                    ...(previous.payload as Record<string, unknown>),
                    reason,
                    importBatchId: batch.id,
                  }
                : { reason, importBatchId: batch.id },
            };
          });
        const simulated = resolveStageHistory(stage, format, compensations);
        const touched = new Set(results.entries.map((e) => e.matchId));
        const impacts = invalidations(stage.matches, simulated).filter(
          (x) => !touched.has(x.matchId),
        );
        if (impacts.length > 0 && !confirmInvalidation) {
          throw conflict(
            "invalidation_required",
            `Ce retour arrière invalide ${impacts.length} résultat(s) en aval. Renvoie la requête ` +
              "avec confirmInvalidation: true pour les remettre à zéro.",
            { impacts },
          );
        }
        let lastId: string | null = null;
        for (const c of compensations) {
          lastId = await tx.matches.createResultEvent({
            matchId: c.matchId,
            actorId: actor.id,
            type: c.type as "CORRECTED" | "VOIDED",
            source: "INTERNAL",
            createdAt: c.createdAt,
            payload: toJson(c.payload),
          });
        }
        const out = await this.recomputer.recompute(tx.matches, results.stageId, format, {
          actorId: actor.id,
          eventId: lastId,
        });
        return {
          compensated: compensations.length,
          invalidated: out.invalidated.map((i) => i.matchId),
        };
      }
    }
  }

  /** Passe un aperçu à l'état final (annulé ou expiré) : lignes effacées, trace d'audit. */
  private async finish(
    tx: ImportsTransaction,
    batch: StoredBatch,
    status: "cancelled" | "expired",
    actorId: string | null,
    extra: Record<string, unknown> = {},
  ): Promise<boolean> {
    const ok = await tx.updateBatch(batch.id, "preview", {
      status,
      ...(status === "cancelled" ? { cancelledAt: this.clock.now() } : {}),
    });
    if (!ok) return false;
    await this.audit.record(
      {
        actorId,
        action: status === "cancelled" ? "import.cancelled" : "import.expired",
        target: `import:${batch.id}`,
        after: toJson({ tournamentId: batch.tournamentId, kind: batch.kind, ...extra }),
      },
      tx.db,
    );
    return true;
  }

  /** Tâche planifiée : expire les aperçus échus (lignes effacées). Idempotente. */
  async expireDue(limit = 100): Promise<number> {
    const now = this.clock.now();
    const due = await this.repo.expiredPreviews(now, limit);
    let expired = 0;
    for (const { id } of due) {
      const done = await this.repo.transaction(async (tx) => {
        const batch = await tx.lockBatch(id);
        if (!batch || batch.status !== "preview" || batch.expiresAt.getTime() > now.getTime()) {
          return false;
        }
        return this.finish(tx, batch, "expired", null);
      });
      if (done) expired++;
    }
    if (expired > 0) this.logger.log({ event: "import.expired", count: expired });
    return expired;
  }

  // --- Évaluation (règles, empreinte, plan) ---------------------------------------------

  private async evaluate(
    tx: ImportsTransaction,
    input: {
      kind: ImportKind;
      tournamentId: string | null;
      stageId: string | null;
      documentStageId: string | null;
      allowCorrections: boolean;
      tournament: CreateTournamentInput | null;
      rows: SourceRow[];
      actorId: string;
      now: Date;
    },
  ): Promise<Evaluation> {
    const base = (
      rows: SourceRow[],
    ): Pick<ImportSummary, "validRows" | "errorRows" | "warnings"> => ({
      validRows: rows.filter(isValid).length,
      errorRows: rows.filter((r) => !isValid(r)).length,
      warnings: rows.reduce((n, r) => n + r.warnings.length, 0),
    });
    const rows = input.rows;

    if (input.kind === "tournament") {
      const tournament = input.tournament!;
      const blocking: ImportIssue[] = [];
      const gameExists = await tx.gameExists(tournament.gameId);
      if (!gameExists) {
        blocking.push(
          error("unknown_game", "Jeu introuvable : choisis un jeu déclaré par l'administrateur.", {
            path: "tournament.gameId",
          }),
        );
      }
      const plan = checkParticipants(rows as SourceRow<ParticipantRow>[], {
        capacity: tournament.capacity,
        occupied: 0,
        existing: [],
        hasCheckIn: false,
      });
      return {
        stateVersion: fingerprint({ kind: "tournament", gameExists }),
        rows,
        blocking,
        summary: {
          ...base(rows),
          tournament: {
            name: tournament.name,
            stages: tournament.stages.length,
            participants: plan.create.length,
          },
        },
        requiresConfirmation: false,
        plan: { kind: "tournament", tournament, teams: plan.create.map(newTeam) },
      };
    }

    const t = await this.lockEditable(tx, input.tournamentId!);

    if (input.kind === "participants") {
      if (await tx.isGenerated(t.id)) {
        throw conflict(
          "already_generated",
          "Une phase est déjà générée : les participants s'importent avant la génération de la " +
            "première phase.",
        );
      }
      const teams = await tx.teams(t.id);
      const occupied = await tx.occupied(t.id);
      const plan = checkParticipants(rows as SourceRow<ParticipantRow>[], {
        capacity: t.capacity,
        occupied,
        existing: teams,
        hasCheckIn: t.hasCheckIn,
      });
      return {
        stateVersion: fingerprint({
          kind: "participants",
          capacity: t.capacity,
          hasCheckIn: t.hasCheckIn,
          occupied,
          teams: teams.map((x) => [x.id, teamNameKey(x.name), x.seed, x.externalId]),
        }),
        rows,
        blocking: [],
        summary: {
          ...base(rows),
          participants: {
            create: plan.create.length,
            checkedIn: plan.create.filter((x) => x.checkedIn).length,
            seeded: plan.create.filter((x) => x.seed !== null).length,
            capacity: t.capacity,
            occupiedAfter: plan.occupiedAfter,
          },
        },
        requiresConfirmation: false,
        plan: { kind: "participants", teams: plan.create.map(newTeam) },
      };
    }

    const stageId = input.stageId!;
    if (!(await tx.matches.lockStage(stageId))) throw stageNotFound();
    const stage = await tx.matches.loadStage(stageId);
    if (!stage || stage.tournament.id !== t.id) throw stageNotFound();
    const teams = await tx.teams(t.id);

    if (input.kind === "seeding") {
      const blocking: ImportIssue[] = [];
      if (input.documentStageId !== null && input.documentStageId !== stageId) {
        blocking.push(
          error("stage_mismatch", "« stageId » du fichier ne désigne pas la phase de cet import.", {
            path: "stageId",
          }),
        );
      }
      const order = this.checkSeeding(
        rows as SourceRow<SeedingRow>[],
        new TeamIndex(teams),
        blocking,
      );
      const stages = await tx.qualification.stagesOf(t.id);
      const snapshots = await Promise.all(stages.map((s) => tx.matches.loadStage(s.id)));
      return {
        stateVersion: fingerprint({
          kind: "seeding",
          stageId,
          stages: snapshots.flatMap((s) => (s ? [stageState(s)] : [])),
          teams: teams.map((x) => [x.id, x.seed, x.checkedIn]),
        }),
        rows,
        blocking,
        summary: {
          ...base(rows),
          seeding: {
            stageId,
            teams: order.length,
            regenerates: stage.matches.length > 0,
            bracketPredictions: await tx.countBracketPredictions(stageId),
          },
        },
        requiresConfirmation: false,
        plan: { kind: "seeding", stageId, order },
      };
    }

    // Résultats
    const blocking: ImportIssue[] = [];
    if (!isEliminationFormat(stage.format)) {
      for (const row of rows) {
        if (isValid(row)) {
          row.errors.push(
            error(
              "format_unsupported",
              "Format de phase pas encore pris en charge par la saisie des résultats (#35) : seules " +
                "l'élimination simple et l'élimination double le sont.",
              row.path !== null ? { path: row.path } : { line: row.line },
            ),
          );
        }
      }
    } else if (stage.matches.length === 0) {
      blocking.push(
        error("match_not_ready", "La phase n'a pas encore de matchs : génère-la d'abord."),
      );
    }
    const format = isEliminationFormat(stage.format) ? stage.format : null;
    const needsPlayers = (rows as SourceRow<ResultRow>[]).some((r) =>
      r.data?.games?.some((g) => Object.keys(g.stats).length > 0),
    );
    const players = new Map<string, string[]>();
    if (needsPlayers) {
      for (const team of teams) players.set(team.id, await tx.matches.playerIds([team.id]));
    }
    const plan =
      format && blocking.length === 0
        ? simulateResults(rows as SourceRow<ResultRow>[], {
            stage,
            format,
            teams,
            definitions: await tx.matches.statDefinitions(t.gameId),
            playersOf: (id) => players.get(id) ?? [],
            allowCorrections: input.allowCorrections,
            actorId: input.actorId,
            now: input.now,
          })
        : null;
    const touched = [
      ...(plan?.planned.map((p) => p.matchId) ?? []),
      ...(plan?.invalidates.map((i) => i.matchId) ?? []),
    ];
    const stages = await tx.qualification.stagesOf(t.id);
    const staleStages: string[] = [];
    if (plan && plan.planned.length > 0) {
      for (const s of stages.filter((x) => x.order > stage.order)) {
        const later = await tx.matches.loadStage(s.id);
        if (later && later.matches.length > 0) staleStages.push(s.id);
      }
    }
    return {
      stateVersion: fingerprint({
        kind: "results",
        allowCorrections: input.allowCorrections,
        stage: stageState(stage),
        teams: teams.map((x) => [x.id, teamNameKey(x.name), x.externalId]),
      }),
      rows,
      blocking,
      summary: {
        ...base(rows),
        results: {
          stageId,
          entered: plan?.matches.filter((m) => m.action === "enter").length ?? 0,
          corrected: plan?.matches.filter((m) => m.action === "correct").length ?? 0,
          forfeits: plan?.matches.filter((m) => m.action === "forfeit").length ?? 0,
          matches: plan?.matches ?? [],
          invalidates: (plan?.invalidates ?? []).map((i) => ({
            matchId: i.matchId,
            round: i.round,
            number: i.number,
            message: i.message,
          })),
          predictions: await tx.countPredictions(touched),
          bracketPredictions: plan ? await tx.countBracketPredictions(stageId) : 0,
          staleStages,
        },
      },
      requiresConfirmation: plan?.requiresConfirmation ?? false,
      plan: { kind: "results", stageId, planned: plan?.planned ?? [] },
    };
  }

  /** Rangs 1..N sans trou ni doublon, équipes désignées sans ambiguïté et une seule fois. */
  private checkSeeding(
    rows: SourceRow<SeedingRow>[],
    index: TeamIndex,
    blocking: ImportIssue[],
  ): string[] {
    const at = (row: SourceRow, column: string) =>
      row.path !== null ? { path: `${row.path}.${column}`, column } : { line: row.line, column };
    const ranks = new Set<number>();
    const teams = new Set<string>();
    const order: { rank: number; teamId: string }[] = [];
    for (const row of rows) {
      const data = row.data;
      if (!data || row.errors.length > 0) continue;
      if (ranks.has(data.rank)) {
        row.errors.push(error("duplicate_rank", `Rang ${data.rank} en double.`, at(row, "rank")));
        continue;
      }
      ranks.add(data.rank);
      const found = index.find(data.team);
      if (found.kind !== "found") {
        row.errors.push(
          error(
            found.kind === "ambiguous" ? "ambiguous_team" : "unknown_team",
            found.kind === "ambiguous"
              ? `${found.count} équipes portent ce nom : désigne-la par sa référence externe ou son identifiant.`
              : "Équipe inconnue dans ce tournoi (identifiant, référence externe ou nom).",
            { ...at(row, "team"), value: data.team },
          ),
        );
        continue;
      }
      if (teams.has(found.team.id)) {
        row.errors.push(
          error("duplicate_team", "Cette équipe figure déjà plus haut dans le fichier.", {
            ...at(row, "team"),
            value: data.team,
          }),
        );
        continue;
      }
      teams.add(found.team.id);
      order.push({ rank: data.rank, teamId: found.team.id });
    }
    const max = Math.max(0, ...rows.flatMap((r) => (r.data ? [r.data.rank] : [])));
    const missing: number[] = [];
    for (let rank = 1; rank <= max && missing.length < 10; rank++)
      if (!ranks.has(rank)) missing.push(rank);
    if (missing.length > 0) {
      blocking.push(
        error(
          "rank_gap",
          `Rangs attendus de 1 à ${max} sans trou : il manque ${missing.join(", ")}.`,
        ),
      );
    }
    return order.sort((a, b) => a.rank - b.rank).map((x) => x.teamId);
  }

  /**
   * Effets exacts d'un seeding : le chemin de #43 exécuté dans une transaction ANNULÉE à la fin
   * (aucune écriture ne reste). Ses refus deviennent des erreurs de l'aperçu.
   */
  private async seedingEffects(evaluation: Evaluation, actor: AuthUser): Promise<void> {
    const plan = evaluation.plan as Extract<Plan, { kind: "seeding" }>;
    const rollback = Symbol("rollback");
    let outcome: Awaited<ReturnType<QualificationService["setSeedingIn"]>> | null = null;
    try {
      await this.repo.transaction(async (tx) => {
        outcome = await this.qualification.setSeedingIn(
          tx.qualification,
          plan.stageId,
          { mode: "MANUAL", order: plan.order, confirmInvalidation: true },
          actor,
        );
        throw rollback;
      });
    } catch (e) {
      if (e === rollback) {
        // Annulé comme prévu
      } else if (e instanceof HttpException) {
        const body = e.getResponse() as {
          message?: unknown;
          errors?: { field: string; message: string }[];
        };
        const fieldErrors = body.errors ?? [];
        const sorted = evaluation.rows
          .filter(isValid)
          .sort((a, b) => (a.data as SeedingRow).rank - (b.data as SeedingRow).rank);
        if (fieldErrors.length > 0) {
          for (const fe of fieldErrors) {
            const index = /^order\.(\d+)$/u.exec(fe.field);
            const row = index ? sorted[Number(index[1])] : undefined;
            const issue = error(
              index ? "unexpected_team" : "missing_team",
              fe.message,
              row
                ? row.path !== null
                  ? { path: `${row.path}.team`, column: "team" }
                  : { line: row.line, column: "team" }
                : {},
            );
            if (row) row.errors.push(issue);
            else evaluation.blocking.push(issue);
          }
        } else {
          evaluation.blocking.push(
            error(
              "seeding_refused",
              typeof body.message === "string" ? body.message : "Seeding refusé par la phase.",
            ),
          );
        }
        evaluation.summary.validRows = evaluation.rows.filter(isValid).length;
        evaluation.summary.errorRows = evaluation.rows.filter((r) => !isValid(r)).length;
        return;
      } else {
        throw e;
      }
    }
    const generation = (outcome as Awaited<ReturnType<QualificationService["setSeedingIn"]>> | null)
      ?.generation;
    if (generation) {
      const { bracketPredictions, matchPredictions } = generation.invalidated;
      if (bracketPredictions + matchPredictions > 0) evaluation.requiresConfirmation = true;
    }
  }

  // --- Lecture et garde-fous ----------------------------------------------------------------

  private async lockEditable(
    tx: ImportsTransaction,
    tournamentId: string,
  ): Promise<ImportTournament> {
    const t = await tx.lockTournament(tournamentId);
    if (!t) throw tournamentNotFound();
    if (t.readOnly || t.source !== "internal") {
      throw conflict(
        "imported",
        "Ce tournoi est importé (start.gg), en lecture seule : ses données viennent de la source.",
      );
    }
    return t;
  }

  /** Lecture et actions réservées à un administrateur (le rôle est vérifié par la route). */
  private assertReader(batch: StoredBatch, actor: AuthUser): void {
    if (actor.role !== "admin") throw new ForbiddenException("Réservé aux administrateurs.");
    void batch;
  }

  private assertPreview(batch: StoredBatch, verb: string): void {
    if (batch.status === "preview") return;
    const messages: Record<string, string> = {
      committed: "Cet import est déjà validé.",
      cancelled: "Cet aperçu a été annulé.",
      expired: "Cet aperçu a expiré : renvoie le fichier.",
      reverted: "Cet import a été annulé après validation.",
    };
    throw conflict(
      batch.status === "committed" ? "already_committed" : `batch_${batch.status}`,
      messages[batch.status] ?? `Impossible de ${verb} cet import.`,
    );
  }

  private view(batch: StoredBatch): ImportBatchView {
    const stored = batch.rows as unknown as StoredRows | null;
    const summary = { ...(batch.summary as unknown as ImportSummary) } as ImportSummary & {
      revert?: unknown;
    };
    delete summary.revert;
    return {
      id: batch.id,
      tournamentId: batch.tournamentId,
      kind: batch.kind,
      format: batch.format,
      stageId: batch.stageId,
      allowCorrections: batch.allowCorrections,
      status: batch.status,
      createdAt: batch.createdAt.toISOString(),
      expiresAt: batch.expiresAt.toISOString(),
      committedAt: batch.committedAt?.toISOString() ?? null,
      cancelledAt: batch.cancelledAt?.toISOString() ?? null,
      revertedAt: batch.revertedAt?.toISOString() ?? null,
      fileSha256: batch.fileSha256,
      fileSize: batch.fileSize,
      rowCount: batch.rowCount,
      errorCount: batch.errorCount,
      warningCount: stored?.warningCount ?? summary.warnings ?? 0,
      issues: stored?.issues ?? [],
      issuesTruncated: stored ? stored.issueTotal > stored.issues.length : false,
      rows: stored?.view ?? null,
      summary,
      requiresConfirmation: batch.status === "preview" && (stored?.requiresConfirmation ?? false),
      canCommit: batch.status === "preview" && (stored?.canCommit ?? false),
    };
  }
}

const newTeam = (row: ParticipantRow & { checkedIn: boolean }): NewImportTeam => ({
  name: row.name,
  nameKey: teamNameKey(row.name),
  seed: row.seed,
  externalId: row.externalRef,
  checkedIn: row.checkedIn,
});
