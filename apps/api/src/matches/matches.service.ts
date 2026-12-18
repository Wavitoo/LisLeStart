import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  computeMatchOutcome,
  gamesToWin,
  MatchResultError,
  validateMatchGameStats,
  type ResultPayload,
  type StatDefinitionInput,
} from "@lislestart/engine";
import type {
  AuthUser,
  PredictionMode,
  StageQualificationSettings,
  StageSeedingMode,
} from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { AuditService, type AuditAction } from "../audit/audit.service";
import { CheckInGate } from "../check-in/check-in.gate";
import { ConnectorRegistry } from "../connectors/connector.registry";
import { qualificationFields } from "../qualification/stage-settings";
import { sourceAttribution, type AttributionFields } from "../connectors/source-attribution";
import {
  generateMatches,
  invalidations,
  isEliminationFormat,
  matchKey,
  planStage,
  type EliminationFormat,
  type EngineState,
  type InvalidationImpact,
  type ResolvedStage,
} from "./bracket";
import { isImportedStage, resolveImportedStage } from "./imported-bracket";
import {
  ConcurrentWriteError,
  MatchesRepository,
  type MatchesTransaction,
  type ResultEventRecord,
  type StageFormatName,
  type StageSnapshot,
  type StoredGame,
  type StoredMatch,
  type StoredResultEvent,
} from "./matches.repository";
import type { CorrectResultInput, EnterResultInput, GameInput } from "./matches.schemas";
import {
  engineCall,
  nextEventDate,
  resolveStageHistory,
  StageRecomputeService,
  toJson,
} from "./stage-recompute.service";
import { assertTeamsComplete } from "./incomplete-teams";

/**
 * Match tel que renvoyé par l'API : la ligne en base, enrichie de l'état calculé par le moteur.
 * Match importé : `source`, `sourceUrl` et `attribution` en plus (mention d'origine, #56).
 */
export interface MatchView extends Omit<StoredMatch, "games">, AttributionFields {
  bracket: "winners" | "losers" | "grand_final" | null;
  bracketRound: number;
  state: EngineState;
  winnerId: string | null;
  games: StoredGame[];
  /**
   * Champs de #45, présents seulement quand ils s'appliquent (réponse inchangée sinon) :
   * - `outcome` : forfait, double forfait ou victoire d'office (`walkover`) ;
   * - `forfeitingTeamId` : équipe forfait ou disqualifiée qui perd d'office (null : double) ;
   * - `disqualifiedTeamIds` : équipes du match disqualifiées ;
   * - `lateness` : retards signalés (informatifs, sans effet sur le résultat).
   */
  outcome?: "forfeit" | "double_forfeit" | "walkover";
  forfeitingTeamId?: string | null;
  disqualifiedTeamIds?: string[];
  lateness?: LateMarkerView[];
}

/** Retard signalé sur un match (#45) : horodatage du serveur, jamais de pseudo. */
export interface LateMarkerView {
  eventId: string;
  teamId: string;
  reportedAt: Date;
  expectedDelayMinutes: number | null;
  note: string | null;
}

/** Retards signalés sur un match, depuis les événements d'équipe de l'étape (#45). */
export function latenessOf(stage: StageSnapshot, matchId: string): LateMarkerView[] {
  return (stage.teamEvents ?? [])
    .filter((e) => e.type === "LATE" && e.matchId === matchId)
    .map((e) => {
      const p = (e.payload ?? {}) as { note?: unknown; expectedDelayMinutes?: unknown };
      return {
        eventId: e.id,
        teamId: e.teamId,
        reportedAt: e.createdAt,
        expectedDelayMinutes:
          typeof p.expectedDelayMinutes === "number" ? p.expectedDelayMinutes : null,
        note: typeof p.note === "string" ? p.note : null,
      };
    });
}

/** Ajoute les retards d'un match à sa vue, seulement s'il y en a. */
export function withLateness(view: MatchView, stage: StageSnapshot): MatchView {
  const lateness = latenessOf(stage, view.id);
  return lateness.length > 0 ? { ...view, lateness } : view;
}

export interface StageMatchesView extends AttributionFields {
  stageId: string;
  /** Mode de pronostic de la phase (#53) ; toujours renseigné par la base. */
  predictionMode?: PredictionMode;
  /** Élimination ; une étape importée peut aussi être en poules ou en ronde suisse. */
  format: StageFormatName;
  /**
   * Règle de qualification et mode de seeding (#43) : présents seulement sur une phase configurée
   * par les qualifications ou le seeding (champs absents sinon : réponse inchangée).
   */
  qualification?: StageQualificationSettings | null;
  seedingMode?: StageSeedingMode;
  championId: string | null;
  /** Équipes disqualifiées de la phase (#45) ; absent s'il n'y en a aucune. */
  disqualifiedTeamIds?: string[];
  matches: MatchView[];
}

export interface EnterResultView {
  match: MatchView;
  /** Tous les matchs réécrits par ce résultat, celui saisi compris (pour le front). */
  updated: MatchView[];
}

/** Références d'un résultat (payload et journal d'audit) : d'où vient la saisie. */
export type ResultReferences =
  { declarationIds: string[] } | { disputeId: string } | { importBatchId: string };

/** Résultat à enregistrer par `MatchesService.recordResult`. */
export interface RecordResultInput {
  stage: StageSnapshot;
  match: StoredMatch;
  format: EliminationFormat;
  /** Occupants des deux emplacements, dans l'ordre du match. */
  participants: [string, string];
  games: GameInput[];
  actorId: string;
  /** ENTERED : administrateur (#35, décision sur un litige) ; CONFIRMED : double confirmation. */
  type: "ENTERED" | "CONFIRMED";
  /** Heure du serveur, lue sous le verrou. */
  now: Date;
  /**
   * Références ajoutées au payload et au journal : déclarations ou litige (#44), lot d'import de
   * fichier (#47).
   */
  references?: ResultReferences;
  /** Action du journal d'audit ; « score.entered » par défaut. */
  auditAction?: AuditAction;
}

export interface CorrectResultView {
  match: MatchView;
  /** Matchs réécrits par le recalcul, le match corrigé compris. */
  changed: MatchView[];
  /** Résultats remis à zéro (leurs événements restent dans l'historique). */
  invalidated: InvalidationImpact[];
}

export interface RecomputeView {
  stageId: string;
  changed: MatchView[];
  invalidated: InvalidationImpact[];
}

export type ResultEventView = ResultEventRecord;

const stageNotFound = () => new NotFoundException("Étape introuvable.");
const matchNotFound = () => new NotFoundException("Match introuvable.");

const conflict = (message: string) => new ConflictException(message);

const badRequest = (errors: FieldError[]) =>
  new BadRequestException({ statusCode: 400, message: "Résultat refusé.", errors });

const FORMAT_LABEL: Record<StageSnapshot["format"], string> = {
  single_elimination: "élimination simple",
  double_elimination: "élimination double",
  round_robin: "poules",
  swiss: "ronde suisse",
  free_for_all: "FFA",
};

function assertEditable(stage: StageSnapshot): EliminationFormat {
  if (stage.tournament.readOnly || stage.tournament.source !== "internal") {
    throw conflict(
      "Ce tournoi est importé, en lecture seule : ses résultats viennent de la source.",
    );
  }
  return assertFormat(stage);
}

/** Mode de pronostic de l'étape (#53) ; toujours présent en base (colonne avec défaut). */
const modeField = (stage: StageSnapshot) =>
  stage.predictionMode ? { predictionMode: stage.predictionMode } : {};

export function toView(
  // Champs internes de la planification (#46) : servis par les routes de planification
  { sourceRemovedAt: _removed, lockedAt: _locked, scheduleSource: _source, ...match }: StoredMatch,
  resolved: ResolvedStage,
): MatchView {
  const engine = resolved.matches.get(matchKey(match));
  const ids = match.slots.flatMap((s) => (s.participantId ? [s.participantId] : []));
  const disqualified = ids.filter((id) => resolved.disqualified?.has(id));
  const outcome = engine?.state === "done" ? engine.outcome : undefined;
  return {
    ...match,
    bracket: engine?.bracket ?? null,
    bracketRound: engine?.bracketRound ?? match.round,
    state: engine?.state ?? "pending",
    winnerId: engine?.winnerId ?? null,
    ...(outcome
      ? {
          outcome,
          forfeitingTeamId:
            outcome === "double_forfeit"
              ? null
              : (ids.find((id) => id !== engine?.winnerId) ?? null),
        }
      : {}),
    ...(disqualified.length > 0 ? { disqualifiedTeamIds: disqualified } : {}),
  };
}

const resolveSnapshot = (stage: StageSnapshot, format: EliminationFormat) =>
  resolveStageHistory(stage, format).resolved;

/** Résultat validé, prêt à devenir le payload d'un `ResultEvent`. */
export interface ValidatedResult {
  participants: [string, string];
  winnerId: string;
  gamesWon: [number, number];
  games: StoredGame[];
}

const payloadOf = (result: ValidatedResult, reason?: string): ResultPayload => ({
  participants: result.participants,
  winnerId: result.winnerId,
  gamesWon: result.gamesWon,
  games: result.games,
  ...(reason === undefined ? {} : { reason }),
});

/**
 * Génération des matchs d'une étape, saisie et correction des résultats par l'administrateur.
 * Toute écriture passe par une transaction qui verrouille l'étape. Un résultat est d'abord
 * ajouté à l'historique (`ResultEvent`), puis l'état est recalculé depuis tout l'historique par
 * `StageRecomputeService` : événement, état dérivé et journal d'audit sont enregistrés ensemble
 * ou pas du tout (ADR 0005).
 */
@Injectable()
export class MatchesService {
  constructor(
    private readonly matches: MatchesRepository,
    private readonly audit: AuditService,
    private readonly recomputer: StageRecomputeService,
    /** Absent dans les tests unitaires qui construisent le service à la main. */
    @Optional()
    @Inject(ConnectorRegistry)
    private readonly connectors: ConnectorRegistry | null = null,
    /** Garde-fou du check-in (#32) ; absent dans les tests unitaires. */
    @Optional()
    @Inject(CheckInGate)
    private readonly checkIn: CheckInGate | null = null,
  ) {}

  async listStage(stageId: string): Promise<StageMatchesView> {
    const stage = await this.matches.findStage(stageId);
    if (!stage) throw stageNotFound();
    return this.stageView(stage);
  }

  async get(matchId: string): Promise<MatchView> {
    const stageId = await this.matches.stageIdOfMatch(matchId);
    const stage = stageId ? await this.matches.findStage(stageId) : null;
    const match = stage?.matches.find((m) => m.id === matchId);
    if (!stage || !match) throw matchNotFound();
    if (isImportedStage(stage)) {
      const resolved = engineCall(() => resolveImportedStage(stage)).resolved;
      return { ...toView(match, resolved), ...this.attribution(stage) };
    }
    if (!isEliminationFormat(stage.format)) {
      return {
        ...match,
        bracket: null,
        bracketRound: match.round,
        state: "pending",
        winnerId: null,
      };
    }
    return withLateness(toView(match, resolveSnapshot(stage, stage.format)), stage);
  }

  async matchEvents(matchId: string): Promise<ResultEventView[]> {
    if (!(await this.matches.stageIdOfMatch(matchId))) throw matchNotFound();
    return this.matches.listEvents({ matchId });
  }

  async stageEvents(stageId: string): Promise<ResultEventView[]> {
    if (!(await this.matches.findStage(stageId))) throw stageNotFound();
    return this.matches.listEvents({ stageId });
  }

  async generate(
    stageId: string,
    options: { confirmExcludeUnchecked?: boolean; actorId?: string | null } = {},
  ): Promise<StageMatchesView> {
    // Check-in (#32) : traitement et garde-fou AVANT la transaction de génération (verrou du
    // tournoi puis de l'étape, jamais l'inverse). Sans plage de check-in : rien ne change.
    const before = await this.matches.findStage(stageId);
    if (before?.tournament.hasCheckIn && before.order === 1 && this.checkIn) {
      await this.checkIn.beforeGeneration(before.tournament.id, {
        confirmExcludeUnchecked: options.confirmExcludeUnchecked ?? false,
        actorId: options.actorId ?? null,
      });
    }
    try {
      return await this.matches.transaction(async (tx) => {
        if (!(await tx.lockStage(stageId))) throw stageNotFound();
        const stage = await tx.loadStage(stageId);
        if (!stage) throw stageNotFound();
        const format = assertEditable(stage);
        if (stage.matches.length > 0) {
          throw conflict("Les matchs de cette étape sont déjà générés.");
        }
        if (stage.order !== 1) {
          throw conflict(
            "Seuls les matchs de la première étape se génèrent depuis les inscrits ; les " +
              "suivantes attendent les qualifiés de l'étape précédente.",
          );
        }
        const teams = await tx.teams(stage.tournament.id);
        assertTeamsComplete(await tx.incompleteTeams(stage.tournament.id));
        const rows = engineCall(() => generateMatches(format, teams, stage.settings));
        await tx.createMatches(stageId, rows);
        // Horaires par tour déjà fixés (#46) : recopiés sur les nouveaux matchs
        await tx.applyRoundSchedules?.(stageId);
        const created = await tx.loadStage(stageId);
        if (!created) throw stageNotFound();
        return this.stageView(created);
      });
    } catch (error) {
      if (error instanceof ConcurrentWriteError) {
        throw conflict("Les matchs de cette étape sont déjà générés.");
      }
      throw error;
    }
  }

  async enterResult(
    matchId: string,
    input: EnterResultInput,
    actor: AuthUser,
  ): Promise<EnterResultView> {
    // L'étape d'un match ne change jamais : on peut la lire avant de la verrouiller
    const stageId = await this.matches.stageIdOfMatch(matchId);
    if (!stageId) throw matchNotFound();

    return this.write(async (tx) => {
      // Réponse inchangée : sans l'identifiant de l'événement
      const { eventId, ...view } = await this.enterResultIn(tx, stageId, matchId, input, actor, {
        now: new Date(), // horloge du serveur
      });
      void eventId; // interne : la réponse de #35 reste inchangée
      return view;
    });
  }

  /**
   * Saisie d'un résultat dans une transaction déjà ouverte : le chemin de POST /matches/:id/result
   * (#35), réutilisé tel quel par l'import de fichier (#47), qui ajoute la référence de son lot.
   */
  async enterResultIn(
    tx: MatchesTransaction,
    stageId: string,
    matchId: string,
    input: EnterResultInput,
    actor: Pick<AuthUser, "id">,
    options: { now: Date; references?: ResultReferences },
  ): Promise<EnterResultView & { eventId: string }> {
    // 1. Verrou puis lecture : plus personne ne modifie l'étape jusqu'à la fin
    if (!(await tx.lockStage(stageId))) throw matchNotFound();
    const stage = await tx.loadStage(stageId);
    const match = stage?.matches.find((m) => m.id === matchId);
    if (!stage || !match) throw matchNotFound();
    const format = assertEditable(stage);

    const before = resolveSnapshot(stage, format).matches.get(matchKey(match));
    if (match.status === "done" || match.status === "forfeit" || before?.state === "done") {
      throw conflict(
        before?.isBye
          ? "Ce match est un exempt : le participant présent avance sans jouer."
          : "Ce match a déjà un résultat. Pour le corriger : POST /matches/{id}/result/correct " +
              "(recalcul en cascade, issue #49).",
      );
    }
    if (match.status === "disputed") {
      throw conflict("Ce match est en litige : l'administrateur doit d'abord le trancher.");
    }
    if (!before || before.isBye || before.state === "bye" || before.state === "skipped") {
      throw conflict("Ce match ne se joue pas (exempt ou reset inutile).");
    }
    const [slotA, slotB] = before.slots;
    if (before.state !== "ready" || !slotA?.participantId || !slotB?.participantId) {
      throw conflict(
        "Ce match attend encore un participant : saisis d'abord les tours précédents.",
      );
    }

    // 2-6. Statistiques et issue du BO, historique, recalcul, journal d'audit
    return this.recordResult(tx, {
      stage,
      match,
      format,
      participants: [slotA.participantId, slotB.participantId],
      games: input.games,
      actorId: actor.id,
      type: "ENTERED",
      now: options.now,
      ...(options.references ? { references: options.references } : {}),
    });
  }

  /**
   * Enregistre le résultat d'un match prêt : validation (statistiques, issue du BO), événement
   * ajouté à l'historique, recalcul de l'étape (arbre, points des pronostics) et journal
   * d'audit. Chemin unique de la saisie par l'administrateur (#35), de la double confirmation
   * et des décisions sur un litige (#44). À appeler sous le verrou de l'étape (`tx.lockStage`).
   */
  async recordResult(
    tx: MatchesTransaction,
    input: RecordResultInput,
  ): Promise<EnterResultView & { eventId: string }> {
    const { stage, match, format, participants, actorId, now } = input;

    // 2-3. Statistiques et issue du BO
    const result = await this.validate(tx, stage, match, participants, input.games);

    // 4. Historique des résultats (ADR 0005), daté sous le verrou
    const eventId = await tx.createResultEvent({
      matchId: match.id,
      actorId,
      type: input.type,
      source: "INTERNAL",
      createdAt: nextEventDate(stage.events, now),
      payload: toJson({ ...payloadOf(result), ...input.references }),
    });

    // 5. Recalcul de l'étape depuis l'historique : manches, arbre, statuts
    const out = await this.recomputer.recompute(
      tx,
      stage.id,
      format,
      { actorId, eventId },
      { matchId: match.id, at: now },
    );
    const saved = out.stage.matches.find((m) => m.id === match.id)!;

    // 6. Journal d'audit, dans la même transaction
    await this.audit.record(
      {
        actorId,
        action: input.auditAction ?? "score.entered",
        target: `match:${match.id}`,
        before: { status: match.status, slots: toJson(match.slots) },
        after: {
          status: "done",
          slots: toJson(saved.slots),
          games: toJson(result.games),
          gamesWon: result.gamesWon,
          winnerId: result.winnerId,
          advanced: out.stage.matches
            .filter((m) => m.id !== match.id && out.changed.has(m.id))
            .map((m) => ({ matchId: m.id, round: m.round, number: m.number })),
          ...(input.references ? { eventId, ...input.references } : {}),
        },
      },
      tx.db,
    );

    const resolved = out.resolution.resolved;
    return {
      eventId,
      match: toView(saved, resolved),
      updated: out.stage.matches
        .filter((m) => out.changed.has(m.id))
        .map((m) => toView(m, resolved)),
    };
  }

  /**
   * Validation d'un résultat (statistiques du jeu, issue du BO), sans rien écrire : mêmes règles
   * que la saisie de #35, pour une déclaration de joueur (#44). 400 avec une erreur par champ.
   */
  validateResult(
    tx: MatchesTransaction,
    stage: StageSnapshot,
    match: StoredMatch,
    participants: [string, string],
    games: GameInput[],
  ): Promise<ValidatedResult> {
    return this.validate(tx, stage, match, participants, games);
  }

  async correctResult(
    matchId: string,
    input: CorrectResultInput,
    actor: AuthUser,
  ): Promise<CorrectResultView> {
    const stageId = await this.matches.stageIdOfMatch(matchId);
    if (!stageId) throw matchNotFound();

    return this.write(async (tx) => {
      const { eventId, ...view } = await this.correctResultIn(tx, stageId, matchId, input, actor, {
        now: new Date(),
      });
      void eventId; // interne : la réponse de #49 reste inchangée
      return view;
    });
  }

  /**
   * Correction dans une transaction déjà ouverte : le chemin de POST /matches/:id/result/correct
   * (#49), réutilisé tel quel par l'import de fichier (#47), qui ajoute la référence de son lot.
   */
  async correctResultIn(
    tx: MatchesTransaction,
    stageId: string,
    matchId: string,
    input: CorrectResultInput,
    actor: Pick<AuthUser, "id">,
    options: { now: Date; references?: ResultReferences },
  ): Promise<CorrectResultView & { eventId: string }> {
    // 1. Verrou puis lecture
    if (!(await tx.lockStage(stageId))) throw matchNotFound();
    const stage = await tx.loadStage(stageId);
    const match = stage?.matches.find((m) => m.id === matchId);
    if (!stage || !match) throw matchNotFound();
    const format = assertEditable(stage);

    // 2. Seul un match terminé, avec un résultat appliqué, se corrige
    const current = resolveStageHistory(stage, format);
    const engine = current.resolved.matches.get(matchKey(match));
    const previous = current.applied.get(match.id);
    if (!engine || engine.isBye || engine.state === "bye" || engine.state === "skipped") {
      throw conflict("Ce match ne se joue pas (exempt ou reset inutile) : rien à corriger.");
    }
    if (match.status === "disputed") {
      throw conflict("Ce match est en litige : l'administrateur doit d'abord le trancher.");
    }
    const [slotA, slotB] = engine.slots;
    // Un forfait saisi (#45) se corrige aussi ; une victoire d'office (disqualification), non :
    // elle n'a pas de résultat appliqué (`previous`), on réintègre l'équipe à la place.
    if (
      (match.status !== "done" && match.status !== "forfeit") ||
      engine.state !== "done" ||
      !previous ||
      !slotA?.participantId ||
      !slotB?.participantId
    ) {
      throw conflict(
        "Ce match n'est pas terminé : saisis son résultat avec POST /matches/{id}/result.",
      );
    }

    // 3. Mêmes règles que la saisie
    const result = await this.validate(
      tx,
      stage,
      match,
      [slotA.participantId, slotB.participantId],
      input.games,
    );
    const createdAt = nextEventDate(stage.events, options.now);
    const payload = { ...payloadOf(result, input.reason), ...options.references };

    // 4. Simulation : l'historique plus la correction, sans rien écrire
    const candidate: StoredResultEvent = {
      id: "correction-en-attente",
      matchId: match.id,
      type: "CORRECTED",
      source: "INTERNAL",
      actorId: actor.id,
      createdAt,
      payload,
    };
    const simulated = resolveStageHistory(stage, format, [candidate]);
    const impacts = invalidations(stage.matches, simulated).filter((i) => i.matchId !== match.id);
    if (impacts.length > 0 && !input.confirmInvalidation) {
      throw new ConflictException({
        statusCode: 409,
        code: "invalidation_required",
        message:
          `Cette correction invalide ${impacts.length} résultat(s) en aval. Renvoie la ` +
          "requête avec confirmInvalidation: true pour les remettre à zéro.",
        impacts,
        changed: planStage(stage.matches, simulated, stage.settings).map((u) => u.match.id),
      });
    }

    // 5. Événement CORRECTED (l'ancien reste dans l'historique), puis recalcul
    const eventId = await tx.createResultEvent({
      matchId: match.id,
      actorId: actor.id,
      type: "CORRECTED",
      source: "INTERNAL",
      createdAt,
      payload: toJson(payload),
    });
    const out = await this.recomputer.recompute(tx, stageId, format, {
      actorId: actor.id,
      eventId,
    });
    const saved = out.stage.matches.find((m) => m.id === match.id)!;

    // 6. Journal d'audit : la correction (les invalidations sont tracées par le recalcul)
    await this.audit.record(
      {
        actorId: actor.id,
        action: "score.corrected",
        target: `match:${match.id}`,
        before: toJson({
          eventId: previous.id,
          status: match.status,
          slots: match.slots,
          games: match.games,
          gamesWon: previous.payload.gamesWon,
          winnerId: previous.payload.winnerId,
        }),
        after: toJson({
          eventId,
          reason: input.reason,
          status: saved.status,
          slots: saved.slots,
          games: result.games,
          gamesWon: result.gamesWon,
          winnerId: result.winnerId,
          invalidated: out.invalidated.map((i) => i.matchId),
          ...options.references,
        }),
      },
      tx.db,
    );

    const resolved = out.resolution.resolved;
    return {
      eventId,
      match: toView(saved, resolved),
      changed: out.stage.matches
        .filter((m) => out.changed.has(m.id))
        .map((m) => toView(m, resolved)),
      invalidated: out.invalidated,
    };
  }

  /** Recalcul manuel (et point d'appel des futures synchronisations) : aucun événement ajouté. */
  async recompute(stageId: string, actor: AuthUser): Promise<RecomputeView> {
    return this.write(async (tx) => {
      if (!(await tx.lockStage(stageId))) throw stageNotFound();
      const stage = await tx.loadStage(stageId);
      if (!stage) throw stageNotFound();
      const format = assertFormat(stage);
      const out = await this.recomputer.recompute(tx, stageId, format, {
        actorId: actor.id,
        eventId: null,
      });
      const resolved = out.resolution.resolved;
      return {
        stageId,
        changed: out.stage.matches
          .filter((m) => out.changed.has(m.id))
          .map((m) => toView(m, resolved)),
        invalidated: out.invalidated,
      };
    });
  }

  /** Transaction d'écriture ; une écriture concurrente détectée devient un 409. */
  private async write<T>(fn: (tx: MatchesTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.matches.transaction(fn);
    } catch (error) {
      if (error instanceof ConcurrentWriteError) {
        throw conflict("Ce match vient d'être modifié par ailleurs : recharge-le et réessaie.");
      }
      throw error;
    }
  }

  /** Statistiques (chaque valeur doit exister pour ce jeu et ce match), puis issue du BO. */
  private async validate(
    tx: MatchesTransaction,
    stage: StageSnapshot,
    match: StoredMatch,
    participants: [string, string],
    input: GameInput[],
  ): Promise<ValidatedResult> {
    const definitions = await tx.statDefinitions(stage.tournament.gameId);
    const playerIds = await tx.playerIds(participants);
    const checked = checkResult(definitions, playerIds, match.bestOf, participants, input);
    if ("errors" in checked) throw badRequest(checked.errors);
    return checked.result;
  }

  private stageView(stage: StageSnapshot): StageMatchesView {
    if (isImportedStage(stage)) {
      // Étape importée : structure de la source (jamais régénérée), tous formats importés
      const attribution = this.attribution(stage);
      const resolved = engineCall(() => resolveImportedStage(stage)).resolved;
      return {
        stageId: stage.id,
        ...modeField(stage),
        format: stage.format,
        championId: resolved.championId,
        matches: stage.matches.map((m) => toView(m, resolved)),
        ...attribution,
      };
    }
    const format = assertFormat(stage);
    if (stage.matches.length === 0) {
      return {
        stageId: stage.id,
        ...modeField(stage),
        format,
        ...qualificationFields(stage.settings),
        championId: null,
        matches: [],
      };
    }
    const resolved = resolveSnapshot(stage, format);
    return {
      stageId: stage.id,
      ...modeField(stage),
      format,
      ...qualificationFields(stage.settings),
      championId: resolved.championId,
      // Disqualifiés de la phase (#45) : présent seulement s'il y en a
      ...(resolved.disqualified ? { disqualifiedTeamIds: [...resolved.disqualified].sort() } : {}),
      matches: stage.matches.map((m) => withLateness(toView(m, resolved), stage)),
    };
  }

  /** Mention d'origine d'une étape importée ; vide pour une étape interne. */
  private attribution(stage: StageSnapshot): AttributionFields {
    return sourceAttribution(stage.tournament.source, stage.tournament.sourceSlug, this.connectors);
  }
}

/**
 * Règles d'un résultat saisi (#35), sans rien lire ni écrire : statistiques (chaque valeur doit
 * exister pour ce jeu et ce match), puis issue du BO (complète, aucune manche après la victoire).
 * Les mêmes règles servent à la saisie, à la déclaration (#44) et à l'aperçu d'un import (#47).
 */
export function checkResult(
  definitions: readonly StatDefinitionInput[],
  playerIds: readonly string[],
  bestOf: number,
  participants: [string, string],
  input: readonly GameInput[],
): { result: ValidatedResult } | { errors: FieldError[] } {
  const statErrors = input.flatMap((game, index) =>
    validateMatchGameStats(definitions, game.stats, playerIds).map((message) => ({
      field: `games.${index}.stats`,
      message,
    })),
  );
  if (statErrors.length > 0) return { errors: statErrors };

  let outcome;
  try {
    outcome = computeMatchOutcome(bestOf, input);
  } catch (error) {
    if (error instanceof MatchResultError) {
      const field = error.gameIndex === null ? "games" : `games.${error.gameIndex}`;
      return { errors: [{ field, message: error.message }] };
    }
    throw error;
  }
  if (!outcome.complete) {
    const [a, b] = outcome.gamesWon;
    return {
      errors: [
        {
          field: "games",
          message:
            `Match incomplet : ${a}-${b} en BO${bestOf}, il faut ${gamesToWin(bestOf)} ` +
            "manche(s) gagnée(s) pour terminer le match.",
        },
      ],
    };
  }
  return {
    result: {
      participants,
      winnerId: participants[outcome.winnerSlot!],
      gamesWon: outcome.gamesWon,
      games: input.map((game, index) => ({
        number: index + 1,
        scores: [game.scores[0], game.scores[1]],
        winnerSlot: outcome.gameWinners[index]!,
        stats: game.stats,
      })),
    },
  };
}

function assertFormat(stage: StageSnapshot): EliminationFormat {
  if (!isEliminationFormat(stage.format)) {
    throw conflict(
      `Format « ${FORMAT_LABEL[stage.format]} » pas encore pris en charge : seules l'élimination ` +
        "simple et l'élimination double le sont.",
    );
  }
  return stage.format;
}
