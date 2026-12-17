import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { InvalidationConflictDto } from "../matches/dto/correct-result.dto";
import {
  DisqualificationPreviewDto,
  DisqualificationResponseDto,
  DisqualifyDto,
  ForfeitDto,
  ForfeitResponseDto,
  LateDto,
  LateResponseDto,
  ReinstateDto,
} from "./dto/forfeits.dto";
import {
  disqualificationPreviewSchema,
  disqualifySchema,
  forfeitSchema,
  lateSchema,
  reinstateSchema,
  type DisqualificationPreviewInput,
  type DisqualifyInput,
  type ForfeitInput,
  type LateInput,
  type ReinstateInput,
} from "./forfeits.schemas";
import {
  ForfeitsService,
  type DisqualificationPreview,
  type DisqualificationView,
  type ForfeitView,
  type LateView,
} from "./forfeits.service";

const IMPORTED = "Tournoi importé (lecture seule) : la source fait foi.";

/** Forfait et retard sur un match (#45), réservés aux administrateurs. */
@ApiTags("forfaits")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("matches")
export class MatchForfeitsController {
  constructor(private readonly forfeits: ForfeitsService) {}

  @Post(":id/forfeit")
  @HttpCode(200)
  @ApiOperation({
    summary: "Déclare un forfait (simple ou double)",
    description:
      "Enregistre un ResultEvent (ENTERED, ou CORRECTED si le match était déjà décidé) sans " +
      "manche : le vainqueur avance comme après une saisie, avec un score de convention (réglage " +
      "forfeitScore de la phase, « min_win » par défaut : le nombre de manches pour gagner, 0 " +
      "en face). Statut « forfeit ». Pronostics : points du vainqueur, jamais de bonus de score " +
      "exact. Un second appel identique ne change rien (alreadyApplied).",
  })
  @ApiBody({ type: ForfeitDto })
  @ApiOkResponse({ type: ForfeitResponseDto })
  @ApiBadRequestResponse({
    description: "Corps invalide, ou forfeitingTeamId qui ne joue pas ce match.",
  })
  @ApiNotFoundResponse({ description: "Match introuvable." })
  @ApiConflictResponse({
    type: InvalidationConflictDto,
    description:
      `${IMPORTED} Aussi : poules, suisse ou FFA (#163), match exempt, en litige, participant ` +
      "manquant, match déjà gagné d'office, écriture concurrente, ou invalidation_required " +
      "(résultats en aval à confirmer avec confirmInvalidation: true).",
  })
  forfeit(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(forfeitSchema)) body: ForfeitInput,
    @CurrentUser() user: AuthUser,
  ): Promise<ForfeitView> {
    return this.forfeits.forfeit(id, body, user);
  }

  @Post(":id/late")
  @ApiOperation({
    summary: "Signale un retard",
    description:
      "Marqueur informatif (CompetitionEvent LATE, horloge du serveur), visible dans le champ " +
      "lateness du match. Aucun effet sur le résultat, l'arbre ni les pronostics : pour sanctionner " +
      "un retard, déclarer un forfait.",
  })
  @ApiBody({ type: LateDto })
  @ApiCreatedResponse({ type: LateResponseDto })
  @ApiBadRequestResponse({ description: "Corps invalide, ou équipe qui ne joue pas ce match." })
  @ApiNotFoundResponse({ description: "Match introuvable." })
  @ApiConflictResponse({ description: `${IMPORTED} Aussi : match déjà terminé.` })
  late(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(lateSchema)) body: LateInput,
    @CurrentUser() user: AuthUser,
  ): Promise<LateView> {
    return this.forfeits.late(id, body, user);
  }
}

/** Disqualification et réintégration d'une équipe (#45), réservées aux administrateurs. */
@ApiTags("forfaits")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("tournaments/:tournamentId/teams/:teamId")
export class TeamSanctionsController {
  constructor(private readonly forfeits: ForfeitsService) {}

  @Get("disqualification-preview")
  @ApiOperation({
    summary: "Aperçu d'une disqualification (aucune écriture)",
    description:
      "Matchs touchés, victoires d'office, résultats annulés, résultats invalidés en aval, rangs " +
      "qui changent, pronostics concernés et phases suivantes qui deviendraient périmées.",
  })
  @ApiQuery({ name: "scope", enum: ["stage", "tournament"] })
  @ApiQuery({ name: "stageId", required: false })
  @ApiQuery({ name: "policy", enum: ["keep", "void"], required: false })
  @ApiOkResponse({ type: DisqualificationPreviewDto })
  @ApiBadRequestResponse({
    description: "Paramètres invalides, ou ANNULER (void) sur une phase à élimination.",
  })
  @ApiNotFoundResponse({ description: "Tournoi, équipe ou phase introuvable." })
  @ApiConflictResponse({
    description: `${IMPORTED} Aussi : aucune phase générée, ou équipe absente de la phase.`,
  })
  preview(
    @Param("tournamentId") tournamentId: string,
    @Param("teamId") teamId: string,
    @Query(new ZodValidationPipe(disqualificationPreviewSchema))
    query: DisqualificationPreviewInput,
  ): Promise<DisqualificationPreview> {
    return this.forfeits.preview(tournamentId, teamId, query);
  }

  @Post("disqualify")
  @HttpCode(200)
  @ApiOperation({
    summary: "Disqualifie une équipe (une phase ou tout le tournoi)",
    description:
      "CompetitionEvent DISQUALIFIED en ajout seul, puis recalcul des phases. CONSERVER (keep) : " +
      "matchs joués gardés, matchs restants gagnés d'office par l'adversaire. ANNULER (void, " +
      "poules, suisse, FFA) : tous ses matchs ignorés. L'équipe est classée dernière et exclue " +
      "des qualifications. Un second appel identique ne change rien (alreadyApplied).",
  })
  @ApiBody({ type: DisqualifyDto })
  @ApiOkResponse({ type: DisqualificationResponseDto })
  @ApiBadRequestResponse({
    description: "Corps invalide, ou ANNULER (void) sur une phase à élimination.",
  })
  @ApiNotFoundResponse({ description: "Tournoi, équipe ou phase introuvable." })
  @ApiConflictResponse({
    type: InvalidationConflictDto,
    description:
      `${IMPORTED} Aussi : aucune phase générée, équipe absente de la phase, écriture ` +
      "concurrente, ou invalidation_required (à confirmer avec confirmInvalidation: true).",
  })
  disqualify(
    @Param("tournamentId") tournamentId: string,
    @Param("teamId") teamId: string,
    @Body(new ZodValidationPipe(disqualifySchema)) body: DisqualifyInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DisqualificationView> {
    return this.forfeits.disqualify(tournamentId, teamId, body, user);
  }

  @Post("reinstate")
  @HttpCode(200)
  @ApiOperation({
    summary: "Réintègre une équipe disqualifiée",
    description:
      "CompetitionEvent REINSTATED (même portée que la disqualification), puis recalcul : les " +
      "victoires d'office redeviennent des matchs à jouer. Un second appel ne change rien.",
  })
  @ApiBody({ type: ReinstateDto })
  @ApiOkResponse({ type: DisqualificationResponseDto })
  @ApiBadRequestResponse({ description: "Corps invalide." })
  @ApiNotFoundResponse({ description: "Tournoi, équipe ou phase introuvable." })
  @ApiConflictResponse({
    type: InvalidationConflictDto,
    description: `${IMPORTED} Aussi : équipe non disqualifiée pour cette portée, ou invalidation_required.`,
  })
  reinstate(
    @Param("tournamentId") tournamentId: string,
    @Param("teamId") teamId: string,
    @Body(new ZodValidationPipe(reinstateSchema)) body: ReinstateInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DisqualificationView> {
    return this.forfeits.reinstate(tournamentId, teamId, body, user);
  }
}
