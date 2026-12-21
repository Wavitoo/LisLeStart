import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type {
  AuthUser,
  PredictionFeedResponse,
  TournamentCrowdResponse,
  TournamentFriendPredictionsResponse,
} from "@lislestart/shared";
import {
  CurrentUser,
  OptionalUser,
  Public,
  PublicWithOptionalUser,
  SESSION_COOKIE,
} from "../auth/access";
import { TournamentCrowdDto, TournamentFriendPredictionsDto } from "./dto/predictions.dto";
import { PredictionFeedService } from "./prediction-feed.service";
import { PredictionsService } from "./predictions.service";

/** Ce que le public et les amis ont pronostiqué, une fois les matchs verrouillés. */
@ApiTags("pronostics")
@ApiNotFoundResponse({ description: "Tournoi introuvable ou sur invitation." })
@Controller("tournaments/:tournamentId/predictions")
export class PredictionsController {
  constructor(private readonly predictions: PredictionsService) {}

  @Public()
  @Get("crowd")
  @ApiOkResponse({
    type: TournamentCrowdDto,
    description: "Répartition du public par match verrouillé (vainqueur et score exact).",
  })
  crowd(@Param("tournamentId") tournamentId: string): Promise<TournamentCrowdResponse> {
    return this.predictions.crowd(tournamentId);
  }

  @Get("friends")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiUnauthorizedResponse({ description: "Pas de session valide." })
  @ApiOkResponse({
    type: TournamentFriendPredictionsDto,
    description: "Mes pronostics et ceux de mes groupes d'amis, par match verrouillé.",
  })
  friends(
    @Param("tournamentId") tournamentId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<TournamentFriendPredictionsResponse> {
    return this.predictions.friends(tournamentId, user.id);
  }
}

/** Matchs à pronostiquer en ce moment, pour l'écran Pronos de l'application mobile. */
@ApiTags("pronostics")
@Controller("predictions")
export class PredictionFeedController {
  constructor(private readonly feed: PredictionFeedService) {}

  @PublicWithOptionalUser()
  @Get("feed")
  @ApiOkResponse({
    description:
      "Matchs à venir et en cours des tournois publics en cours. `myPrediction` n'est rempli " +
      "qu'avec une session ; la répartition du public n'apparaît qu'après le verrouillage.",
  })
  matches(@OptionalUser() user: AuthUser | undefined): Promise<PredictionFeedResponse> {
    return this.feed.feed(user);
  }
}
