import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
} from "@nestjs/common";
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
  ApiQuery,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import type { FastifyReply } from "fastify";
import { CurrentUser, Public, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  AcceptedListDto,
  AdminRegistrationDto,
  AnswersDto,
  MyRegistrationDto,
  RegistrationConflictDto,
  RegistrationFieldDto,
  RegistrationFieldsDto,
  RegistrationPageDto,
  RegistrationSettingsDto,
  RegistrationSummaryDto,
  RejectDto,
} from "./dto/registrations.dto";
import { fieldsBodySchema, type FieldsBody } from "./registration-fields";
import { REGISTRATION_LIMITS as L, REGISTRATION_THROTTLE } from "./registration.limits";
import {
  answersBodySchema,
  listQuerySchema,
  registrationSettingsSchema,
  rejectBodySchema,
  REGISTRATION_STATUSES,
  type AnswersBody,
  type ListQuery,
  type RegistrationSettingsInput,
  type RejectInput,
} from "./registrations.schemas";
import {
  RegistrationsService,
  type AcceptedListView,
  type AdminRegistrationView,
  type FieldView,
  type MyRegistrationView,
  type RegistrationPageView,
  type RegistrationSummaryView,
} from "./registrations.service";

const tournamentParam = ApiParam({ name: "id", description: "Tournoi interne." });
const registrationParam = ApiParam({ name: "registrationId", description: "Inscription." });
const tooMany = { description: "Trop de requêtes (limite de débit par client)." };
const unauthorized = { description: "Pas de session valide." };
const adminOnly = { description: "Réservé aux administrateurs." };
const notFound = { description: "Tournoi introuvable." };
const invalidBody = { description: "Corps invalide : une erreur par champ, en français." };
const privacy =
  "Minimisation : ne demande que ce qui sert à organiser le tournoi. Évite toute donnée " +
  "personnelle inutile (adresse, téléphone, date de naissance, données de santé…) : les réponses " +
  "ne sont lisibles que par les administrateurs et leur auteur, jamais publiées ni journalisées.";

/**
 * Inscriptions à un tournoi interne (#30) : modes ouvert, sur validation ou fermé ; places et liste
 * d'attente ; champs personnalisés. Les corps sont validés par zod ; toutes les règles (fenêtre
 * de dates, places, gel) sont vérifiées côté serveur, avec l'horloge du serveur.
 */
@ApiTags("inscriptions")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("tournaments")
export class RegistrationsController {
  constructor(private readonly registrations: RegistrationsService) {}

  // --- Administration -----------------------------------------------------------------------

  @Put(":id/registration-settings")
  @Roles("admin")
  @tournamentParam
  @ApiOperation({
    summary: "Règle le mode, la fenêtre et le nombre de places",
    description:
      "Remplace le mode et la fenêtre (un champ absent vaut null). Une hausse du nombre de places " +
      "promeut aussitôt les premières personnes en attente, dans l'ordre d'arrivée. Refusé pour " +
      "un tournoi importé et une fois les matchs générés.",
  })
  @ApiBody({ type: RegistrationSettingsDto })
  @ApiOkResponse({
    type: RegistrationSummaryDto,
    description: "Réglages appliqués ; synthèse à jour.",
  })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse(notFound)
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description:
      "imported, frozen, invite_only (mode open sur un tournoi sur invitation), " +
      "capacity_below_accepted, capacity_below_qualifiers.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  updateSettings(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(registrationSettingsSchema)) body: RegistrationSettingsInput,
    @CurrentUser() user: AuthUser,
  ): Promise<RegistrationSummaryView> {
    return this.registrations.updateSettings(id, body, user);
  }

  @Put(":id/registration-fields")
  @Roles("admin")
  @tournamentParam
  @ApiOperation({
    summary: "Remplace les champs personnalisés du formulaire",
    description:
      `Au plus ${L.maxFields} champs ; l'ordre est celui de la liste. Après les premières ` +
      "inscriptions : ajouter un champ facultatif, changer libellé, aide et ordre, ajouter des " +
      "choix, élargir les bornes ; un champ retiré est archivé (ses réponses restent). Changer un " +
      "type, rendre un champ obligatoire ou retirer un choix est refusé (409). " +
      privacy,
  })
  @ApiBody({ type: RegistrationFieldsDto })
  @ApiOkResponse({ type: [RegistrationFieldDto], description: "Champs actifs, dans l'ordre." })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse(notFound)
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, frozen, ou fields_locked (détail par champ dans errors).",
  })
  @ApiTooManyRequestsResponse(tooMany)
  replaceFields(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(fieldsBodySchema)) body: FieldsBody,
    @CurrentUser() user: AuthUser,
  ): Promise<FieldView[]> {
    return this.registrations.replaceFields(id, body, user);
  }

  @Get(":id/registrations")
  @Roles("admin")
  @tournamentParam
  @ApiOperation({
    summary: "Liste des inscriptions, avec les réponses",
    description:
      "Ordre d'arrivée, paginé par curseur. Réponses visibles des administrateurs seulement.",
  })
  @ApiQuery({ name: "status", required: false, enum: REGISTRATION_STATUSES })
  @ApiQuery({ name: "cursor", required: false, description: "nextCursor de la page précédente." })
  @ApiQuery({ name: "limit", required: false, example: L.defaultPageSize })
  @ApiOkResponse({ type: RegistrationPageDto })
  @ApiBadRequestResponse({ description: "Filtre ou pagination invalide." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse(notFound)
  @ApiTooManyRequestsResponse(tooMany)
  list(
    @Param("id") id: string,
    @Query(new ZodValidationPipe(listQuerySchema)) query: ListQuery,
  ): Promise<RegistrationPageView> {
    return this.registrations.list(id, query);
  }

  @Post(":id/registrations/:registrationId/accept")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @registrationParam
  @ApiOperation({
    summary: "Accepte une demande (mode validation)",
    description:
      "ACCEPTED s'il reste une place (équipe solo créée), sinon WAITLISTED : la personne sera " +
      "promue automatiquement. Depuis la liste d'attente : ACCEPTED sur une place libre, " +
      "sinon 409 full. Idempotent pour une inscription déjà acceptée.",
  })
  @ApiOkResponse({ type: AdminRegistrationDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou inscription introuvable." })
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, frozen, rejected, cancelled, full.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  accept(
    @Param("id") id: string,
    @Param("registrationId") registrationId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminRegistrationView> {
    return this.registrations.accept(id, registrationId, user);
  }

  @Post(":id/registrations/:registrationId/waitlist")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @registrationParam
  @ApiOperation({
    summary: "Met une demande en liste d'attente",
    description:
      "PENDING → WAITLISTED en fin de file : la personne sera promue automatiquement quand une " +
      "place se libère. Refusé (409 places_available) tant qu'il reste des places libres. " +
      "Idempotent pour une inscription déjà en attente.",
  })
  @ApiOkResponse({ type: AdminRegistrationDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou inscription introuvable." })
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, frozen, not_pending, places_available.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  waitlist(
    @Param("id") id: string,
    @Param("registrationId") registrationId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminRegistrationView> {
    return this.registrations.waitlist(id, registrationId, user);
  }

  @Post(":id/registrations/:registrationId/reopen")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @registrationParam
  @ApiOperation({
    summary: "Remet une inscription à valider",
    description:
      "REJECTED ou WAITLISTED → PENDING : la demande revient à valider, sans place réservée. " +
      "Idempotent pour une demande déjà à valider.",
  })
  @ApiOkResponse({ type: AdminRegistrationDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou inscription introuvable." })
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, frozen, not_reopenable.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  reopen(
    @Param("id") id: string,
    @Param("registrationId") registrationId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminRegistrationView> {
    return this.registrations.reopen(id, registrationId, user);
  }

  @Post(":id/registrations/:registrationId/reject")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @registrationParam
  @ApiOperation({
    summary: "Refuse une demande",
    description:
      "REJECTED, motif facultatif ; pas de nouvelle demande possible. Une place libérée est " +
      "aussitôt donnée à la première personne en attente.",
  })
  @ApiBody({ type: RejectDto, required: false })
  @ApiOkResponse({ type: AdminRegistrationDto })
  @ApiBadRequestResponse(invalidBody)
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou inscription introuvable." })
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, frozen, cancelled.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  reject(
    @Param("id") id: string,
    @Param("registrationId") registrationId: string,
    @Body(new ZodValidationPipe(rejectBodySchema)) body: RejectInput,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminRegistrationView> {
    return this.registrations.reject(id, registrationId, body.reason, user);
  }

  @Delete(":id/registrations/:registrationId")
  @HttpCode(204)
  @Roles("admin")
  @tournamentParam
  @registrationParam
  @ApiOperation({
    summary: "Retire un inscrit",
    description:
      "Statut REJECTED (pas de nouvelle demande), équipe solo supprimée, place donnée à la " +
      "première personne en attente. Refusé une fois les matchs générés (forfait : issue #45).",
  })
  @ApiNoContentResponse({ description: "Inscription retirée (ou déjà refusée)." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou inscription introuvable." })
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, frozen, cancelled.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  remove(
    @Param("id") id: string,
    @Param("registrationId") registrationId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    return this.registrations.remove(id, registrationId, user);
  }

  // --- Public -------------------------------------------------------------------------------

  @Get(":id/registration-fields")
  @Public()
  @tournamentParam
  @ApiOperation({
    summary: "Formulaire d'inscription",
    description: "Champs actifs (non archivés), dans l'ordre. Aucune réponse.",
  })
  @ApiOkResponse({ type: [RegistrationFieldDto] })
  @ApiNotFoundResponse(notFound)
  @ApiTooManyRequestsResponse(tooMany)
  fields(@Param("id") id: string): Promise<FieldView[]> {
    return this.registrations.fields(id);
  }

  @Get(":id/registrations/summary")
  @Public()
  @tournamentParam
  @ApiOperation({
    summary: "Synthèse publique des inscriptions",
    description: "Mode, fenêtre, état, places et longueur de la liste d'attente. Aucun nom.",
  })
  @ApiOkResponse({ type: RegistrationSummaryDto })
  @ApiNotFoundResponse(notFound)
  @ApiTooManyRequestsResponse(tooMany)
  summary(@Param("id") id: string): Promise<RegistrationSummaryView> {
    return this.registrations.summary(id);
  }

  @Get(":id/registrations/accepted")
  @Public()
  @tournamentParam
  @ApiOperation({
    summary: "Inscrits acceptés (tournoi public)",
    description: "Pseudos seulement. 404 pour un tournoi sur invitation.",
  })
  @ApiOkResponse({ type: AcceptedListDto })
  @ApiNotFoundResponse({ description: "Tournoi introuvable ou sur invitation." })
  @ApiTooManyRequestsResponse(tooMany)
  accepted(@Param("id") id: string): Promise<AcceptedListView> {
    return this.registrations.accepted(id);
  }

  // --- Utilisateur connecté -----------------------------------------------------------------

  @Post(":id/registrations")
  @Throttle(REGISTRATION_THROTTLE)
  @tournamentParam
  @ApiOperation({
    summary: "S'inscrire (solo)",
    description:
      "Mode open : ACCEPTED s'il reste une place (équipe solo créée), sinon WAITLISTED. Mode " +
      "validation : PENDING. Déjà inscrit : 200 avec l'état actuel. Après une annulation : la " +
      "demande repart en fin de file. Tournoi par équipe : 409 (issue #31).",
  })
  @ApiBody({ type: AnswersDto, required: false })
  @ApiCreatedResponse({ type: MyRegistrationDto, description: "Demande enregistrée." })
  @ApiOkResponse({ type: MyRegistrationDto, description: "Déjà inscrit : état actuel, inchangé." })
  @ApiBadRequestResponse({
    description: "Réponses invalides : une erreur par champ (answers.<clé>).",
  })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse(notFound)
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, team_tournament, closed, not_yet_open, ended, frozen, rejected.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  async register(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(answersBodySchema)) body: AnswersBody,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<MyRegistrationView> {
    const result = await this.registrations.register(id, body, user);
    reply.status(result.created ? 201 : 200);
    return result.registration;
  }

  @Get(":id/registrations/me")
  @tournamentParam
  @ApiOperation({ summary: "Mon inscription, mon statut, mon rang en liste d'attente" })
  @ApiOkResponse({ type: MyRegistrationDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je ne suis pas inscrit." })
  @ApiTooManyRequestsResponse(tooMany)
  mine(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<MyRegistrationView> {
    return this.registrations.mine(id, user);
  }

  @Put(":id/registrations/me")
  @Throttle(REGISTRATION_THROTTLE)
  @tournamentParam
  @ApiOperation({
    summary: "Modifie mes réponses",
    description:
      "Tant que les inscriptions sont ouvertes et les matchs pas générés. Réponses revalidées ; " +
      "celles aux champs archivés restent.",
  })
  @ApiBody({ type: AnswersDto })
  @ApiOkResponse({ type: MyRegistrationDto })
  @ApiBadRequestResponse({
    description: "Réponses invalides : une erreur par champ (answers.<clé>).",
  })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je ne suis pas inscrit." })
  @ApiConflictResponse({
    type: RegistrationConflictDto,
    description: "imported, not_active, closed, not_yet_open, ended, frozen.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  updateMine(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(answersBodySchema)) body: AnswersBody,
    @CurrentUser() user: AuthUser,
  ): Promise<MyRegistrationView> {
    return this.registrations.updateMine(id, body, user);
  }

  @Delete(":id/registrations/me")
  @HttpCode(204)
  @tournamentParam
  @ApiOperation({
    summary: "Annule mon inscription",
    description:
      "Réponses effacées ; une place libérée va à la première personne en attente. Refusé une " +
      "fois les matchs générés : déclarer un forfait (issue #45). Idempotent.",
  })
  @ApiNoContentResponse({ description: "Inscription annulée (ou déjà annulée)." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je ne suis pas inscrit." })
  @ApiConflictResponse({ type: RegistrationConflictDto, description: "frozen, rejected." })
  @ApiTooManyRequestsResponse(tooMany)
  cancelMine(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<void> {
    return this.registrations.cancelMine(id, user);
  }
}
