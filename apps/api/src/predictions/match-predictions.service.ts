import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  gamesToWin,
  getPredictionLock,
  parsePredictedScore,
  toClosedReason,
} from "@lislestart/engine";
import type {
  MyPrediction,
  MyPredictionEntry,
  MyPredictionsResponse,
  PredictionLock,
  PredictionLockReason,
  StagePredictionLock,
} from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { Clock } from "../common/clock";
import {
  MatchPredictionsRepository,
  type PredictionTargetMatch,
  type StoredPrediction,
} from "./match-predictions.repository";
import type { PredictionInputBody } from "./predictions.schemas";
import { parseScore } from "./predictions.service";

const STATUS_MESSAGE = "Pronostic fermé : le match est en cours, en litige ou terminé.";

/** Message du 409, par raison détaillée (affiché tel quel par le web et le mobile). */
export const CLOSED_MESSAGES: Record<Exclude<PredictionLockReason, "OUVERT">, string> = {
  PARTICIPANTS_INCONNUS:
    "Pronostic impossible : l'adversaire n'est pas encore connu. Reviens quand les deux " +
    "participants seront qualifiés.",
  EXEMPT: "Pronostic impossible : ce match est un exempt, il ne se joue pas.",
  MATCH_EN_DIRECT: STATUS_MESSAGE,
  MATCH_EN_LITIGE: STATUS_MESSAGE,
  MATCH_TERMINE: STATUS_MESSAGE,
  MATCH_ANNULE_OU_FORFAIT: STATUS_MESSAGE,
  DEBUT_REEL: "Pronostic fermé : le match a commencé.",
  HEURE_PREVUE_ATTEINTE: "Pronostic fermé : l'heure prévue du début du match est passée.",
  PHASE_COMMENCEE: "Pronostic fermé : la phase a commencé.",
};

const matchNotFound = () => new NotFoundException("Match introuvable.");

const invalid = (errors: FieldError[]) =>
  new BadRequestException({ statusCode: 400, message: "Pronostic refusé.", errors });

/**
 * État de verrouillage d'un match lu en base, sur l'heure du serveur `now` : UNIQUE endroit de
 * l'API qui décide si un pronostic est ouvert (règle `getPredictionLock` du moteur).
 */
export function lockOf(match: PredictionTargetMatch, now: Date): PredictionLock {
  const lock = getPredictionLock({ scope: "match", now, match });
  return {
    open: lock.open,
    reason: toClosedReason(lock.reason),
    locksAt: match.startedAt?.toISOString() ?? null,
    code: lock.reason,
    lockAt: lock.lockAt?.toISOString() ?? null,
  };
}

/** 409 d'un pronostic fermé : message lisible, raison détaillée et instant du verrouillage. */
function closed(lock: PredictionLock): ConflictException {
  const code = lock.code as Exclude<PredictionLockReason, "OUVERT">;
  return new ConflictException({
    statusCode: 409,
    message: CLOSED_MESSAGES[code],
    code,
    lockAt: lock.lockAt,
  });
}

/** Vainqueur parmi les deux participants, score possible pour le BO et cohérent avec lui. */
function validate(match: PredictionTargetMatch, input: PredictionInputBody): FieldError[] {
  const participants = match.slots.map((s) => s.participantId);
  const winnerSlot = participants.indexOf(input.winnerId);
  if (winnerSlot === -1) {
    return [{ field: "winnerId", message: "Ce participant ne joue pas ce match." }];
  }
  if (input.score === null) return [];
  const parsed = parsePredictedScore(input.score.join("-"), match.bestOf);
  if (!parsed.ok) return [{ field: "score", message: parsed.error }];
  if (parsed.gamesWon[winnerSlot] !== gamesToWin(match.bestOf)) {
    return [
      {
        field: "score",
        message:
          `Le score [${input.score.join(", ")}] donne la victoire à l'autre participant ; il se ` +
          "lit dans l'ordre des emplacements du match.",
      },
    ];
  }
  return [];
}

function toMyPrediction(
  prediction: StoredPrediction,
  match: PredictionTargetMatch,
  now: Date,
): MyPrediction {
  return {
    matchId: prediction.matchId,
    winnerId: prediction.winner,
    score: parseScore(prediction.score),
    points: prediction.points,
    createdAt: prediction.createdAt.toISOString(),
    updatedAt: prediction.updatedAt.toISOString(),
    lock: lockOf(match, now),
  };
}

const matchDate = (m: PredictionTargetMatch): Date | null => m.startedAt ?? m.scheduledAt;

/**
 * Pronostics match par match de l'utilisateur connecté : création, modification jusqu'au début
 * du match, lecture. L'utilisateur vient toujours de la session : aucune route ne lit ni ne
 * modifie le pronostic d'un autre. L'heure vient de `Clock`, jamais du client.
 */
@Injectable()
export class MatchPredictionsService {
  constructor(
    private readonly repository: MatchPredictionsRepository,
    private readonly clock: Clock,
  ) {}

  /**
   * Crée ou remplace le pronostic. Relecture verrouillée du match, règle de verrouillage et
   * écriture dans la même transaction : un pronostic ne peut pas passer après le début du match.
   */
  save(userId: string, matchId: string, input: PredictionInputBody): Promise<MyPrediction> {
    return this.repository.transaction(async (tx) => {
      const match = await tx.lockMatch(matchId);
      // Tournoi sur invitation : même réponse qu'un match inexistant, pour ne rien divulguer
      if (!match?.isPublic) throw matchNotFound();
      if (match.predictionMode === "BRACKET") {
        throw new ConflictException({
          statusCode: 409,
          message:
            "Pronostic de match impossible : cette phase se pronostique en arbre complet " +
            "seulement, avant son début.",
          code: "MODE_ARBRE",
        });
      }
      const now = this.clock.now(); // lue APRÈS le verrou : l'attente ne joue pas en faveur du client
      const lock = lockOf(match, now);
      if (!lock.open) throw closed(lock);
      const errors = validate(match, input);
      if (errors.length > 0) throw invalid(errors);
      const saved = await tx.upsert({
        userId,
        matchId,
        winner: input.winnerId,
        score: input.score?.join("-") ?? null,
      });
      return toMyPrediction(saved, match, now);
    });
  }

  async get(userId: string, matchId: string): Promise<MyPrediction> {
    const match = await this.repository.match(matchId);
    if (!match?.isPublic) throw matchNotFound();
    const prediction = await this.repository.prediction(userId, matchId);
    if (!prediction) throw new NotFoundException("Aucun pronostic de ta part sur ce match.");
    return toMyPrediction(prediction, match, this.clock.now());
  }

  /**
   * Verrouillage d'une phase entière (début au plus tôt de ses matchs, ou un match commencé),
   * pour le pronostic d'arbre complet (#53). Tournoi sur invitation : 404, comme inconnu.
   */
  async stageLock(stageId: string): Promise<StagePredictionLock> {
    const stage = await this.repository.stage(stageId);
    if (!stage?.isPublic) throw new NotFoundException("Phase introuvable.");
    const now = this.clock.now();
    const lock = getPredictionLock({ scope: "stage", now, matches: stage.matches });
    return {
      stageId,
      open: lock.open,
      reason: lock.reason,
      lockAt: lock.lockAt?.toISOString() ?? null,
      serverTime: now.toISOString(),
    };
  }

  /** Mes pronostics, tournois sur invitation compris (ce sont les miens), par date du match. */
  async mine(userId: string, tournamentId?: string): Promise<MyPredictionsResponse> {
    const now = this.clock.now();
    const rows = await this.repository.mine(userId, tournamentId);
    const time = (m: PredictionTargetMatch) => matchDate(m)?.getTime() ?? Infinity;
    rows.sort(
      (a, b) =>
        time(a.match) - time(b.match) ||
        a.match.stageOrder - b.match.stageOrder ||
        a.match.round - b.match.round ||
        a.match.number - b.match.number ||
        (a.match.id < b.match.id ? -1 : a.match.id > b.match.id ? 1 : 0),
    );
    return {
      serverTime: now.toISOString(),
      predictions: rows.map(({ prediction, match }): MyPredictionEntry => ({
        ...toMyPrediction(prediction, match, now),
        tournamentId: match.tournamentId,
        stageId: match.stageId,
        round: match.round,
        number: match.number,
        bestOf: match.bestOf,
        status: match.status,
        participantIds: match.slots.map((s) => s.participantId),
        matchDate: matchDate(match)?.toISOString() ?? null,
      })),
    };
  }
}
