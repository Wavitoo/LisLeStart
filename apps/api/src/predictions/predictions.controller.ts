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
  TournamentCrowdResponse,
  TournamentFriendPredictionsResponse,
} from "@lislestart/shared";
import { CurrentUser, Public, SESSION_COOKIE } from "../auth/access";
import { TournamentCrowdDto, TournamentFriendPredictionsDto } from "./dto/predictions.dto";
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
