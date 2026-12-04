import { Body, Controller, Delete, Get, HttpCode, Param, Post } from "@nestjs/common";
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
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  CreateTemplateDto,
  CreateTournamentDto,
  NewEditionDto,
  SaveAsTemplateDto,
} from "./dto/create-tournament.dto";
import { TemplateDto, TournamentDto } from "./dto/tournament.dto";
import type { StoredTemplate, StoredTournament } from "./tournaments.repository";
import {
  createTemplateSchema,
  createTournamentSchema,
  newEditionSchema,
  saveAsTemplateSchema,
  type CreateTemplateInput,
  type CreateTournamentInput,
  type NewEditionInput,
  type SaveAsTemplateInput,
} from "./tournaments.schemas";
import { TournamentsService } from "./tournaments.service";

const invalidBody = "Champs invalides : une erreur par champ, avec une suggestion.";

/**
 * Création de tournois internes. Les corps sont validés par zod ; les classes DTO ne servent
 * qu'à la documentation OpenAPI. Les routes publiques (liste, détail) viendront avec les pages.
 */
@ApiTags("tournois")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Controller("tournaments")
export class TournamentsController {
  constructor(private readonly tournaments: TournamentsService) {}

  @Post()
  @Roles("admin")
  @ApiBody({ type: CreateTournamentDto })
  @ApiCreatedResponse({ type: TournamentDto, description: "Tournoi créé avec ses étapes." })
  @ApiBadRequestResponse({ description: invalidBody })
  @ApiNotFoundResponse({ description: "Jeu introuvable." })
  create(
    @Body(new ZodValidationPipe(createTournamentSchema)) body: CreateTournamentInput,
    @CurrentUser() user: AuthUser,
  ): Promise<StoredTournament> {
    return this.tournaments.create(body, user);
  }

  @Post(":id/duplicate")
  @Roles("admin")
  @ApiBody({ type: NewEditionDto })
  @ApiCreatedResponse({
    type: TournamentDto,
    description:
      "Copie des réglages et des étapes, sans inscrits ni matchs. La copie d'un tournoi importé " +
      "est un tournoi interne.",
  })
  @ApiBadRequestResponse({ description: invalidBody })
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  @ApiConflictResponse({
    description:
      "Réglages du tournoi source hors des règles d'un tournoi interne (détail par champ).",
  })
  duplicate(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(newEditionSchema)) body: NewEditionInput,
    @CurrentUser() user: AuthUser,
  ): Promise<StoredTournament> {
    return this.tournaments.duplicate(id, body, user);
  }

  @Post(":id/template")
  @Roles("admin")
  @ApiBody({ type: SaveAsTemplateDto })
  @ApiCreatedResponse({
    type: TemplateDto,
    description: "Réglages du tournoi enregistrés en modèle.",
  })
  @ApiBadRequestResponse({ description: invalidBody })
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  @ApiConflictResponse({
    description: "Nom de modèle déjà pris, ou réglages hors des règles d'un tournoi interne.",
  })
  saveAsTemplate(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(saveAsTemplateSchema)) body: SaveAsTemplateInput,
  ): Promise<StoredTemplate> {
    return this.tournaments.saveAsTemplate(id, body);
  }
}

/** Modèles de tournoi : réglages réutilisables, sans nom ni dates. */
@ApiTags("tournois")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("tournament-templates")
export class TournamentTemplatesController {
  constructor(private readonly tournaments: TournamentsService) {}

  @Get()
  @ApiOkResponse({ type: [TemplateDto], description: "Modèles triés par nom." })
  list(): Promise<StoredTemplate[]> {
    return this.tournaments.listTemplates();
  }

  @Get(":id")
  @ApiOkResponse({ type: TemplateDto })
  @ApiNotFoundResponse({ description: "Modèle introuvable." })
  get(@Param("id") id: string): Promise<StoredTemplate> {
    return this.tournaments.getTemplate(id);
  }

  @Post()
  @ApiBody({ type: CreateTemplateDto })
  @ApiCreatedResponse({ type: TemplateDto })
  @ApiBadRequestResponse({ description: invalidBody })
  @ApiNotFoundResponse({ description: "Jeu introuvable." })
  @ApiConflictResponse({ description: "Un modèle porte déjà ce nom." })
  create(
    @Body(new ZodValidationPipe(createTemplateSchema)) body: CreateTemplateInput,
  ): Promise<StoredTemplate> {
    return this.tournaments.createTemplate(body);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Modèle supprimé ; les tournois créés avec restent." })
  @ApiNotFoundResponse({ description: "Modèle introuvable." })
  remove(@Param("id") id: string): Promise<void> {
    return this.tournaments.deleteTemplate(id);
  }

  @Post(":id/tournaments")
  @ApiBody({ type: NewEditionDto })
  @ApiCreatedResponse({ type: TournamentDto, description: "Tournoi créé à partir du modèle." })
  @ApiBadRequestResponse({ description: invalidBody })
  @ApiNotFoundResponse({ description: "Modèle introuvable." })
  createTournament(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(newEditionSchema)) body: NewEditionInput,
    @CurrentUser() user: AuthUser,
  ): Promise<StoredTournament> {
    return this.tournaments.createFromTemplate(id, body, user);
  }
}
