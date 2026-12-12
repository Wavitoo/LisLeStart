import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser, FriendGroup, LeaderboardResponse } from "@lislestart/shared";
import { CurrentUser, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CreateGroupDto, FriendGroupDto, JoinGroupDto, LeaderboardDto } from "./groups.dto";
import {
  createGroupSchema,
  joinGroupSchema,
  type CreateGroupInput,
  type JoinGroupInput,
} from "./groups.schemas";
import { GroupsService } from "./groups.service";

/** Groupes d'amis : tout utilisateur connecté peut en créer, en rejoindre par code, voir leur classement. */
@ApiTags("groupes")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@Controller()
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get("me/groups")
  @ApiOkResponse({ type: [FriendGroupDto], description: "Mes groupes, triés par nom." })
  mine(@CurrentUser() user: AuthUser): Promise<FriendGroup[]> {
    return this.groups.mine(user.id);
  }

  @Post("groups")
  @ApiBody({ type: CreateGroupDto })
  @ApiCreatedResponse({ type: FriendGroupDto, description: "Groupe créé, avec moi comme membre." })
  @ApiBadRequestResponse({ description: "Nom manquant ou trop long." })
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createGroupSchema)) body: CreateGroupInput,
  ): Promise<FriendGroup> {
    return this.groups.create(user.id, body.name);
  }

  // Limite serrée : les codes ne doivent pas pouvoir être devinés en rafale
  @Post("groups/join")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiBody({ type: JoinGroupDto })
  @ApiOkResponse({ type: FriendGroupDto, description: "Groupe rejoint (ou déjà rejoint)." })
  @ApiBadRequestResponse({ description: "Code mal formé." })
  @ApiNotFoundResponse({ description: "Aucun groupe avec ce code." })
  join(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(joinGroupSchema)) body: JoinGroupInput,
  ): Promise<FriendGroup> {
    return this.groups.join(user.id, body.code);
  }

  @Get("leaderboards")
  @ApiQuery({
    name: "scope",
    enum: ["group"],
    description: "Seul « group » est livré pour l'instant.",
  })
  @ApiQuery({ name: "id", description: "Identifiant du groupe." })
  @ApiOkResponse({ type: LeaderboardDto, description: "Les 10 premiers et ma ligne." })
  @ApiBadRequestResponse({ description: "Portée non disponible ou identifiant manquant." })
  @ApiForbiddenResponse({ description: "Je ne suis pas membre du groupe." })
  @ApiNotFoundResponse({ description: "Groupe introuvable." })
  leaderboard(
    @CurrentUser() user: AuthUser,
    @Query("scope") scope: unknown,
    @Query("id") id: unknown,
  ): Promise<LeaderboardResponse> {
    // shortcut: classements général et par tournoi livrés avec l'issue « Classements par tournoi, saison et général »
    if (scope !== "group") {
      throw new BadRequestException("Seul le classement d'un groupe est disponible : scope=group.");
    }
    if (typeof id !== "string" || id === "") {
      throw new BadRequestException("Indique le groupe : id=<identifiant du groupe>.");
    }
    return this.groups.leaderboard(id, user.id);
  }
}
