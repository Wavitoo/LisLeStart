import { Body, Controller, Get, Put } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCookieAuth,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { AuthUser, Badge, UserProfile } from "@lislestart/shared";
import { CurrentUser, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { setTitleSchema, type SetTitleInput } from "./badges.schemas";
import { BadgesService } from "./badges.service";
import { BadgeDto, SetTitleDto, UserProfileDto } from "./dto/profile.dto";

/** Badges et titre de l'utilisateur connecté, calculés depuis ses pronostics résolus. */
@ApiTags("profil")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@Controller("me")
export class BadgesController {
  constructor(private readonly badges: BadgesService) {}

  @Get("profile")
  @ApiOkResponse({ type: UserProfileDto, description: "Titre, statistiques et tous les badges." })
  profile(@CurrentUser() user: AuthUser): Promise<UserProfile> {
    return this.badges.profile(user.id);
  }

  @Get("badges")
  @ApiOkResponse({
    type: [BadgeDto],
    description: "Badges obtenus, du plus ancien au plus récent.",
  })
  earned(@CurrentUser() user: AuthUser): Promise<Badge[]> {
    return this.badges.earned(user.id);
  }

  @Put("title")
  @ApiBody({ type: SetTitleDto })
  @ApiOkResponse({ type: UserProfileDto, description: "Profil avec le nouveau titre." })
  @ApiBadRequestResponse({ description: "Badge inconnu ou pas encore obtenu." })
  setTitle(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(setTitleSchema)) body: SetTitleInput,
  ): Promise<UserProfile> {
    return this.badges.setTitle(user.id, body.badgeId);
  }
}
