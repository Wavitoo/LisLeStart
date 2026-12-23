import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UnauthorizedException,
} from "@nestjs/common";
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
import { CurrentUser, OptionalUser, PublicWithOptionalUser, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CreateGroupDto, FriendGroupDto, JoinGroupDto, LeaderboardDto } from "./groups.dto";
import {
  createGroupSchema,
  joinGroupSchema,
  type CreateGroupInput,
  type JoinGroupInput,
} from "./groups.schemas";
import { GroupsService, LEADERBOARD_SIZE } from "./groups.service";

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
  @PublicWithOptionalUser()
  @ApiQuery({
    name: "scope",
    enum: ["global", "season", "tournament", "group"],
    description:
      "Général, d'une saison (année), d'un tournoi ou d'un groupe d'amis (réservé à ses membres).",
  })
  @ApiQuery({
    name: "id",
    required: false,
    description:
      "Identifiant du tournoi ou du groupe, ou année de la saison (défaut : année en cours) ; sans objet pour le général.",
  })
  @ApiQuery({ name: "limit", required: false, description: "1 à 50 lignes, 10 par défaut." })
  @ApiQuery({ name: "offset", required: false, description: "Lignes à sauter, 0 par défaut." })
  @ApiOkResponse({
    type: LeaderboardDto,
    description: "Une page du classement et ma ligne ; `nextOffset` null en fin de classement.",
  })
  @ApiBadRequestResponse({ description: "Portée, identifiant ou pagination invalides." })
  @ApiUnauthorizedResponse({ description: "Le classement d'un groupe demande une session." })
  @ApiForbiddenResponse({ description: "Je ne suis pas membre du groupe." })
  @ApiNotFoundResponse({ description: "Tournoi ou groupe introuvable." })
  leaderboard(
    @OptionalUser() user: AuthUser | undefined,
    @Query("scope") scope: unknown,
    @Query("id") id: unknown,
    @Query("limit") limit: unknown,
    @Query("offset") offset: unknown,
  ): Promise<LeaderboardResponse> {
    const page = {
      limit: intParam(limit, "limit", LEADERBOARD_SIZE, 1, 50),
      offset: intParam(offset, "offset", 0, 0, 100_000),
    };
    const userId = user?.id ?? null;
    if (scope === "global") return this.groups.ranking({ scope: "global" }, userId, page);
    if (scope === "season") {
      const year =
        id === undefined ? new Date().getUTCFullYear() : intParam(id, "id", 0, 2000, 2100);
      return this.groups.ranking({ scope: "season", year }, userId, page);
    }
    if (scope !== "tournament" && scope !== "group") {
      throw new BadRequestException("Portée inconnue : scope=global, season, tournament ou group.");
    }
    if (typeof id !== "string" || id === "") {
      throw new BadRequestException("Indique l'identifiant : id=<tournoi ou groupe>.");
    }
    if (scope === "tournament") {
      return this.groups.ranking({ scope: "tournament", id }, userId, page);
    }
    if (!user) throw new UnauthorizedException("Connecte-toi pour voir le classement d'un groupe.");
    return this.groups.leaderboard(id, user.id, page);
  }
}

/** Entier de la query string, avec valeur par défaut et bornes ; 400 sinon. */
function intParam(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === "") return fallback;
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new BadRequestException(`${name} est un entier entre ${min} et ${max}.`);
  }
  return n;
}
