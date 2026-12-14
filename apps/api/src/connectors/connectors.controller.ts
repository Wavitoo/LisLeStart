import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiQuery,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import type { ConnectorPreview, ConnectorSearchPage } from "./connector.types";
import {
  AlreadyImportedDto,
  AnonymizeResultDto,
  ConnectorDto,
  ConnectorErrorDto,
  ImportDto,
  ImportedTournamentDto,
  ImportResultDto,
  PreviewDto,
  PurgeResultDto,
  ResolveDto,
  SearchPageDto,
} from "./dto/connectors.dto";
import { ImportService, type ConnectorInfo, type ImportResultView } from "./import/import.service";
import {
  ImportedTournamentsService,
  type AnonymizeView,
  type ImportedTournamentView,
  type PurgeView,
} from "./import/imported-tournaments.service";

/**
 * Débits par administrateur et par minute : en dessous de la limite de start.gg (le limiteur du
 * connecteur la protège de toute façon) et sans moissonnage possible.
 */
const SEARCH_THROTTLE = { default: { limit: 20, ttl: 60_000 } };
const RESOLVE_THROTTLE = { default: { limit: 20, ttl: 60_000 } };
const IMPORT_THROTTLE = { default: { limit: 5, ttl: 60_000 } };

const notConfigured =
  "Connecteur non configuré (jeton absent sur le serveur). Le reste de la plateforme fonctionne.";
const upstream =
  "Jeton refusé par la source, erreur ou limite de la source, réponse mal formée. Message sans " +
  "aucune valeur sensible.";

const connectorParam = ApiParam({ name: "id", example: "startgg", description: "Connecteur." });

/** Connecteurs de sources externes : recherche, aperçu et import d'un événement. */
@ApiTags("connecteurs")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("connectors")
export class ConnectorsController {
  constructor(private readonly imports: ImportService) {}

  @Get()
  @ApiOperation({
    summary: "Connecteurs disponibles",
    description:
      "Liste les connecteurs et indique s'ils sont configurés (jeton présent). Le jeton n'est " +
      "jamais renvoyé ni journalisé.",
  })
  @ApiOkResponse({ type: [ConnectorDto] })
  list(): ConnectorInfo[] {
    return this.imports.list();
  }

  @Get(":id/search")
  @Throttle(SEARCH_THROTTLE)
  @connectorParam
  @ApiQuery({
    name: "name",
    example: "Exemple",
    description: "Nom du tournoi (2 à 60 caractères).",
  })
  @ApiQuery({ name: "page", required: false, example: 1, description: "Page (1 à 50)." })
  @ApiOperation({
    summary: "Recherche de tournois par nom",
    description:
      "Interroge la source (une requête). Les résultats ne sont ni stockés ni journalisés. " +
      "Nom nettoyé (Unicode normalisé, caractères de contrôle retirés) et borné.",
  })
  @ApiOkResponse({ type: SearchPageDto })
  @ApiBadRequestResponse({ description: "Nom ou page invalide (message en français par champ)." })
  @ApiNotFoundResponse({ description: "Connecteur inconnu." })
  @ApiBadGatewayResponse({ type: ConnectorErrorDto, description: upstream })
  @ApiServiceUnavailableResponse({ type: ConnectorErrorDto, description: notConfigured })
  search(
    @Param("id") id: string,
    @Query("name") name: unknown,
    @Query("page") page: unknown,
  ): Promise<ConnectorSearchPage> {
    return this.imports.search(id, name, page);
  }

  @Post(":id/resolve")
  @HttpCode(200)
  @Throttle(RESOLVE_THROTTLE)
  @connectorParam
  @ApiOperation({
    summary: "Aperçu d'un tournoi par URL ou référence (rien n'est écrit)",
    description:
      "Corps : `url` OU `reference`. L'URL n'est JAMAIS appelée : on en extrait le chemin du " +
      "tournoi (et de l'événement). Formes acceptées : http(s), start.gg ou www.start.gg, avec ou " +
      "sans barre finale ni paramètres, sous-chemins (/brackets/…). Renvoie le tournoi, ses " +
      "événements, et pour l'événement visé : jeu, phases (dont celles non prises en charge), " +
      "inscrits, sets et avertissements. Requêtes légères uniquement.",
  })
  @ApiOkResponse({ type: PreviewDto })
  @ApiBadRequestResponse({
    description:
      "URL invalide (autre hôte, hôte ressemblant, identifiants dans l'URL, schéma autre que " +
      "http(s), événement manquant) ou corps sans `url` ni `reference`.",
  })
  @ApiNotFoundResponse({ description: "Connecteur, tournoi ou événement introuvable." })
  @ApiBadGatewayResponse({ type: ConnectorErrorDto, description: upstream })
  @ApiServiceUnavailableResponse({ type: ConnectorErrorDto, description: notConfigured })
  resolve(@Param("id") id: string, @Body() body: ResolveDto): Promise<ConnectorPreview> {
    const hasUrl = body.url !== undefined;
    const hasReference = body.reference !== undefined;
    if (hasUrl === hasReference) {
      throw new BadRequestException({
        statusCode: 400,
        message: "Donne soit un lien (url), soit une référence (reference).",
        errors: [{ field: "url", message: "Colle un lien start.gg ou choisis un résultat." }],
      });
    }
    return this.imports.resolve(id, hasUrl ? { url: body.url! } : { reference: body.reference! });
  }

  @Post(":id/import")
  @Throttle(IMPORT_THROTTLE)
  @connectorParam
  @ApiOperation({
    summary: "Importe UN événement, en lecture seule",
    description:
      "Crée en une transaction le tournoi (source, identifiant externe, lecture seule), ses " +
      "phases, ses équipes (nom public et tête de série ; aucun compte utilisateur), ses matchs, " +
      "manches et statistiques, et un événement de résultat IMPORTED par match terminé. Les " +
      "matchs commencés ou terminés sont fermés aux pronostics. Champ absent à la source : " +
      "avertissement, jamais d'échec.",
  })
  @ApiCreatedResponse({ type: ImportResultDto })
  @ApiBadRequestResponse({ description: "Référence invalide ou sans événement." })
  @ApiNotFoundResponse({ description: "Connecteur, tournoi ou événement introuvable." })
  @ApiConflictResponse({
    type: AlreadyImportedDto,
    description: "Événement déjà importé (re-synchronisation : issue #57).",
  })
  @ApiPayloadTooLargeResponse({
    description: "Événement au-delà des plafonds d'import (1024 inscrits, 4096 sets).",
  })
  @ApiBadGatewayResponse({ type: ConnectorErrorDto, description: upstream })
  @ApiServiceUnavailableResponse({ type: ConnectorErrorDto, description: notConfigured })
  import(
    @Param("id") id: string,
    @Body() body: ImportDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ImportResultView> {
    return this.imports.import(id, body.reference, user);
  }
}

/** Tournois importés : lecture avec mention d'origine, purge et anonymisation. */
@ApiTags("connecteurs")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("imported-tournaments")
export class ImportedTournamentsController {
  constructor(private readonly tournaments: ImportedTournamentsService) {}

  @Get(":id")
  @ApiOperation({
    summary: "Un tournoi importé, ses phases et son classement",
    description:
      "Avec `source`, `sourceUrl` et `attribution` sur le tournoi, chaque phase et chaque " +
      "ligne du classement, pour afficher la mention d'origine.",
  })
  @ApiOkResponse({ type: ImportedTournamentDto })
  @ApiNotFoundResponse({ description: "Tournoi importé introuvable (ou tournoi interne)." })
  get(@Param("id") id: string): Promise<ImportedTournamentView> {
    return this.tournaments.get(id);
  }

  @Delete(":id")
  @ApiOperation({
    summary: "Purge un tournoi importé (conservation des données)",
    description:
      "Supprime en une transaction le tournoi et toutes ses données : phases, équipes, matchs, " +
      "manches, événements de résultat, pronostics et Pick'em. Le journal d'audit garde une " +
      "entrée « tournament.purged » avec des comptes, sans aucun pseudo.",
  })
  @ApiOkResponse({ type: PurgeResultDto })
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  @ApiConflictResponse({ description: "Tournoi interne : il ne se purge pas ici." })
  purge(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<PurgeView> {
    return this.tournaments.purge(id, user);
  }

  @Post(":id/teams/:teamId/anonymize")
  @HttpCode(200)
  @ApiOperation({
    summary: "Anonymise un participant importé (sur demande)",
    description:
      "Remplace son nom public par « Participant anonymisé n ». Le nom n'apparaît nulle part " +
      "ailleurs (matchs et résultats ne contiennent que des identifiants). Idempotent ; entrée " +
      "d'audit « participant.anonymized » sans aucun nom.",
  })
  @ApiOkResponse({ type: AnonymizeResultDto })
  @ApiNotFoundResponse({ description: "Tournoi ou participant introuvable." })
  @ApiConflictResponse({ description: "Tournoi interne." })
  anonymize(
    @Param("id") id: string,
    @Param("teamId") teamId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AnonymizeView> {
    return this.tournaments.anonymize(id, teamId, user);
  }
}
