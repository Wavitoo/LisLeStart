import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type {
  AdminOverview,
  AdminTournamentDetail,
  AdminTournamentSummary,
  Dispute,
  PredictionSettings,
  StartggStatusResponse,
} from "@lislestart/shared";
import { Roles, SESSION_COOKIE } from "../auth/access";
import { AdminService } from "./admin.service";

const notFound = { description: "Tournoi introuvable." };

/** Lectures du back-office (issue #175) : les écritures restent sur les routes métier. */
@ApiTags("administration")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("admin")
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get("overview")
  @ApiOperation({
    summary: "Tableau de bord : tournois, matchs à saisir, litiges, imports start.gg",
  })
  @ApiOkResponse({ description: "Vue d'ensemble, avec l'heure du serveur." })
  overview(): Promise<AdminOverview> {
    return this.admin.overview();
  }

  @Get("tournaments")
  @ApiOperation({ summary: "Tous les tournois, privés et importés compris (200 au plus)" })
  @ApiOkResponse({ description: "Du plus récent au plus ancien." })
  tournaments(): Promise<AdminTournamentSummary[]> {
    return this.admin.tournaments();
  }

  @Get("tournaments/:id")
  @ApiOperation({
    summary: "Page d'administration d'un tournoi",
    description:
      "Inscriptions, check-in, seeding, matchs (planning, retards) et imports de fichier.",
  })
  @ApiOkResponse({ description: "Tout ce que gère la page du tournoi." })
  @ApiNotFoundResponse(notFound)
  tournament(@Param("id") id: string): Promise<AdminTournamentDetail> {
    return this.admin.tournament(id);
  }

  @Get("tournaments/:id/prediction-settings")
  @ApiOperation({ summary: "Mode et barème des pronostics de chaque étape" })
  @ApiOkResponse({ description: "Une ligne par étape, dans l'ordre." })
  @ApiNotFoundResponse(notFound)
  predictionSettings(@Param("id") id: string): Promise<PredictionSettings[]> {
    return this.admin.predictionSettings(id);
  }

  @Get("disputes")
  @ApiOperation({ summary: "Litiges ouverts et tranchés, du plus récent (100 au plus)" })
  @ApiOkResponse({ description: "Déclarations de chaque camp, preuves et décision." })
  disputes(): Promise<Dispute[]> {
    return this.admin.disputes();
  }

  @Get("startgg")
  @ApiOperation({ summary: "Tournois importés de start.gg et état de leur synchronisation" })
  @ApiOkResponse({
    description:
      "`configured` : false sans jeton start.gg (recherche et import en 503) ; `rateLimit` : quota restant, null sans jeton.",
  })
  startgg(): Promise<StartggStatusResponse> {
    return this.admin.startgg();
  }
}
