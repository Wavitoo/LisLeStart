import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Res } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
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
import type { FastifyReply } from "fastify";
import { CurrentUser, OptionalUser, PublicWithOptionalUser, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  CaptainDto,
  CreatedTeamDto,
  CreateTeamDto,
  MemberRoleDto,
  MyTeamDto,
  SwapMembersDto,
  TeamConflictDto,
  TeamDto,
  TeamListDto,
  UpdateTeamDto,
} from "./dto/teams.dto";
import { TEAM_THROTTLE } from "./teams.limits";
import {
  captainSchema,
  createTeamSchema,
  memberRoleSchema,
  swapMembersSchema,
  updateTeamSchema,
  type CaptainInput,
  type CreateTeamInput,
  type MemberRoleInput,
  type SwapMembersInput,
  type UpdateTeamInput,
} from "./teams.schemas";
import {
  TeamsService,
  type CreatedTeamView,
  type MyTeamView,
  type TeamListView,
  type TeamView,
} from "./teams.service";

/** En-tête d'une réponse 204 dont le changement de composition a annulé le check-in (#32). */
export const CHECK_IN_CANCELLED_HEADER = "Seedline-Check-In";
const CHECK_IN_HEADER_DOC =
  `Si ce départ rend l'équipe incomplète alors qu'elle avait fait son check-in (#32), le ` +
  `check-in est annulé et la réponse porte l'en-tête ${CHECK_IN_CANCELLED_HEADER}: cancelled.`;
const CHECK_IN_HEADER = {
  [CHECK_IN_CANCELLED_HEADER]: {
    description: "« cancelled » : le check-in de l'équipe vient d'être annulé (équipe incomplète).",
    schema: { type: "string", enum: ["cancelled"] },
  },
};

function signalCheckIn(reply: FastifyReply, result: { checkInCancelled: boolean }): void {
  if (result.checkInCancelled) void reply.header(CHECK_IN_CANCELLED_HEADER, "cancelled");
}

export const tooMany = { description: "Trop de requêtes (limite de débit par client)." };
export const unauthorized = { description: "Pas de session valide." };
export const invalidBody = { description: "Corps invalide : une erreur par champ, en français." };
const tournamentParam = ApiParam({ name: "id", description: "Tournoi interne par équipes." });
const teamParam = ApiParam({ name: "id", description: "Équipe." });
const memberParam = ApiParam({ name: "userId", description: "Membre de l'équipe." });
const captainOrAdmin = { description: "Réservé au capitaine de l'équipe et aux administrateurs." };
const teamNotFound = { description: "Équipe introuvable." };
const locked =
  "Refusé (409 roster_locked) dès la première phase générée ou le début du tournoi (horloge du " +
  "serveur) : les remplacements en cours de tournoi relèvent de l'issue #45.";

/**
 * Équipes d'un tournoi (#31) : création par le capitaine, lecture. Les règles (fenêtre, places,
 * composition, verrou) sont vérifiées côté serveur, avec l'horloge du serveur.
 */
@ApiTags("équipes")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("tournaments")
export class TournamentTeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Post(":id/teams")
  @Throttle(TEAM_THROTTLE)
  @tournamentParam
  @ApiOperation({
    summary: "Crée une équipe (je deviens capitaine)",
    description:
      "En une transaction : l'équipe, son capitaine (titulaire) et l'inscription de l'équipe " +
      "(#30). Mode open : ACCEPTED s'il reste une place (places comptées en équipes), sinon " +
      "WAITLISTED ; mode validation : PENDING ; mode closed ou hors fenêtre : 409. Un joueur " +
      "n'appartient qu'à une équipe par tournoi. Tournoi solo : 409 solo_tournament.",
  })
  @ApiBody({ type: CreateTeamDto })
  @ApiCreatedResponse({ type: CreatedTeamDto, description: "Équipe créée et inscrite." })
  @ApiBadRequestResponse({ description: "Nom invalide, ou réponses invalides (answers.<clé>)." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description:
      "imported, solo_tournament, frozen, roster_locked, closed, not_yet_open, ended, " +
      "rejected, already_in_team, already_registered, team_name_taken.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  create(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(createTeamSchema)) body: CreateTeamInput,
    @CurrentUser() user: AuthUser,
  ): Promise<CreatedTeamView> {
    return this.teams.create(id, body, user);
  }

  @Get(":id/teams/me")
  @tournamentParam
  @ApiOperation({
    summary: "Mon équipe dans ce tournoi",
    description:
      "Membres, rôles, état de la composition, statut d'inscription. Capitaine : réponses aux " +
      "champs et liens d'invitation (jamais leur jeton).",
  })
  @ApiOkResponse({ type: MyTeamDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je n'ai pas d'équipe." })
  @ApiTooManyRequestsResponse(tooMany)
  mine(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<MyTeamView> {
    return this.teams.mine(id, user);
  }

  @Get(":id/teams")
  @PublicWithOptionalUser()
  @tournamentParam
  @ApiOperation({
    summary: "Équipes du tournoi",
    description:
      "Administrateur : toutes les équipes, statut et composition. Public : équipes acceptées " +
      "d'un tournoi public, nom et pseudos seulement (404 pour un tournoi sur invitation).",
  })
  @ApiOkResponse({ type: TeamListDto })
  @ApiNotFoundResponse({ description: "Tournoi introuvable ou sur invitation." })
  @ApiTooManyRequestsResponse(tooMany)
  list(@Param("id") id: string, @OptionalUser() user: AuthUser | undefined): Promise<TeamListView> {
    return this.teams.list(id, user);
  }
}

/** Gestion d'une équipe (#31) : capitaine, et administrateur pour le retrait et la dissolution. */
@ApiTags("équipes")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("teams")
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Get(":id")
  @teamParam
  @ApiOperation({
    summary: "Détail d'une équipe",
    description:
      "Membres et administrateurs : membres, rôles, état de composition (règle partagée " +
      "validateRoster), statut d'inscription. Réponses aux champs : capitaine et administrateur.",
  })
  @ApiOkResponse({ type: TeamDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse({ description: "Réservé aux membres de l'équipe et aux administrateurs." })
  @ApiNotFoundResponse(teamNotFound)
  @ApiTooManyRequestsResponse(tooMany)
  get(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<TeamView> {
    return this.teams.get(id, user);
  }

  @Patch(":id")
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @ApiOperation({
    summary: "Renomme l'équipe ou modifie ses réponses",
    description:
      "Nom unique dans le tournoi (sans casse ni accents). Réponses : tant que les inscriptions " +
      `sont ouvertes. ${locked}`,
  })
  @ApiBody({ type: UpdateTeamDto })
  @ApiOkResponse({ type: TeamDto })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOrAdmin)
  @ApiNotFoundResponse(teamNotFound)
  @ApiConflictResponse({
    type: TeamConflictDto,
    description:
      "imported, roster_locked, team_name_taken, not_active, closed, not_yet_open, ended.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  update(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updateTeamSchema)) body: UpdateTeamInput,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamView> {
    return this.teams.update(id, body, user);
  }

  @Delete(":id")
  @HttpCode(204)
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @ApiOperation({
    summary: "Dissout l'équipe",
    description:
      "Supprime l'équipe, annule son inscription et donne la place libérée à la première équipe " +
      `en attente (#30). Ses liens d'invitation répondent 410. ${locked}`,
  })
  @ApiNoContentResponse({ description: "Équipe dissoute." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOrAdmin)
  @ApiNotFoundResponse(teamNotFound)
  @ApiConflictResponse({ type: TeamConflictDto, description: "imported, roster_locked." })
  @ApiTooManyRequestsResponse(tooMany)
  disband(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<void> {
    return this.teams.disband(id, user);
  }

  @Delete(":id/members/me")
  @HttpCode(204)
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @ApiOperation({
    summary: "Quitte l'équipe",
    description: `Le capitaine doit d'abord transférer le capitanat ou dissoudre l'équipe. ${locked}`,
  })
  @ApiNoContentResponse({
    description: "J'ai quitté l'équipe. " + CHECK_IN_HEADER_DOC,
    headers: CHECK_IN_HEADER,
  })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Équipe introuvable, ou je n'en suis pas membre." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "imported, captain_must_transfer, roster_locked.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  async leave(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    signalCheckIn(reply, await this.teams.leave(id, user));
  }

  @Patch(":id/members/:userId")
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @memberParam
  @ApiOperation({
    summary: "Change le rôle d'un membre (titulaire ou remplaçant)",
    description:
      `Composition revalidée (titulaires ≤ teamSize, remplaçants ≤ maxSubs). ${locked} ` +
      "Check-in (#32) : si l'équipe devient incomplète, son check-in est annulé " +
      "(checkIn.cancelledByRosterChange).",
  })
  @ApiBody({ type: MemberRoleDto })
  @ApiOkResponse({ type: TeamDto })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOrAdmin)
  @ApiNotFoundResponse({ description: "Équipe introuvable, ou joueur non membre." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "imported, roster_full (détail dans issues), roster_locked.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  setRole(
    @Param("id") id: string,
    @Param("userId") userId: string,
    @Body(new ZodValidationPipe(memberRoleSchema)) body: MemberRoleInput,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamView> {
    return this.teams.setRole(id, userId, body.role, user);
  }

  @Post(":id/members/swap")
  @HttpCode(200)
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @ApiOperation({
    summary: "Échange un titulaire et un remplaçant (#45)",
    description:
      "Capitaine ou administrateur. Permis avant ET après le verrou de composition (seul " +
      "changement possible en cours de tournoi) : les effectifs ne changent pas. Refusé si " +
      "l'équipe joue un match en cours ou en litige, ou si toutes les phases sont terminées. " +
      "Journal d'audit « team.members.swapped » (identifiants et rôles seulement).",
  })
  @ApiBody({ type: SwapMembersDto })
  @ApiOkResponse({ type: TeamDto })
  @ApiBadRequestResponse({
    description: "Corps invalide, titulaire qui n'est pas titulaire, remplaçant qui ne l'est pas.",
  })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOrAdmin)
  @ApiNotFoundResponse({ description: "Équipe introuvable, ou joueur non membre." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "imported, match_in_progress, tournament_finished.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  swapMembers(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(swapMembersSchema)) body: SwapMembersInput,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamView> {
    return this.teams.swapMembers(id, body, user);
  }

  @Delete(":id/members/:userId")
  @HttpCode(204)
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @memberParam
  @ApiOperation({
    summary: "Retire un membre",
    description: `Le capitaine ne peut pas être retiré (transfert d'abord). ${locked}`,
  })
  @ApiNoContentResponse({
    description: "Membre retiré. " + CHECK_IN_HEADER_DOC,
    headers: CHECK_IN_HEADER,
  })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOrAdmin)
  @ApiNotFoundResponse({ description: "Équipe introuvable, ou joueur non membre." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "imported, captain_must_transfer, roster_locked.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  async removeMember(
    @Param("id") id: string,
    @Param("userId") userId: string,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    signalCheckIn(reply, await this.teams.removeMember(id, userId, user));
  }

  @Post(":id/captain")
  @HttpCode(200)
  @Throttle(TEAM_THROTTLE)
  @teamParam
  @ApiOperation({
    summary: "Transfère le capitanat à un membre",
    description:
      "L'inscription de l'équipe passe au nouveau capitaine (il lit et modifie ses réponses). " +
      locked,
  })
  @ApiBody({ type: CaptainDto })
  @ApiOkResponse({ type: TeamDto })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(captainOrAdmin)
  @ApiNotFoundResponse({ description: "Équipe introuvable, ou joueur non membre." })
  @ApiConflictResponse({
    type: TeamConflictDto,
    description: "imported, already_captain, new_captain_rejected, roster_locked.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  transferCaptain(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(captainSchema)) body: CaptainInput,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamView> {
    return this.teams.transferCaptain(id, body.userId, user);
  }
}
