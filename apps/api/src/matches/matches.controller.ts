import { Body, Controller, Get, Param, Post } from "@nestjs/common";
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
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { EnterResultDto } from "./dto/enter-result.dto";
import { EnterResultResponseDto, MatchDto, StageMatchesDto } from "./dto/match.dto";
import { enterResultSchema, type EnterResultInput } from "./matches.schemas";
import {
  MatchesService,
  type EnterResultView,
  type MatchView,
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
      "Crée tout l'arbre (élimination simple ou double) à partir des équipes inscrites, triées " +
      "par tête de série. Les exempts sont résolus : statut done, sans manche, le participant " +
      "présent est déjà placé au tour suivant. Première étape du tournoi seulement.",
  })
  @ApiCreatedResponse({ type: StageMatchesDto, description: "Matchs créés, avec leur état." })
  @ApiNotFoundResponse({ description: "Étape introuvable." })
  @ApiConflictResponse({
    description:
      `Matchs déjà générés, tournoi importé ou en lecture seule, étape autre que la première, ` +
      `moins de 2 équipes ou têtes de série en double. ${unsupported}`,
  })
  generate(@Param("stageId") stageId: string): Promise<StageMatchesView> {
    return this.matches.generate(stageId);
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
      "Match déjà terminé (correction : issue #49), exempt, emplacement encore vide, en litige, " +
      `tournoi importé ou en lecture seule, ou modifié en même temps par ailleurs. ${unsupported}`,
  })
  enterResult(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(enterResultSchema)) body: EnterResultInput,
    @CurrentUser() user: AuthUser,
  ): Promise<EnterResultView> {
    return this.matches.enterResult(id, body, user);
  }
}
