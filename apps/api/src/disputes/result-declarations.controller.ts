import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, Public, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  ConfirmDeclarationDto,
  ContestDeclarationDto,
  DeclarationStateDto,
  DeclareResultDto,
  PublicDeclarationStatusDto,
} from "./dto/disputes.dto";
import {
  confirmSchema,
  contestSchema,
  declareSchema,
  type ConfirmInput,
  type ContestInput,
  type DeclareInput,
} from "./disputes.schemas";
import { ApiErrors } from "./openapi";
import {
  ResultDeclarationsService,
  type DeclarationStateView,
  type PublicDeclarationStatus,
} from "./result-declarations.service";

/** Limites de débit des routes d'écriture (par IP). */
const WRITE_THROTTLE = { default: { limit: 20, ttl: 60_000 } };
const CONTEST_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

const STATE_EXAMPLE = {
  matchId: "clxmatch1",
  state: "awaiting_confirmation",
  myTeamId: "clxteam1",
  declarations: [
    {
      id: "clxdecl1",
      teamId: "clxteam1",
      status: "active",
      games: [{ scores: [13, 9], stats: { carte: "Mirage" } }],
      winnerId: "clxteam1",
      gamesWon: [1, 0],
      createdAt: "2026-12-17T18:42:00.000Z",
      closedAt: null,
      mine: true,
    },
  ],
  dispute: null,
  resultEventId: null,
  alreadyApplied: false,
};

/** Déclaration du résultat par les camps et double confirmation (#44). */
@ApiTags("déclarations de résultat")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("matches")
export class ResultDeclarationsController {
  constructor(private readonly declarations: ResultDeclarationsService) {}

  @Put(":id/result-declaration")
  @HttpCode(200)
  @Throttle(WRITE_THROTTLE)
  @ApiOperation({
    summary: "Déclare (ou remplace) le résultat de mon camp",
    description:
      "Capitaine d'une équipe du match (le joueur en solo). Match lancé (POST /matches/{id}/start), " +
      "deux équipes connues, sans résultat ni litige, tournoi interne. Mêmes règles que la saisie " +
      "de l'administrateur. Si l'autre camp a déjà déclaré : résultats identiques → enregistrés " +
      "aussitôt (ResultEvent CONFIRMED, arbre et pronostics recalculés) ; différents → un litige " +
      "s'ouvre avec le détail des différences. Aucune confirmation tacite.",
  })
  @ApiBody({ type: DeclareResultDto })
  @ApiResponse({ status: 200, type: DeclarationStateDto, example: STATE_EXAMPLE })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  declare(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(declareSchema)) body: DeclareInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DeclarationStateView> {
    return this.declarations.declare(id, body, user);
  }

  @Post(":id/result-declaration/confirm")
  @HttpCode(200)
  @Throttle(WRITE_THROTTLE)
  @ApiOperation({
    summary: "Confirme exactement la déclaration de l'autre camp",
    description:
      "Le résultat est enregistré dans la même transaction (ResultEvent CONFIRMED avec la " +
      "référence des deux déclarations), par le même chemin que la saisie de l'administrateur. " +
      "Confirmer deux fois n'enregistre qu'un résultat (alreadyApplied).",
  })
  @ApiBody({ type: ConfirmDeclarationDto })
  @ApiResponse({
    status: 200,
    type: DeclarationStateDto,
    example: { ...STATE_EXAMPLE, state: "confirmed", resultEventId: "clxevent9" },
  })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  confirm(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(confirmSchema)) body: ConfirmInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DeclarationStateView> {
    return this.declarations.confirm(id, body, user);
  }

  @Post(":id/result-declaration/contest")
  @HttpCode(200)
  @Throttle(CONTEST_THROTTLE)
  @ApiOperation({
    summary: "Conteste la déclaration de l'autre camp (ouvre un litige)",
    description:
      "Un seul litige ouvert par match. Déclaration écrite facultative (texte brut). Les preuves " +
      "s'ajoutent ensuite sur POST /disputes/{id}/evidence et /evidence-links.",
  })
  @ApiBody({ type: ContestDeclarationDto, required: false })
  @ApiResponse({
    status: 200,
    type: DeclarationStateDto,
    example: {
      ...STATE_EXAMPLE,
      state: "disputed",
      dispute: {
        id: "clxdispute1",
        status: "open",
        trigger: "contest",
        openedAt: "2026-12-17T18:45:00.000Z",
        differences: [],
      },
    },
  })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  contest(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(contestSchema)) body: ContestInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DeclarationStateView> {
    return this.declarations.contest(id, body, user);
  }

  @Delete(":id/result-declaration")
  @HttpCode(200)
  @Throttle(WRITE_THROTTLE)
  @ApiOperation({
    summary: "Retire la déclaration de mon camp",
    description: "Tant qu'elle n'est pas confirmée et qu'aucun litige n'est ouvert.",
  })
  @ApiResponse({
    status: 200,
    type: DeclarationStateDto,
    example: { ...STATE_EXAMPLE, state: "none" },
  })
  @ApiErrors(401, 403, 404, 409, 429)
  withdraw(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<DeclarationStateView> {
    return this.declarations.withdraw(id, user);
  }

  @Get(":id/result-declaration")
  @ApiOperation({
    summary: "Déclarations du match (camps du match et administrateurs)",
    description:
      "Mes déclarations et celles de l'autre camp, avec leur historique. Jamais publiques : un " +
      "utilisateur étranger au match reçoit 404.",
  })
  @ApiResponse({ status: 200, type: DeclarationStateDto, example: STATE_EXAMPLE })
  @ApiErrors(401, 404, 409)
  read(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<DeclarationStateView> {
    return this.declarations.read(id, user);
  }

  @Get(":id/result-declaration/status")
  @Public()
  @ApiOperation({
    summary: "État public des déclarations d'un match, sans aucun détail",
    description: "none, awaiting_confirmation ou disputed : ni score, ni camp, ni texte.",
  })
  @ApiResponse({
    status: 200,
    type: PublicDeclarationStatusDto,
    example: { matchId: "clxmatch1", state: "awaiting_confirmation" },
  })
  @ApiErrors(404)
  status(@Param("id") id: string): Promise<PublicDeclarationStatus> {
    return this.declarations.publicStatus(id);
  }
}
