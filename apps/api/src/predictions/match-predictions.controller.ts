import { Body, Controller, Get, HttpCode, Param, Put, Query } from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import type { AuthUser, MyPrediction, MyPredictionsResponse } from "@lislestart/shared";
import { CurrentUser, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  MyPredictionDto,
  MyPredictionsDto,
  PredictionErrorDto,
  PredictionInputDto,
} from "./dto/my-prediction.dto";
import { MatchPredictionsService } from "./match-predictions.service";
import {
  myPredictionsQuerySchema,
  predictionInputSchema,
  type MyPredictionsQuery,
  type PredictionInputBody,
} from "./predictions.schemas";

const unauthorized = {
  status: 401,
  type: PredictionErrorDto,
  description: "Pas de session valide.",
  example: { statusCode: 401, message: "Connecte-toi pour continuer." },
};

const prediction = {
  matchId: "clxmatch1",
  winnerId: "clxequipe1",
  score: [2, 1],
  points: null,
  createdAt: "2026-12-14T17:02:11.000Z",
  updatedAt: "2026-12-14T17:40:05.000Z",
  lock: { open: true, reason: null, locksAt: "2026-12-14T18:30:00.000Z" },
};

/**
 * Mon pronostic sur un match (vainqueur, score exact facultatif), modifiable jusqu'au début du
 * match sur l'horloge du serveur. Tout rôle connecté peut pronostiquer, tournois importés compris.
 */
@ApiTags("pronostics")
@ApiCookieAuth(SESSION_COOKIE)
@ApiResponse(unauthorized)
@Controller("matches")
export class MatchPredictionController {
  constructor(private readonly predictions: MatchPredictionsService) {}

  @Put(":id/prediction")
  @HttpCode(200)
  @ApiOperation({
    summary: "Crée ou remplace mon pronostic sur un match",
    description:
      "Un seul pronostic par utilisateur et par match : renvoyer le même corps ne change que " +
      "updatedAt, createdAt ne change jamais. Ouvert seulement si les deux participants sont " +
      "connus, si ce n'est pas un exempt, si le statut est scheduled ou called et si l'heure du " +
      "serveur est strictement avant Match.startedAt (à l'instant exact : fermé). Le match est " +
      "relu sous verrou dans la même transaction que l'écriture. Aucune heure du client n'est lue.",
  })
  @ApiBody({
    type: PredictionInputDto,
    examples: {
      vainqueur: { summary: "Vainqueur seul", value: { winnerId: "clxequipe1" } },
      score: {
        summary: "Vainqueur et score (BO3, emplacement 0 gagne 2-1)",
        value: { winnerId: "clxequipe1", score: [2, 1] },
      },
      emplacement1: {
        summary: "L'emplacement 1 gagne 2-0",
        value: { winnerId: "clxequipe2", score: [0, 2] },
      },
    },
  })
  @ApiResponse({
    status: 200,
    type: MyPredictionDto,
    description: "Pronostic enregistré (créé ou remplacé).",
    example: prediction,
  })
  @ApiResponse({
    status: 400,
    type: PredictionErrorDto,
    description:
      "Corps invalide (champ inconnu, winnerId absent), vainqueur qui ne joue pas le match, " +
      "score impossible pour le BO (« 1-1 », « 3-0 » en BO3) ou qui donne la victoire à " +
      "l'autre participant. Une erreur par champ.",
    example: {
      statusCode: 400,
      message: "Pronostic refusé.",
      errors: [{ field: "winnerId", message: "Ce participant ne joue pas ce match." }],
    },
  })
  @ApiResponse({
    status: 404,
    type: PredictionErrorDto,
    description: "Match introuvable, ou tournoi sur invitation.",
    example: { statusCode: 404, message: "Match introuvable." },
  })
  @ApiResponse({
    status: 409,
    type: PredictionErrorDto,
    description:
      "Match fermé aux pronostics : commencé (heure du serveur ≥ startedAt), en direct, en " +
      "litige, terminé ou forfait, adversaire encore inconnu, ou exempt. Le message dit pourquoi.",
    example: { statusCode: 409, message: "Pronostic fermé : le match a commencé." },
  })
  save(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(predictionInputSchema)) body: PredictionInputBody,
    @CurrentUser() user: AuthUser,
  ): Promise<MyPrediction> {
    return this.predictions.save(user.id, id, body);
  }

  @Get(":id/prediction")
  @ApiOperation({
    summary: "Mon pronostic sur un match",
    description:
      "Avec l'état du match pour les pronostics (ouvert ou fermé, raison, date de verrouillage) " +
      "et les points obtenus une fois le match résolu.",
  })
  @ApiResponse({ status: 200, type: MyPredictionDto, example: prediction })
  @ApiResponse({
    status: 404,
    type: PredictionErrorDto,
    description: "Aucun pronostic de ma part, match introuvable ou tournoi sur invitation.",
    example: { statusCode: 404, message: "Aucun pronostic de ta part sur ce match." },
  })
  get(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<MyPrediction> {
    return this.predictions.get(user.id, id);
  }
}

/** Liste de mes pronostics match par match. */
@ApiTags("pronostics")
@ApiCookieAuth(SESSION_COOKIE)
@ApiResponse(unauthorized)
@Controller("predictions")
export class MyPredictionsController {
  constructor(private readonly predictions: MatchPredictionsService) {}

  @Get("me")
  @ApiOperation({
    summary: "Mes pronostics",
    description:
      "Tous mes pronostics match par match, triés par date du match (début réel, sinon heure " +
      "planifiée ; sans date en dernier), avec l'état de verrouillage et les points une fois le " +
      "match résolu (null avant). Jamais ceux d'un autre utilisateur. Pas de pagination.",
  })
  @ApiQuery({ name: "tournamentId", required: false, description: "Un seul tournoi." })
  @ApiResponse({
    status: 200,
    type: MyPredictionsDto,
    example: {
      serverTime: "2026-12-14T18:00:00.000Z",
      predictions: [
        {
          ...prediction,
          points: 20,
          lock: { open: false, reason: "status", locksAt: "2026-12-14T16:00:00.000Z" },
          tournamentId: "clxtournoi1",
          stageId: "clxetape1",
          round: 2,
          number: 1,
          bestOf: 3,
          status: "done",
          participantIds: ["clxequipe1", "clxequipe2"],
          matchDate: "2026-12-14T16:00:00.000Z",
        },
      ],
    },
  })
  @ApiResponse({
    status: 400,
    type: PredictionErrorDto,
    description: "Paramètre inconnu ou tournamentId invalide.",
  })
  mine(
    @Query(new ZodValidationPipe(myPredictionsQuerySchema)) query: MyPredictionsQuery,
    @CurrentUser() user: AuthUser,
  ): Promise<MyPredictionsResponse> {
    return this.predictions.mine(user.id, query.tournamentId);
  }
}
