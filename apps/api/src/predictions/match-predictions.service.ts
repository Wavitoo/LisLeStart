import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { gamesToWin, parsePredictedScore, predictionAvailability } from "@lislestart/engine";
import type {
  MyPrediction,
  MyPredictionEntry,
  MyPredictionsResponse,
  PredictionClosedReason,
  PredictionLock,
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

/** Message du 409, par raison de fermeture (affiché tel quel par le web et le mobile). */
export const CLOSED_MESSAGES: Record<PredictionClosedReason, string> = {
  participants_unknown:
    "Pronostic impossible : l'adversaire n'est pas encore connu. Reviens quand les deux " +
    "participants seront qualifiés.",
  bye: "Pronostic impossible : ce match est un exempt, il ne se joue pas.",
  status: "Pronostic fermé : le match est en cours, en litige ou terminé.",
  started: "Pronostic fermé : le match a commencé.",
};

const matchNotFound = () => new NotFoundException("Match introuvable.");

const invalid = (errors: FieldError[]) =>
  new BadRequestException({ statusCode: 400, message: "Pronostic refusé.", errors });

/** Règle unique du moteur, appliquée à un match lu en base, sur l'heure du serveur `now`. */
export function lockOf(match: PredictionTargetMatch, now: Date): PredictionLock {
  const availability = predictionAvailability(
    { status: match.status, locksAt: match.startedAt, slots: match.slots },
    now,
  );
  return {
    open: availability.open,
    reason: availability.open ? null : availability.reason,
    locksAt: match.startedAt?.toISOString() ?? null,
  };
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
      const now = this.clock.now(); // lue APRÈS le verrou : l'attente ne joue pas en faveur du client
      const lock = lockOf(match, now);
      if (!lock.open) throw new ConflictException(CLOSED_MESSAGES[lock.reason!]);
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
