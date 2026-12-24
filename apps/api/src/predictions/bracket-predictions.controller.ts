import { Body, Controller, Delete, Get, HttpCode, Param, Put } from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import type { PredictionScoringSettings } from "@lislestart/engine";
import type { AuthUser, MyBracketPrediction, StagePredictionModeView } from "@lislestart/shared";
import { CurrentUser, Public, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { BracketPredictionsService } from "./bracket-predictions.service";
import {
  BracketPredictionErrorDto,
  BracketPredictionInputDto,
  MyBracketPredictionDto,
  PredictionModeInputDto,
  StagePredictionModeDto,
} from "./dto/bracket-prediction.dto";
import {
  bracketPredictionInputSchema,
  predictionModeInputSchema,
  type BracketPredictionInputBody,
  type PredictionModeInputBody,
} from "./predictions.schemas";

const unauthorized = {
  status: 401,
  type: BracketPredictionErrorDto,
  description: "Pas de session valide.",
  example: { statusCode: 401, message: "Connecte-toi pour continuer." },
};

const notFound = {
  status: 404,
  type: BracketPredictionErrorDto,
  description: "Phase introuvable, ou tournoi sur invitation.",
  example: { statusCode: 404, message: "Phase introuvable." },
};

const openLock = { open: true, reason: "OUVERT", lockAt: "2026-12-20T14:00:00.000Z" };

const modeExample = {
  stageId: "clxetape1",
  mode: "BOTH",
  format: "single_elimination",
  bracketAvailable: true,
  lock: openLock,
  serverTime: "2026-12-14T18:00:00.000Z",
};

/** Arbre de 4 équipes : demi-finales choisies, finale choisie. */
const predictionExample = {
  stageId: "clxetape1",
  mode: "BRACKET",
  lock: openLock,
  serverTime: "2026-12-14T18:00:00.000Z",
  picks: [
    { matchId: "clxdemi1", winnerTeamId: "clxequipe1" },
    { matchId: "clxdemi2", winnerTeamId: "clxequipe3" },
    { matchId: "clxfinale", winnerTeamId: "clxequipe1" },
  ],
  bracket: [
    {
      matchId: "clxdemi1",
      round: 1,
      number: 1,
      bracket: null,
      participants: ["clxequipe1", "clxequipe4"],
      state: "picked",
      pickedWinnerId: "clxequipe1",
      isBye: false,
      isReset: false,
      roundIndex: 1,
      roundPoints: 10,
    },
    {
      matchId: "clxdemi2",
      round: 1,
      number: 2,
      bracket: null,
      participants: ["clxequipe2", "clxequipe3"],
      state: "picked",
      pickedWinnerId: "clxequipe3",
      isBye: false,
      isReset: false,
      roundIndex: 1,
      roundPoints: 10,
    },
    {
      matchId: "clxfinale",
      round: 2,
      number: 1,
      bracket: null,
      participants: ["clxequipe1", "clxequipe3"],
      state: "picked",
      pickedWinnerId: "clxequipe1",
      isBye: false,
      isReset: false,
      roundIndex: 2,
      roundPoints: 15,
    },
  ],
  championId: "clxequipe1",
  completeness: { picked: 3, expected: 3, complete: true, missingMatchIds: [] },
  points: {
    total: null,
    max: 35,
    breakdown: [],
  },
  summary: { matchPoints: null, bracketPoints: null, total: null },
  warnings: [],
  createdAt: "2026-12-14T17:02:11.000Z",
  updatedAt: "2026-12-14T17:40:05.000Z",
};

const scoredExample = {
  ...predictionExample,
  mode: "BOTH",
  lock: { open: false, reason: "PHASE_COMMENCEE", lockAt: "2026-12-14T14:00:00.000Z" },
  points: {
    total: 10,
    max: 35,
    breakdown: [
      {
        matchId: "clxdemi1",
        winnerTeamId: "clxequipe1",
        status: "correct",
        roundIndex: 1,
        roundPoints: 10,
        points: 10,
      },
      {
        matchId: "clxdemi2",
        winnerTeamId: "clxequipe3",
        status: "wrong",
        roundIndex: 1,
        roundPoints: 10,
        points: 0,
      },
      {
        matchId: "clxfinale",
        winnerTeamId: "clxequipe1",
        status: "pending",
        roundIndex: 2,
        roundPoints: 15,
        points: 0,
      },
    ],
  },
  summary: { matchPoints: 25, bracketPoints: 10, total: 35 },
};

const lockedConflict = {
  statusCode: 409,
  message: "Pronostic fermé : la phase a commencé.",
  code: "PHASE_COMMENCEE",
  lockAt: "2026-12-14T18:00:00.000Z",
};

/**
 * Mode de pronostic d'une phase : match par match, arbre complet ou les deux. Choisi par un
 * administrateur avant le début de la phase, figé ensuite.
 */
@ApiTags("pronostics")
@Controller("stages")
export class StagePredictionModeController {
  constructor(private readonly brackets: BracketPredictionsService) {}

  @Get(":stageId/prediction-mode")
  @Public()
  @ApiOperation({
    summary: "Mode de pronostic d'une phase",
    description:
      "Lecture publique. Mode (MATCH, BRACKET, BOTH), disponibilité de l'arbre et verrou de la " +
      "phase sur l'horloge du serveur.",
  })
  @ApiResponse({ status: 200, type: StagePredictionModeDto, example: modeExample })
  @ApiResponse(notFound)
  getMode(@Param("stageId") stageId: string): Promise<StagePredictionModeView> {
    return this.brackets.getMode(stageId);
  }

  @Put(":stageId/prediction-mode")
  @HttpCode(200)
  @Roles("admin")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({
    summary: "Choisit le mode de pronostic d'une phase (administrateur)",
    description:
      "MATCH : pronostic match par match (#52, défaut). BRACKET : arbre complet saisi avant la " +
      "phase ; le pronostic match par match est alors refusé. BOTH : les deux, points additionnés. " +
      "Permis seulement avant le verrou de la phase (getPredictionLock, portée phase, horloge du " +
      "serveur). Autorisé sur un tournoi importé : c'est un réglage de la plateforme, pas une " +
      "donnée de la source. Le même mode renvoyé ne change rien. Chaque changement est inscrit " +
      "au journal d'audit (stage.predictionMode.changed).",
  })
  @ApiBody({
    type: PredictionModeInputDto,
    examples: {
      arbre: { summary: "Arbre complet seulement", value: { mode: "BRACKET" } },
      lesDeux: { summary: "Match par match et arbre", value: { mode: "BOTH" } },
    },
  })
  @ApiResponse({ status: 200, type: StagePredictionModeDto, example: modeExample })
  @ApiResponse({
    status: 400,
    type: BracketPredictionErrorDto,
    description: "Mode inconnu ou champ inconnu.",
    example: {
      statusCode: 400,
      message: "Certains champs sont invalides.",
      errors: [
        {
          field: "mode",
          message: "mode vaut MATCH (match par match), BRACKET (arbre complet) ou BOTH (les deux).",
        },
      ],
    },
  })
  @ApiResponse(unauthorized)
  @ApiResponse({
    status: 403,
    type: BracketPredictionErrorDto,
    description: "Réservé aux administrateurs.",
    example: { statusCode: 403, message: "Tu n'as pas les droits pour cette action." },
  })
  @ApiResponse(notFound)
  @ApiResponse({
    status: 409,
    type: BracketPredictionErrorDto,
    description:
      "PHASE_COMMENCEE : phase verrouillée, mode figé. FORMAT_SANS_ARBRE : BRACKET ou BOTH sur " +
      "des poules, une ronde suisse ou un FFA. PHASE_NON_GENEREE : BRACKET ou BOTH avant la " +
      "génération des matchs. PRONOSTICS_EXISTANTS : le nouveau mode exclut une source qui a " +
      "déjà des pronostics sur la phase.",
    examples: {
      commencee: { summary: "Phase commencée", value: lockedConflict },
      format: {
        summary: "Format sans arbre",
        value: {
          statusCode: 409,
          code: "FORMAT_SANS_ARBRE",
          message:
            "Mode impossible : une phase en ronde suisse n'a pas d'arbre ; seul le mode MATCH " +
            "est permis.",
        },
      },
      existants: {
        summary: "Pronostics existants",
        value: {
          statusCode: 409,
          code: "PRONOSTICS_EXISTANTS",
          message:
            "Mode impossible : 12 pronostic(s) match par match existent déjà sur cette phase ; " +
            "choisis BOTH pour les garder.",
        },
      },
    },
  })
  setMode(
    @Param("stageId") stageId: string,
    @Body(new ZodValidationPipe(predictionModeInputSchema)) body: PredictionModeInputBody,
    @CurrentUser() user: AuthUser,
  ): Promise<StagePredictionModeView> {
    return this.brackets.setMode(stageId, body.mode, user.id);
  }

  @Put(":stageId/prediction-scoring")
  @HttpCode(200)
  @Roles("admin")
  @ApiOperation({
    summary: "Règle le barème des pronostics d'une phase (administrateur)",
    description:
      "Points d'un bon vainqueur, bonus du score exact (jamais en BO1) et progression par tour " +
      "(`none`, `linear` avec `step`, `multiplier` avec `factor`). Figé, comme le mode, dès que " +
      "la phase est verrouillée. Inscrit au journal d'audit.",
  })
  @ApiBody({
    schema: { type: "object" },
    examples: {
      croissant: {
        summary: "10 points, bonus 5, +5 par tour",
        value: { winnerPoints: 10, exactScoreBonus: 5, progression: { type: "linear", step: 5 } },
      },
      fixe: {
        summary: "Points identiques à chaque tour",
        value: { winnerPoints: 3, exactScoreBonus: 1, progression: { type: "none" } },
      },
    },
  })
  @ApiOkResponse({ description: "Barème enregistré." })
  @ApiResponse({ status: 400, description: "Barème invalide (message en français)." })
  @ApiResponse({ status: 409, description: "Phase verrouillée : barème figé." })
  setScoring(
    @Param("stageId") stageId: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthUser,
  ): Promise<PredictionScoringSettings> {
    return this.brackets.setScoring(stageId, body, user.id);
  }
}

/**
 * Mon pronostic d'arbre complet sur une phase à élimination : saisi d'un coup avant le début
 * de la phase. L'utilisateur vient toujours de la session : aucune route ne lit ni ne modifie le
 * pronostic d'un autre.
 */
@ApiTags("pronostics")
@ApiCookieAuth(SESSION_COOKIE)
@ApiResponse(unauthorized)
@ApiResponse({
  status: 403,
  type: BracketPredictionErrorDto,
  description: "Jamais pour un utilisateur connecté (tout rôle peut pronostiquer).",
})
@Controller("stages")
export class BracketPredictionController {
  constructor(private readonly brackets: BracketPredictionsService) {}

  @Put(":stageId/bracket-prediction")
  @HttpCode(200)
  @ApiOperation({
    summary: "Crée ou remplace mon pronostic d'arbre complet",
    description:
      "Remplace d'un coup tous mes choix de la phase (idempotent). Saisie partielle permise : la " +
      "réponse indique la complétude, une case vide rapporte 0 point. Chaque choix est vérifié " +
      "par le moteur sur l'arbre simulé de mes choix précédents (exempts qui avancent seuls, " +
      "chutes vers l'arbre des perdants, reset seulement si le vainqueur choisi de la grande " +
      "finale vient des perdants). Ouvert seulement en mode BRACKET ou BOTH, et strictement avant " +
      "le verrou de la phase (à l'instant exact : fermé), sur l'horloge du serveur ; aucune heure " +
      "du client n'est lue.",
  })
  @ApiBody({
    type: BracketPredictionInputDto,
    examples: {
      complet: {
        summary: "Arbre de 4 équipes complet",
        value: { picks: predictionExample.picks },
      },
      partiel: {
        summary: "Saisie partielle",
        value: { picks: [{ matchId: "clxdemi1", winnerTeamId: "clxequipe1" }] },
      },
      vide: { summary: "Tout effacer (garde le pronostic, sans choix)", value: { picks: [] } },
    },
  })
  @ApiResponse({ status: 200, type: MyBracketPredictionDto, example: predictionExample })
  @ApiResponse({
    status: 400,
    type: BracketPredictionErrorDto,
    description:
      "Corps mal formé (errors, une erreur par champ) ou choix refusés par le moteur (picks, un " +
      "élément par choix invalide). Rien n'est enregistré.",
    example: {
      statusCode: 400,
      message: "Pronostic d'arbre refusé : 1 choix invalide.",
      picks: [
        {
          index: 2,
          matchId: "clxfinale",
          winnerTeamId: "clxequipe2",
          code: "team_not_in_match",
          message:
            "Choix refusé : « clxequipe2 » ne joue pas le match 1 du tour 2 d'après tes choix " +
            "précédents (clxequipe1 contre clxequipe3).",
        },
      ],
    },
  })
  @ApiResponse(notFound)
  @ApiResponse({
    status: 409,
    type: BracketPredictionErrorDto,
    description:
      "PHASE_COMMENCEE : verrou de la phase atteint (rien n'est modifié). MODE_MATCH : la phase " +
      "n'accepte que le pronostic match par match. FORMAT_SANS_ARBRE, PHASE_NON_GENEREE.",
    examples: {
      commencee: { summary: "Phase commencée", value: lockedConflict },
      mode: {
        summary: "Mode match par match",
        value: {
          statusCode: 409,
          code: "MODE_MATCH",
          message:
            "Pronostic d'arbre impossible : cette phase se pronostique match par match seulement.",
        },
      },
    },
  })
  save(
    @Param("stageId") stageId: string,
    @Body(new ZodValidationPipe(bracketPredictionInputSchema)) body: BracketPredictionInputBody,
    @CurrentUser() user: AuthUser,
  ): Promise<MyBracketPrediction> {
    return this.brackets.save(user.id, stageId, body.picks);
  }

  @Get(":stageId/bracket-prediction")
  @ApiOperation({
    summary: "Mon pronostic d'arbre complet",
    description:
      "Mes choix, l'arbre simulé (participants hypothétiques de chaque match), la complétude, " +
      "les points d'arbre détaillés par match une fois les résultats connus, et le résumé des " +
      "points de la phase par source (match par match, arbre, total). Les choix devenus " +
      "invalides après une synchronisation (match retiré, structure changée) sont signalés dans " +
      "warnings, jamais supprimés.",
  })
  @ApiResponse({
    status: 200,
    type: MyBracketPredictionDto,
    examples: {
      avant: { summary: "Avant la phase", value: predictionExample },
      apres: { summary: "Phase en cours, mode BOTH", value: scoredExample },
    },
  })
  @ApiResponse({
    status: 404,
    type: BracketPredictionErrorDto,
    description:
      "Phase introuvable, tournoi sur invitation, ou aucun pronostic d'arbre de ma part.",
    example: { statusCode: 404, message: "Aucun pronostic d'arbre de ta part sur cette phase." },
  })
  get(
    @Param("stageId") stageId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<MyBracketPrediction> {
    return this.brackets.get(user.id, stageId);
  }

  @Delete(":stageId/bracket-prediction")
  @HttpCode(204)
  @ApiOperation({
    summary: "Supprime mon pronostic d'arbre complet",
    description: "Seulement avant le verrou de la phase (horloge du serveur).",
  })
  @ApiResponse({ status: 204, description: "Pronostic supprimé." })
  @ApiResponse({
    status: 404,
    type: BracketPredictionErrorDto,
    description: "Phase introuvable, tournoi sur invitation, ou aucun pronostic d'arbre.",
    example: { statusCode: 404, message: "Aucun pronostic d'arbre de ta part sur cette phase." },
  })
  @ApiResponse({
    status: 409,
    type: BracketPredictionErrorDto,
    description: "PHASE_COMMENCEE : verrou de la phase atteint, rien n'est supprimé.",
    example: lockedConflict,
  })
  remove(@Param("stageId") stageId: string, @CurrentUser() user: AuthUser): Promise<void> {
    return this.brackets.remove(user.id, stageId);
  }
}
