import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Public, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  CreatedInvitationDto,
  CreateInvitationDto,
  InvitationDto,
  InvitationGoneDto,
  InvitationPreviewDto,
  InvitationTokenDto,
  TeamConflictDto,
  TeamDto,
} from "./dto/teams.dto";
import {
  InvitationsService,
  type CreatedInvitationView,
  type InvitationPreviewView,
  type InvitationView,
} from "./invitations.service";
import { TEAM_LIMITS as L, INVITATION_THROTTLE, TEAM_THROTTLE } from "./teams.limits";
import {
  createInvitationSchema,
  invitationTokenSchema,
  type CreateInvitationInput,
  type InvitationTokenInput,
} from "./teams.schemas";
import { invalidBody, tooMany, unauthorized } from "./teams.controller";
import type { TeamView } from "./teams.service";

const teamParam = ApiParam({ name: "id", description: "Équipe." });
const captainOnly = { description: "Réservé au capitaine de l'équipe." };
const gone = {
  type: InvitationGoneDto,
  description:
    "Lien connu mais inutilisable : invitation_expired, invitation_revoked, " +
    "invitation_exhausted, team_disbanded, roster_locked, registration_inactive.",
};
const unknownToken = {
  description: "Lien inconnu (ou jeton mal formé) : réponse uniforme, sans détail.",
};

/** Liens d'invitation d'une équipe (#31) : capitaine uniquement. */
@ApiTags("équipes")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("teams")
export class TeamInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post(":id/invitations")
  @Throttle(TEAM_THROTTLE)
  @Header("Cache-Control", "no-store")
  @teamParam
  @ApiOperation({
    summary: "Crée un lien d'invitation à usage limité",
    description:
      "Jeton aléatoire de 256 bits, renvoyé UNE SEULE FOIS dans cette réponse (seul son hachage " +
      `SHA-256 est stocké). maxUses : de 1 à ${L.maxInviteUses}, au plus les places libres du ` +
      `rôle ; validité ${L.defaultInviteHours} h par défaut, ${L.maxInviteHours} h au plus ; au ` +
      `plus ${L.maxActiveInvites} liens actifs par équipe. Réponse en Cache-Control: no-store.`,
  })
  @ApiBody({ type: CreateInvitationDto })
  @ApiCreatedResponse({ type: CreatedInvitationDto, description: "Lien créé : jeton à copier." })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOnly)
  @ApiNotFoundResponse({ description: "Équipe introuvable." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "imported, roster_locked, no_free_slot, uses_above_free_slots, invitation_limit.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  create(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(createInvitationSchema)) body: CreateInvitationInput,
    @CurrentUser() user: AuthUser,
  ): Promise<CreatedInvitationView> {
    return this.invitations.create(id, body, user);
  }

  @Get(":id/invitations")
  @teamParam
  @ApiOperation({
    summary: "Liens d'invitation de l'équipe",
    description: "Rôle, usages, expiration, révocation. Jamais le jeton.",
  })
  @ApiOkResponse({ type: [InvitationDto] })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOnly)
  @ApiNotFoundResponse({ description: "Équipe introuvable." })
  @ApiTooManyRequestsResponse(tooMany)
  list(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<InvitationView[]> {
    return this.invitations.list(id, user);
  }

  @Delete(":id/invitations/:invitationId")
  @HttpCode(204)
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @ApiParam({ name: "invitationId", description: "Lien d'invitation." })
  @ApiOperation({
    summary: "Révoque un lien",
    description: "Le lien répond 410 ensuite. Idempotent pour un lien déjà révoqué.",
  })
  @ApiNoContentResponse({ description: "Lien révoqué." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOnly)
  @ApiNotFoundResponse({ description: "Équipe ou lien introuvable." })
  @ApiConflictResponse({ type: TeamConflictDto, description: "imported, roster_locked." })
  @ApiTooManyRequestsResponse(tooMany)
  revoke(
    @Param("id") id: string,
    @Param("invitationId") invitationId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    return this.invitations.revoke(id, invitationId, user);
  }
}

/**
 * Utilisation d'un lien (#31). Le jeton voyage dans le corps (POST), jamais dans l'URL d'une
 * requête à l'API : les journaux d'accès des proxys enregistrent les chemins.
 */
@ApiTags("équipes")
@Controller("invitations")
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post("preview")
  @HttpCode(200)
  @Public()
  @Throttle(INVITATION_THROTTLE)
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "Aperçu public d'une invitation",
    description:
      "Nom de l'équipe et du tournoi, rôle proposé, places libres par rôle, expiration. Aucun " +
      "membre, aucune donnée personnelle. Limite de débit stricte.",
  })
  @ApiBody({ type: InvitationTokenDto })
  @ApiOkResponse({ type: InvitationPreviewDto })
  @ApiBadRequestResponse(invalidBody)
  @ApiNotFoundResponse(unknownToken)
  @ApiGoneResponse(gone)
  @ApiTooManyRequestsResponse(tooMany)
  preview(
    @Body(new ZodValidationPipe(invitationTokenSchema)) body: InvitationTokenInput,
  ): Promise<InvitationPreviewView> {
    return this.invitations.preview(body.token);
  }

  @Post("accept")
  @HttpCode(200)
  @Throttle(INVITATION_THROTTLE)
  @Header("Cache-Control", "no-store")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({
    summary: "Accepte une invitation et rejoint l'équipe",
    description:
      "En une transaction : usage consommé de façon atomique, composition revalidée pour le " +
      "rôle du lien, membre ajouté. Deux acceptations pour la dernière place : une seule réussit. " +
      "Limite de débit stricte.",
  })
  @ApiBody({ type: InvitationTokenDto })
  @ApiOkResponse({ type: TeamDto, description: "J'ai rejoint l'équipe." })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse(unknownToken)
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "already_in_team, roster_full (plus de place pour ce rôle).",
  })
  @ApiGoneResponse(gone)
  @ApiTooManyRequestsResponse(tooMany)
  accept(
    @Body(new ZodValidationPipe(invitationTokenSchema)) body: InvitationTokenInput,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamView> {
    return this.invitations.accept(body.token, user);
  }
}
