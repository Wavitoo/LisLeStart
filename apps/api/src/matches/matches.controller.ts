import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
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
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import {
  generateMatchesInputSchema,
  type GenerateMatchesInput,
} from "../check-in/check-in.schemas";
import { GenerateMatchesDto } from "../check-in/dto/check-in.dto";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  CorrectResultDto,
  CorrectResultResponseDto,
  InvalidationConflictDto,
  RecomputeResponseDto,
  ResultEventDto,
} from "./dto/correct-result.dto";
import { EnterResultDto } from "./dto/enter-result.dto";
import { EnterResultResponseDto, MatchDto, StageMatchesDto } from "./dto/match.dto";
import {
  correctResultSchema,
  enterResultSchema,
  type CorrectResultInput,
  type EnterResultInput,
} from "./matches.schemas";
import {
  MatchesService,
  type CorrectResultView,
  type EnterResultView,
  type MatchView,
  type RecomputeView,
  type ResultEventView,
  type StageMatchesView,
} from "./matches.service";

const unsupported = "Format d'étape pas encore pris en charge (poules, suisse, FFA).";

/** Matchs d'une étape : génération depuis le moteur et lecture de l'arbre. */
@ApiTags("matchs")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("stages")
export class StageMatchesController {
  constructor(private readonly matches: MatchesService) {}

  @Post(":stageId/matches/generate")
  @ApiOperation({
    summary: "Génère les matchs d'une étape à élimination",
    description:
      "Crée tout l'arbre (élimination simple ou double) à partir des équipes acceptées (et, avec " +
      "un check-in, confirmées), triées " +
      "par tête de série. Les exempts sont résolus : statut done, sans manche, le participant " +
      "présent est déjà placé au tour suivant. Première étape du tournoi seulement.",
  })
  @ApiCreatedResponse({ type: StageMatchesDto, description: "Matchs créés, avec leur état." })
  @ApiNotFoundResponse({ description: "Étape introuvable." })
  @ApiConflictResponse({
    description:
      `Matchs déjà générés, tournoi importé ou en lecture seule, étape autre que la première, ` +
      `moins de 2 équipes ou têtes de série en double. Équipe acceptée sans assez de ` +
      `titulaires (#31) : code incomplete_teams, avec la liste des équipes (teams). Tournoi avec ` +
      `check-in (#32) : code check_in_pending tant qu'une inscription acceptée sans check-in a une ` +
      `échéance à venir (liste dans pending). ${unsupported}`,
  })
  // Codes documentés figés par le test OpenAPI de #35 : le 400 (corps invalide) est décrit ici
  @ApiBody({
    type: GenerateMatchesDto,
    required: false,
    description: "Facultatif. Un champ inconnu ou non booléen est refusé (400).",
  })
  generate(
    @Param("stageId") stageId: string,
    @Body(new ZodValidationPipe(generateMatchesInputSchema)) body: GenerateMatchesInput,
    @CurrentUser() user: AuthUser,
  ): Promise<StageMatchesView> {
    return this.matches.generate(stageId, {
      confirmExcludeUnchecked: body.confirmExcludeUnchecked,
      actorId: user.id,
    });
  }

  @Get(":stageId/matches")
  @ApiOperation({
    summary: "Matchs d'une étape (état de l'arbre)",
    description:
      "Matchs, manches et statistiques, avec l'état calculé par le moteur et le champion.",
  })
  @ApiOkResponse({ type: StageMatchesDto })
  @ApiNotFoundResponse({ description: "Étape introuvable." })
  @ApiConflictResponse({ description: unsupported })
  list(@Param("stageId") stageId: string): Promise<StageMatchesView> {
    return this.matches.listStage(stageId);
  }

  @Get(":stageId/events")
  @ApiOperation({
    summary: "Historique des résultats d'une étape",
    description:
      "Tous les ResultEvent des matchs de l'étape, dans l'ordre chronologique (date puis " +
      "identifiant) : saisies, corrections, et plus tard déclarations et synchronisations. " +
      "Rien n'en est jamais supprimé : un résultat invalidé ou remplacé y reste.",
  })
  @ApiOkResponse({ type: [ResultEventDto] })
  @ApiNotFoundResponse({ description: "Étape introuvable." })
  stageEvents(@Param("stageId") stageId: string): Promise<ResultEventView[]> {
    return this.matches.stageEvents(stageId);
  }

  @Post(":stageId/recompute")
  @HttpCode(200)
  @ApiOperation({
    summary: "Recalcule l'étape depuis l'historique des résultats",
    description:
      "Rejoue tous les ResultEvent de l'étape (le plus récent effectif gagne par match) et " +
      "réécrit l'état dérivé : statuts, emplacements, scores et manches. Idempotent : relancé " +
      "sur un état à jour, il ne change rien. N'ajoute aucun événement. Point d'appel des " +
      "futures synchronisations start.gg et imports de fichier.",
  })
  @ApiOkResponse({ type: RecomputeResponseDto, description: "Matchs réécrits et invalidés." })
  @ApiNotFoundResponse({ description: "Étape introuvable." })
  @ApiConflictResponse({
    description: `Historique incohérent avec l'arbre (événement invalide). ${unsupported}`,
  })
  recompute(
    @Param("stageId") stageId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<RecomputeView> {
    return this.matches.recompute(stageId, user);
  }
}

/** Un match : lecture et saisie du résultat par l'administrateur. */
@ApiTags("matchs")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("matches")
export class MatchesController {
  constructor(private readonly matches: MatchesService) {}

  @Get(":id")
  @ApiOperation({ summary: "Un match, avec ses manches et statistiques" })
  @ApiOkResponse({ type: MatchDto })
  @ApiNotFoundResponse({ description: "Match introuvable." })
  get(@Param("id") id: string): Promise<MatchView> {
    return this.matches.get(id);
  }

  @Post(":id/result")
  @ApiOperation({
    summary: "Saisit le résultat d'un match",
    description:
      "Manches (scores et statistiques), puis, dans une seule transaction : manches enregistrées, " +
      "arbre avancé (vainqueur au match suivant, perdant au bracket des perdants en élimination " +
      "double), ResultEvent ENTERED et entrée « score.entered » au journal d'audit.",
  })
  @ApiBody({ type: EnterResultDto })
  @ApiCreatedResponse({
    type: EnterResultResponseDto,
    description: "Match terminé et matchs où un participant a avancé.",
  })
  @ApiBadRequestResponse({
    description:
      "Corps invalide, match incomplet, manche en trop ou après la victoire, manche à égalité, " +
      "score négatif ou non entier, statistique inconnue ou valeur invalide. Une erreur par champ " +
      "(ex. « games.1.stats »).",
  })
  @ApiNotFoundResponse({ description: "Match introuvable." })
  @ApiConflictResponse({
    description:
      "Match déjà terminé (correction : POST /matches/{id}/result/correct), exempt, emplacement encore vide, en litige, " +
      `tournoi importé ou en lecture seule, ou modifié en même temps par ailleurs. ${unsupported}`,
  })
  enterResult(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(enterResultSchema)) body: EnterResultInput,
    @CurrentUser() user: AuthUser,
  ): Promise<EnterResultView> {
    return this.matches.enterResult(id, body, user);
  }

  @Post(":id/result/correct")
  @ApiOperation({
    summary: "Corrige le résultat d'un match terminé",
    description:
      "Ajoute un ResultEvent CORRECTED (l'ancien résultat reste dans l'historique), puis " +
      "recalcule toute l'étape depuis l'historique, dans une seule transaction qui verrouille " +
      "l'étape. Si le vainqueur change et que des résultats en aval ne tiennent plus, la " +
      "première requête est refusée (409 invalidation_required, avec la liste des impacts) " +
      "sans rien écrire ; avec confirmInvalidation: true, ces matchs sont remis à zéro (leurs " +
      "événements restent dans l'historique). Journal d'audit : « score.corrected » et une " +
      "entrée « result.invalidated » par match remis à zéro.",
  })
  @ApiBody({ type: CorrectResultDto })
  @ApiCreatedResponse({
    type: CorrectResultResponseDto,
    description: "Correction enregistrée : matchs réécrits et résultats invalidés.",
  })
  @ApiBadRequestResponse({
    description:
      "Corps invalide, motif manquant ou trop long, manches invalides (mêmes règles que la " +
      "saisie). Une erreur par champ.",
  })
  @ApiNotFoundResponse({ description: "Match introuvable." })
  @ApiConflictResponse({
    type: InvalidationConflictDto,
    description:
      "Correction qui invalide des résultats en aval sans confirmInvalidation (code " +
      "invalidation_required, liste des impacts) ; match non terminé, exempt ou en litige ; " +
      `tournoi importé ou en lecture seule. ${unsupported}`,
  })
  correctResult(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(correctResultSchema)) body: CorrectResultInput,
    @CurrentUser() user: AuthUser,
  ): Promise<CorrectResultView> {
    return this.matches.correctResult(id, body, user);
  }

  @Get(":id/events")
  @ApiOperation({
    summary: "Historique des résultats d'un match",
    description: "ResultEvent du match dans l'ordre chronologique, avec auteur et payload.",
  })
  @ApiOkResponse({ type: [ResultEventDto] })
  @ApiNotFoundResponse({ description: "Match introuvable." })
  matchEvents(@Param("id") id: string): Promise<ResultEventView[]> {
    return this.matches.matchEvents(id);
  }
}
