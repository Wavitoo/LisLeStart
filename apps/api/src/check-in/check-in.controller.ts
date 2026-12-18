import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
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
import { CurrentUser, Public, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CHECK_IN_LIMITS as L, CHECK_IN_THROTTLE } from "./check-in.limits";
import { checkInSettingsSchema, type CheckInSettingsBody } from "./check-in.schemas";
import {
  CheckInService,
  type CheckInProcessView,
  type CheckInPublicView,
  type CheckInReportRow,
  type CheckInReportView,
  type MyCheckInView,
} from "./check-in.service";
import {
  CheckInConflictDto,
  CheckInProcessDto,
  CheckInPublicDto,
  CheckInReportDto,
  CheckInReportRowDto,
  CheckInSettingsDto,
  MyCheckInDto,
} from "./dto/check-in.dto";

const tournamentParam = ApiParam({ name: "id", description: "Tournoi interne." });
const teamParam = ApiParam({ name: "teamId", description: "Équipe inscrite au tournoi." });
const tooMany = { description: "Trop de requêtes (limite de débit par client)." };
const unauthorized = { description: "Pas de session valide." };
const adminOnly = { description: "Réservé aux administrateurs." };
const notFound = { description: "Tournoi introuvable." };

const WINDOW_RULE =
  "Plage : ouverte quand ouverture ≤ maintenant < fermeture (horloge du serveur, jamais celle " +
  "du client) ; à l'instant exact de la fermeture, le check-in est refusé.";
const CASCADE_RULE =
  "Cascade : à la fermeture, chaque inscription acceptée sans check-in devient NO_SHOW ; les " +
  "places libérées vont aux équipes COMPLÈTES de la liste d'attente, dans l'ordre d'arrivée " +
  "(les incomplètes sont sautées et gardent leur rang), avec une échéance personnelle " +
  `min(promotion + délai de grâce, début). Un remplaçant absent à son échéance devient NO_SHOW et ` +
  "la place passe au suivant, jusqu'à épuisement de la file ou le début du tournoi ; à partir du " +
  "début, plus aucune promotion.";

/**
 * Check-in et remplacement automatique des absents (#32). Toutes les règles (plage, échéances,
 * composition, permissions) sont vérifiées côté serveur, avec l'horloge du serveur.
 */
@ApiTags("check-in")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("tournaments")
export class CheckInController {
  constructor(private readonly checkIn: CheckInService) {}

  // --- Administration -----------------------------------------------------------------------

  @Put(":id/check-in-settings")
  @Roles("admin")
  @tournamentParam
  @ApiOperation({
    summary: "Règle la plage de check-in et le délai de grâce (ou null pour la supprimer)",
    description:
      `${WINDOW_RULE} Validations : ouverture < fermeture ≤ début du tournoi, fermeture à venir, ` +
      `délai de grâce de ${L.minGraceMinutes} à ${L.maxGraceMinutes} minutes. Refusé pour un ` +
      "tournoi importé, une fois une phase générée, ou une fois la plage actuelle close (elle a " +
      `pu être traitée). Sans plage : ni check-in ni remplacement. ${CASCADE_RULE}`,
  })
  @ApiBody({
    type: CheckInSettingsDto,
    description: "La plage, ou le JSON null pour supprimer le check-in.",
    examples: {
      plage: {
        summary: "Plage d'une heure et demie, délai de grâce de 10 minutes",
        value: {
          opensAt: "2027-01-23T08:00:00+01:00",
          closesAt: "2027-01-23T09:30:00+01:00",
          graceMinutes: 10,
        },
      },
      suppression: { summary: "Supprimer le check-in", value: null },
    },
  })
  @ApiOkResponse({ type: CheckInPublicDto, description: "Réglage appliqué ; état à jour." })
  @ApiBadRequestResponse({
    description: "Corps invalide : une erreur par champ (opensAt, closesAt, graceMinutes).",
  })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse(notFound)
  @ApiConflictResponse({
    type: CheckInConflictDto,
    description: "imported, frozen, check_in_settings_locked, check_in_closes_in_past.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  updateSettings(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(checkInSettingsSchema)) body: CheckInSettingsBody,
    @CurrentUser() user: AuthUser,
  ): Promise<CheckInPublicView> {
    return this.checkIn.updateSettings(id, body, user);
  }

  @Get(":id/check-in/report")
  @Roles("admin")
  @tournamentParam
  @ApiOperation({
    summary: "Rapport du check-in, équipe par équipe (pseudos)",
    description:
      "État de chaque inscription acceptée ou absente : confirmée, en attente, remplaçant promu " +
      "avec son échéance, absente, NO_SHOW, remplacée (lien replaces / replacedBy). Réservé aux " +
      "administrateurs : c'est la seule vue du check-in avec des pseudos.",
  })
  @ApiOkResponse({ type: CheckInReportDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse(notFound)
  @ApiTooManyRequestsResponse(tooMany)
  report(@Param("id") id: string): Promise<CheckInReportView> {
    return this.checkIn.report(id);
  }

  @Post(":id/check-in/process")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @ApiOperation({
    summary: "Traite le check-in maintenant (absents et remplaçants)",
    description:
      "Le même traitement que la tâche planifiée et que celui qui précède la génération : " +
      `idempotent (le relancer à la même heure ne change rien). ${CASCADE_RULE}`,
  })
  @ApiOkResponse({ type: CheckInProcessDto, description: "Comptes du traitement, sans nom." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse(notFound)
  @ApiTooManyRequestsResponse(tooMany)
  process(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<CheckInProcessView> {
    return this.checkIn.process(id, user.id);
  }

  @Post(":id/teams/:teamId/check-in")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @teamParam
  @ApiOperation({
    summary: "Check-in au nom d'une équipe (administrateur)",
    description:
      "Avant la génération, même échéance passée ; l'équipe doit être complète. Équipe importée " +
      "par fichier (#47) : confirmée sans inscription ni contrôle de composition (journal : " +
      "team.checkedIn). Une équipe " +
      "absente (NO_SHOW) est remise en ACCEPTED et confirmée seulement s'il reste une place " +
      "(sinon 409 no_free_place). Journal d'audit : registration.checkedIn (onBehalf), " +
      "registration.reinstated.",
  })
  @ApiOkResponse({ type: CheckInReportRowDto, description: "État de l'équipe dans le rapport." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou équipe introuvable." })
  @ApiConflictResponse({
    type: CheckInConflictDto,
    description:
      "imported, frozen, check_in_not_configured, not_accepted, roster_incomplete, no_free_place.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  adminCheckIn(
    @Param("id") id: string,
    @Param("teamId") teamId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<CheckInReportRow> {
    return this.checkIn.adminCheckIn(id, teamId, user);
  }

  @Delete(":id/teams/:teamId/check-in")
  @HttpCode(200)
  @Roles("admin")
  @tournamentParam
  @ApiParam({ name: "teamId", description: "Équipe importée par fichier (#47)." })
  @ApiOperation({
    summary: "Annule le check-in d'une équipe importée (administrateur)",
    description:
      "Équipes importées par fichier seulement (#47 : sans inscription, le check-in est fait " +
      "par l'administrateur), avant la génération. Idempotent. Journal d'audit : " +
      "team.checkInCancelled.",
  })
  @ApiOkResponse({ type: CheckInReportRowDto, description: "État de l'équipe dans le rapport." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse(adminOnly)
  @ApiNotFoundResponse({ description: "Tournoi ou équipe introuvable." })
  @ApiConflictResponse({
    type: CheckInConflictDto,
    description: "imported, frozen, check_in_not_configured, not_imported_team.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  adminCancelImportedCheckIn(
    @Param("id") id: string,
    @Param("teamId") teamId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<CheckInReportRow> {
    return this.checkIn.adminCancelImportedCheckIn(id, teamId, user);
  }

  // --- Public -------------------------------------------------------------------------------

  @Get(":id/check-in")
  @Public()
  @tournamentParam
  @ApiOperation({
    summary: "État public du check-in",
    description: `État de la plage, fenêtre et compteurs. Aucun nom. ${WINDOW_RULE}`,
  })
  @ApiOkResponse({ type: CheckInPublicDto })
  @ApiNotFoundResponse(notFound)
  @ApiTooManyRequestsResponse(tooMany)
  publicState(@Param("id") id: string): Promise<CheckInPublicView> {
    return this.checkIn.publicState(id);
  }

  // --- Joueur ou capitaine ------------------------------------------------------------------

  @Get(":id/check-in/me")
  @tournamentParam
  @ApiOperation({
    summary: "Mon check-in : état, échéance, ce qui me bloque",
    description:
      "Faute de notifications, c'est ici qu'un remplaçant promu voit son échéance personnelle. " +
      "En équipe : l'état de mon équipe (seul le capitaine peut agir).",
  })
  @ApiOkResponse({ type: MyCheckInDto })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je ne suis pas inscrit." })
  @ApiTooManyRequestsResponse(tooMany)
  mine(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<MyCheckInView> {
    return this.checkIn.mine(id, user);
  }

  @Post(":id/check-in")
  @HttpCode(200)
  @Throttle(CHECK_IN_THROTTLE)
  @tournamentParam
  @ApiOperation({
    summary: "Je fais mon check-in (solo) ou celui de mon équipe (capitaine)",
    description:
      "Idempotent. Conditions : inscription acceptée ; plage ouverte, ou échéance personnelle à " +
      "venir pour un remplaçant promu ; équipe complète ; matchs pas générés. " +
      WINDOW_RULE,
  })
  @ApiOkResponse({ type: MyCheckInDto, description: "Check-in fait (ou déjà fait)." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse({ description: "Simple membre d'une équipe : seul le capitaine agit." })
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je ne suis pas inscrit." })
  @ApiConflictResponse({
    type: CheckInConflictDto,
    description:
      "imported, frozen, check_in_not_configured, check_in_not_open, check_in_closed, " +
      "not_accepted (avec le statut : en attente, liste d'attente, refusée, annulée), no_show, " +
      "roster_incomplete (avec missingStarters et issues).",
  })
  @ApiTooManyRequestsResponse(tooMany)
  doCheckIn(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<MyCheckInView> {
    return this.checkIn.checkIn(id, user);
  }

  @Delete(":id/check-in")
  @HttpCode(204)
  @Throttle(CHECK_IN_THROTTLE)
  @tournamentParam
  @ApiOperation({
    summary: "J'annule mon check-in (ou celui de mon équipe)",
    description: "Tant que la plage (ou mon échéance personnelle) est ouverte. Idempotent.",
  })
  @ApiNoContentResponse({ description: "Check-in annulé (ou pas fait)." })
  @ApiUnauthorizedResponse(unauthorized)
  @ApiForbiddenResponse({ description: "Simple membre d'une équipe : seul le capitaine agit." })
  @ApiNotFoundResponse({ description: "Tournoi introuvable, ou je ne suis pas inscrit." })
  @ApiConflictResponse({
    type: CheckInConflictDto,
    description:
      "imported, frozen, check_in_not_configured, check_in_closed, not_accepted, no_show.",
  })
  @ApiTooManyRequestsResponse(tooMany)
  cancel(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<void> {
    return this.checkIn.cancel(id, user);
  }
}
