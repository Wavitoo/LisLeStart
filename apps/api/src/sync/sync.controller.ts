import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put } from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { SyncConflictDto, SyncSettingsDto, SyncStatusDto, SyncTooManyDto } from "./dto/sync.dto";
import { SYNC_CONFIG, type SyncConfig } from "./sync.config";
import { syncSettingsSchema, type SyncSettingsBody } from "./sync.schemas";
import { SyncService, type SyncStatusView } from "./sync.service";

const tournamentParam = ApiParam({ name: "id", description: "Tournoi importé depuis start.gg." });
const tooMany = "Trop de requêtes sur cette route (limite de débit par client).";
const unavailable =
  "Connecteur non configuré (jeton absent) ou planificateur injoignable (Redis) : la " +
  "synchronisation est suspendue, le reste de l'API fonctionne.";

/** Synchronisation start.gg d'un tournoi importé (#57), réservée aux administrateurs. */
@ApiTags("synchronisation")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("tournaments")
export class SyncController {
  private readonly settings: ZodValidationPipe<ReturnType<typeof syncSettingsSchema>>;

  constructor(
    private readonly sync: SyncService,
    @Inject(SYNC_CONFIG) config: SyncConfig,
  ) {
    this.settings = new ZodValidationPipe(syncSettingsSchema(config));
  }

  @Get(":id/sync")
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @tournamentParam
  @ApiOperation({
    summary: "Statut de la synchronisation",
    description:
      "État, fenêtre, dernier succès, prochaine passe, échecs, disjoncteur, requêtes utilisées, " +
      "âge du cache et avertissements. Aucun jeton, aucun pseudo.",
  })
  @ApiOkResponse({ type: SyncStatusDto })
  @ApiNotFoundResponse({ description: "Tournoi introuvable ou non importé de start.gg." })
  @ApiTooManyRequestsResponse({ description: tooMany })
  status(@Param("id") id: string): Promise<SyncStatusView> {
    return this.sync.status(id);
  }

  @Put(":id/sync")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @tournamentParam
  @ApiBody({ type: SyncSettingsDto })
  @ApiOperation({
    summary: "Active ou arrête la synchronisation",
    description:
      "Activation : tâche planifiée pendant la fenêtre (début prévu − 30 min → fin prévue + 2 h, " +
      "ou jusqu'à la fin de la finale), intervalle adaptatif, budget de requêtes vérifié. " +
      "Réactiver une synchronisation en pause ou au jeton refusé la reprend. Idempotent.",
  })
  @ApiOkResponse({ type: SyncStatusDto })
  @ApiBadRequestResponse({ description: "Corps invalide (message en français par champ)." })
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  @ApiConflictResponse({
    type: SyncConflictDto,
    description:
      "Tournoi non importé de start.gg, lien de la source inconnu, tournoi terminé, ou capacité " +
      "dépassée (trop de tournois, budget de requêtes, événement trop grand).",
  })
  @ApiTooManyRequestsResponse({ description: tooMany })
  @ApiServiceUnavailableResponse({ description: unavailable })
  configure(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthUser,
  ): Promise<SyncStatusView> {
    const input: SyncSettingsBody = this.settings.transform(body);
    return this.sync.configure(id, input, user);
  }

  @Post(":id/sync/run")
  @HttpCode(202)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @tournamentParam
  @ApiOperation({
    summary: "Déclenche une passe immédiate",
    description:
      "Passe mise en file (même limiteur que le reste : jamais de dépassement du budget). Une " +
      "synchronisation en pause est reprise (reprise manuelle). Délai minimal entre deux " +
      "déclenchements manuels (SYNC_MANUAL_RUN_MIN_SECONDS).",
  })
  @ApiAcceptedResponse({ type: SyncStatusDto })
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  @ApiConflictResponse({
    type: SyncConflictDto,
    description: "Synchronisation pas activée, tournoi non importé ou terminé.",
  })
  @ApiTooManyRequestsResponse({
    type: SyncTooManyDto,
    description: "Déclenchement manuel trop rapproché (retryAfterSeconds), ou limite de débit.",
  })
  @ApiServiceUnavailableResponse({ description: unavailable })
  run(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<SyncStatusView> {
    return this.sync.runNow(id, user);
  }
}
