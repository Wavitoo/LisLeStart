import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuthUser, MatchStartedResponse } from "@lislestart/shared";
import { z } from "zod";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { MatchStartedDto, MatchStartErrorDto } from "./dto/match-start.dto";
import { MatchStartService } from "./match-start.service";

/** Corps vide : un champ comme `startedAt` ou `now` est refusé, l'heure vient du serveur. */
const startBodySchema = z.strictObject({}, { error: "Champ inconnu." }).optional();

/** Lancement d'un match par l'administrateur (fermeture des pronostics). */
@ApiTags("matchs")
@ApiCookieAuth(SESSION_COOKIE)
@Roles("admin")
@Controller("matches")
export class MatchStartController {
  constructor(private readonly matches: MatchStartService) {}

  @Post(":id/start")
  @HttpCode(200)
  @ApiOperation({
    summary: "Lance un match (statut en direct, début sur l'horloge du serveur)",
    description:
      "Passe le match en direct et renseigne Match.startedAt avec l'heure du serveur, dans une " +
      "transaction qui verrouille l'étape puis le match (SELECT … FOR UPDATE) : un pronostic en " +
      "cours d'écriture passe avant, les suivants sont refusés. Entrée « match.started » au " +
      "journal d'audit (avant, après, auteur). Aucune heure du client n'est lue : le corps doit " +
      "être vide, les en-têtes et paramètres de requête sont ignorés. Un second appel renvoie " +
      "409 sans modifier startedAt.",
  })
  @ApiBody({ required: false, schema: { type: "object", additionalProperties: false } })
  @ApiResponse({
    status: 200,
    type: MatchStartedDto,
    description: "Match lancé.",
    example: { matchId: "clxmatch1", status: "live", startedAt: "2026-12-14T18:30:00.000Z" },
  })
  @ApiResponse({
    status: 400,
    type: MatchStartErrorDto,
    description: "Corps non vide (par exemple une heure envoyée par le client).",
    example: {
      statusCode: 400,
      message: "Certains champs sont invalides.",
      errors: [{ field: "startedAt", message: "Champ inconnu." }],
    },
  })
  @ApiResponse({
    status: 401,
    type: MatchStartErrorDto,
    description: "Pas de session valide.",
    example: { statusCode: 401, message: "Connecte-toi pour continuer." },
  })
  @ApiResponse({
    status: 403,
    type: MatchStartErrorDto,
    description: "Réservé aux administrateurs.",
  })
  @ApiResponse({
    status: 404,
    type: MatchStartErrorDto,
    description: "Match introuvable.",
    example: { statusCode: 404, message: "Match introuvable." },
  })
  @ApiResponse({
    status: 409,
    type: MatchStartErrorDto,
    description:
      "Match déjà commencé, en litige ou terminé ; participant encore inconnu ; exempt ; " +
      "tournoi importé en lecture seule. startedAt n'est pas modifié.",
    example: { statusCode: 409, message: "Ce match a déjà commencé." },
  })
  start(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(startBodySchema)) _body: unknown,
    @CurrentUser() user: AuthUser,
  ): Promise<MatchStartedResponse> {
    return this.matches.start(id, user);
  }
}
