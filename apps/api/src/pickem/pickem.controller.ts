import { Body, Controller, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type {
  AdminPickemResponse,
  AdminWriteResponse,
  AuthUser,
  PickemFeedResponse,
} from "@lislestart/shared";
import {
  CurrentUser,
  OptionalUser,
  PublicWithOptionalUser,
  Roles,
  SESSION_COOKIE,
} from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  answerPickemSchema,
  cancelPickemSchema,
  createPickemSchema,
  type AnswerPickemInput,
  type CancelPickemInput,
  type CreatePickemInput,
} from "./pickem.schemas";
import { PickemService } from "./pickem.service";

/** Pick'em côté participant : le flux des questions et la réponse à une question. */
@ApiTags("pick'em")
@Controller("pickem")
export class PickemController {
  constructor(private readonly pickem: PickemService) {}

  @Get("feed")
  @PublicWithOptionalUser()
  @ApiOkResponse({
    description:
      "Questions publiées des tournois publics. `myAnswer` n'est rempli qu'avec une session ; la " +
      "répartition n'apparaît qu'après la clôture.",
  })
  feed(@OptionalUser() user: AuthUser | undefined): Promise<PickemFeedResponse> {
    return this.pickem.feed(user);
  }

  @Put("questions/:id/answer")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiUnauthorizedResponse({ description: "Pas de session valide." })
  @ApiBadRequestResponse({ description: "Réponse hors des choix de la question." })
  @ApiNotFoundResponse({ description: "Question introuvable ou non publiée." })
  @ApiConflictResponse({ description: "Pick'em fermé : les réponses sont closes." })
  answer(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(answerPickemSchema)) body: AnswerPickemInput,
    @CurrentUser() user: AuthUser,
  ): Promise<{ optionId: string }> {
    return this.pickem.answer(user, id, body.optionId);
  }
}

/** Constructeur et annulation des questions : réservé aux administrateurs, journalisé. */
@ApiTags("pick'em")
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: "Pas de session valide." })
@ApiForbiddenResponse({ description: "Réservé aux administrateurs." })
@Roles("admin")
@Controller("admin")
export class AdminPickemController {
  constructor(private readonly pickem: PickemService) {}

  @Get("tournaments/:id/pickem")
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  overview(@Param("id") id: string): Promise<AdminPickemResponse> {
    return this.pickem.overview(id);
  }

  @Post("tournaments/:id/pickem")
  @ApiBadRequestResponse({
    description: "Champs invalides, ou sujet qui ne pourrait pas être résolu avec les données.",
  })
  @ApiNotFoundResponse({ description: "Tournoi introuvable." })
  create(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(createPickemSchema)) body: CreatePickemInput,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminWriteResponse> {
    return this.pickem.create(id, body, user);
  }

  @Post("pickem/:id/publish")
  @HttpCode(200)
  @ApiConflictResponse({ description: "Question déjà publiée." })
  publish(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<AdminWriteResponse> {
    return this.pickem.publish(id, user);
  }

  @Post("pickem/:id/cancel")
  @HttpCode(200)
  @ApiConflictResponse({ description: "Question déjà annulée." })
  cancel(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(cancelPickemSchema)) body: CancelPickemInput,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminWriteResponse> {
    return this.pickem.cancel(id, body, user);
  }
}
