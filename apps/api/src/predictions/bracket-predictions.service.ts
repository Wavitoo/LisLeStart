import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  getPredictionLock,
  isBracketPredictable,
  parsePredictionScoring,
  PredictionScoringError,
  type PredictionScoringSettings,
} from "@lislestart/engine";
import type {
  BracketPickInput,
  MyBracketPrediction,
  PredictionMode,
  StagePredictionModeView,
} from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import {
  checkPicks,
  scorePicks,
  simulatedView,
  stageBracket,
  type StageBracket,
} from "../matches/bracket-structure";
import { stageScoring } from "../matches/prediction-points";
import { engineCall } from "../matches/stage-recompute.service";
import {
  BracketPredictionsRepository,
  type BracketStage,
  type StoredMyBracketPrediction,
} from "./bracket-predictions.repository";

const FORMAT_LABEL: Record<string, string> = {
  round_robin: "en poules",
  swiss: "en ronde suisse",
  free_for_all: "en FFA",
};

type StageLockView = StagePredictionModeView["lock"];

const stageNotFound = () => new NotFoundException("Phase introuvable.");

const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  new ConflictException({ statusCode: 409, message, code, ...extra });

/** Verrou de la phase sur l'heure du serveur : la règle unique de #54 (portée phase). */
function lockOf(stage: BracketStage, now: Date): StageLockView {
  const lock = getPredictionLock({ scope: "stage", now, matches: stage.matches });
  return { open: lock.open, reason: lock.reason, lockAt: lock.lockAt?.toISOString() ?? null };
}

function assertOpen(lock: StageLockView, what: string): void {
  if (!lock.open) {
    throw conflict("PHASE_COMMENCEE", `${what} : la phase a commencé.`, { lockAt: lock.lockAt });
  }
}

/** Arbre de la phase, ou 409 explicite si elle n'en a pas (format) ou pas encore (matchs). */
function requireBracket(stage: BracketStage, what: string): StageBracket {
  if (!isBracketPredictable(stage.format)) {
    throw conflict(
      "FORMAT_SANS_ARBRE",
      `${what} : une phase ${FORMAT_LABEL[stage.format] ?? stage.format} n'a pas d'arbre ; seul ` +
        "le pronostic match par match est permis.",
    );
  }
  const bracket = engineCall(() => stageBracket(stage));
  if (!bracket) {
    throw conflict(
      "PHASE_NON_GENEREE",
      `${what} : les matchs de la phase ne sont pas encore générés (participants inconnus).`,
    );
  }
  return bracket;
}

const includesBracket = (mode: PredictionMode) => mode !== "MATCH";
const includesMatch = (mode: PredictionMode) => mode !== "BRACKET";

const sum = (a: number | null, b: number | null): number | null =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/**
 * Pronostic d'arbre complet (#53) et mode de pronostic des phases. Toute décision (mode, verrou,
 * validité des choix) est prise ici, côté serveur, sur l'horloge injectée : aucune heure du
 * client n'est lue. L'utilisateur vient toujours de la session : aucune méthode ne lit ni ne
 * modifie le pronostic d'un autre.
 */
@Injectable()
export class BracketPredictionsService {
  constructor(
    private readonly repository: BracketPredictionsRepository,
    private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  private modeView(stage: BracketStage, now: Date): StagePredictionModeView {
    let bracketAvailable = false;
    if (isBracketPredictable(stage.format)) {
      bracketAvailable = engineCall(() => stageBracket(stage)) !== null;
    }
    return {
      stageId: stage.id,
      mode: stage.predictionMode,
      format: stage.format,
      bracketAvailable,
      lock: lockOf(stage, now),
      serverTime: now.toISOString(),
    };
  }

  async getMode(stageId: string): Promise<StagePredictionModeView> {
    const stage = await this.repository.stage(stageId);
    if (!stage?.isPublic) throw stageNotFound();
    return this.modeView(stage, this.clock.now());
  }

  /**
   * Change le mode sous verrou exclusif de la phase : les saisies de pronostics (verrou partagé)
   * attendent, et le comptage des pronostics existants ne peut pas être dépassé.
   */
  setMode(
    stageId: string,
    mode: PredictionMode,
    actorId: string,
  ): Promise<StagePredictionModeView> {
    return this.repository.transaction(async (tx) => {
      const stage = await tx.lockStage(stageId, "update");
      if (!stage) throw stageNotFound();
      const now = this.clock.now(); // lue APRÈS le verrou
      assertOpen(lockOf(stage, now), "Mode figé");
      if (includesBracket(mode)) requireBracket(stage, "Mode impossible");
      const before = stage.predictionMode;
      if (before === mode) return this.modeView(stage, now);

      const counts = await tx.counts(stageId);
      if (!includesMatch(mode) && counts.match > 0) {
        throw conflict(
          "PRONOSTICS_EXISTANTS",
          `Mode impossible : ${counts.match} pronostic(s) match par match existent déjà sur ` +
            "cette phase ; choisis BOTH pour les garder.",
        );
      }
      if (!includesBracket(mode) && counts.bracket > 0) {
        throw conflict(
          "PRONOSTICS_EXISTANTS",
          `Mode impossible : ${counts.bracket} pronostic(s) d'arbre existent déjà sur cette ` +
            "phase ; choisis BOTH pour les garder.",
        );
      }
      await tx.setMode(stageId, mode);
      await this.audit.record(
        {
          actorId,
          action: "stage.predictionMode.changed",
          target: `stage:${stageId}`,
          before: { mode: before },
          after: { mode },
        },
        tx.db,
      );
      return this.modeView({ ...stage, predictionMode: mode }, now);
    });
  }

  /**
   * Barème des pronostics de la phase, figé comme le mode dès que la phase est verrouillée : des
   * points déjà acquis ne changent jamais de règle en cours de route.
   */
  setScoring(stageId: string, raw: unknown, actorId: string): Promise<PredictionScoringSettings> {
    let scoring: PredictionScoringSettings;
    try {
      scoring = parsePredictionScoring(raw);
    } catch (error) {
      if (error instanceof PredictionScoringError) throw new BadRequestException(error.message);
      throw error;
    }
    return this.repository.transaction(async (tx) => {
      const stage = await tx.lockStage(stageId, "update");
      if (!stage) throw stageNotFound();
      assertOpen(lockOf(stage, this.clock.now()), "Barème figé");
      const before = stageScoring(stage.settings);
      await tx.setSettings(stageId, { ...stage.settings, predictionScoring: scoring });
      await this.audit.record(
        {
          actorId,
          action: "stage.predictionScoring.changed",
          target: `stage:${stageId}`,
          before: { ...before },
          after: { ...scoring },
        },
        tx.db,
      );
      return scoring;
    });
  }

  /**
   * Remplace tous mes choix de la phase. Relecture verrouillée de la phase, verrou, mode,
   * validation par le moteur et écriture dans la même transaction.
   */
  save(userId: string, stageId: string, picks: BracketPickInput[]): Promise<MyBracketPrediction> {
    return this.repository.transaction(async (tx) => {
      const stage = await tx.lockStage(stageId, "share");
      if (!stage?.isPublic) throw stageNotFound();
      const now = this.clock.now(); // lue APRÈS le verrou : l'attente ne joue pas en faveur du client
      assertOpen(lockOf(stage, now), "Pronostic fermé");
      if (!includesBracket(stage.predictionMode)) {
        throw conflict(
          "MODE_MATCH",
          "Pronostic d'arbre impossible : cette phase se pronostique match par match seulement.",
        );
      }
      const bracket = requireBracket(stage, "Pronostic d'arbre impossible");
      const { issues } = engineCall(() => checkPicks(bracket, picks, "unknown_match"));
      if (issues.length > 0) {
        throw new BadRequestException({
          statusCode: 400,
          message: `Pronostic d'arbre refusé : ${issues.length} choix invalide${issues.length > 1 ? "s" : ""}.`,
          picks: issues,
        });
      }
      const saved = await tx.upsert(userId, stageId, picks);
      return this.view(stage, bracket, saved, now, null);
    });
  }

  async get(userId: string, stageId: string): Promise<MyBracketPrediction> {
    const stage = await this.repository.stage(stageId);
    if (!stage?.isPublic) throw stageNotFound();
    const prediction = await this.repository.prediction(userId, stageId);
    if (!prediction) {
      throw new NotFoundException("Aucun pronostic d'arbre de ta part sur cette phase.");
    }
    const matchPoints = await this.repository.matchPoints(userId, stageId);
    const bracket = isBracketPredictable(stage.format)
      ? engineCall(() => stageBracket(stage))
      : null;
    return this.view(stage, bracket, prediction, this.clock.now(), matchPoints);
  }

  remove(userId: string, stageId: string): Promise<void> {
    return this.repository.transaction(async (tx) => {
      const stage = await tx.lockStage(stageId, "share");
      if (!stage?.isPublic) throw stageNotFound();
      assertOpen(lockOf(stage, this.clock.now()), "Suppression impossible");
      if (!(await tx.remove(userId, stageId))) {
        throw new NotFoundException("Aucun pronostic d'arbre de ta part sur cette phase.");
      }
    });
  }

  /**
   * Réponse : arbre simulé sur la structure ACTUELLE de la phase. Après une synchronisation qui
   * change la structure, les choix devenus invalides sont signalés (warnings), jamais supprimés.
   * Les points viennent du recalcul (état dérivé enregistré), jamais recalculés ici.
   */
  private view(
    stage: BracketStage,
    bracket: StageBracket | null,
    prediction: StoredMyBracketPrediction,
    now: Date,
    matchPoints: number | null,
  ): MyBracketPrediction {
    const scoring = stageScoring(stage.settings);
    const base = {
      stageId: stage.id,
      mode: stage.predictionMode,
      lock: lockOf(stage, now),
      serverTime: now.toISOString(),
      picks: prediction.picks,
      createdAt: prediction.createdAt.toISOString(),
      updatedAt: prediction.updatedAt.toISOString(),
    };
    const points = {
      total: prediction.points,
      breakdown: prediction.pointsBreakdown ?? [],
    };
    const summary = {
      matchPoints,
      bracketPoints: prediction.points,
      total: sum(matchPoints, prediction.points),
    };
    if (!bracket) {
      return {
        ...base,
        bracket: [],
        championId: null,
        completeness: { picked: 0, expected: 0, complete: false, missingMatchIds: [] },
        points: { ...points, max: 0 },
        summary,
        warnings: prediction.picks.map((p, index) => ({
          index,
          matchId: p.matchId,
          winnerTeamId: p.winnerTeamId,
          code: "match_removed" as const,
          message: "Choix sans effet : la phase n'a plus d'arbre.",
        })),
      };
    }
    const { simulation, issues } = engineCall(() =>
      checkPicks(bracket, prediction.picks, "match_removed"),
    );
    const idOf = (m: { round: number; number: number }) =>
      bracket.idOf.get(`${m.round}:${m.number}`)!;
    const { max } = engineCall(() => scorePicks(bracket, prediction.picks, [], scoring));
    return {
      ...base,
      bracket: simulatedView(bracket, simulation, scoring),
      championId: simulation.championId,
      completeness: {
        picked: simulation.expected.length - simulation.missing.length,
        expected: simulation.expected.length,
        complete: simulation.complete,
        missingMatchIds: simulation.missing.map(idOf),
      },
      points: { ...points, max },
      summary,
      warnings: issues,
    };
  }
}
