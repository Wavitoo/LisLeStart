import { Body, Controller, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
import { ApiBody, ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type {
  AuthUser,
  QualificationPreview,
  StageGenerationView,
  StageQualificationView,
  StageSeedingView,
} from "@lislestart/shared";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  GenerateInputDto,
  QualificationErrorDto,
  QualificationInputDto,
  QualificationPreviewDto,
  SeedingInputDto,
  StageGenerationDto,
  StageQualificationDto,
  StageSeedingDto,
} from "./dto/qualification.dto";
import {
  generateInputSchema,
  qualificationInputSchema,
  seedingInputSchema,
  type GenerateInputBody,
  type QualificationInputBody,
  type SeedingInputBody,
} from "./qualification.schemas";
import { QualificationService } from "./qualification.service";

const error = (status: number, description: string, example: object) => ({
  status,
  type: QualificationErrorDto,
  description,
  example: { statusCode: status, ...example },
});

const unauthorized = error(401, "Pas de session valide.", {
  message: "Connecte-toi pour continuer.",
});
const forbidden = error(403, "Réservé aux administrateurs.", {
  message: "Tu n'as pas les droits pour cette action.",
});
const notFound = error(404, "Phase introuvable.", { message: "Phase introuvable." });

const started = {
  summary: "Phase commencée",
  value: {
    statusCode: 409,
    code: "PHASE_COMMENCEE",
    message: "La phase a commencé : qualifiés, seeding et matchs sont figés.",
    lockAt: "2026-12-20T14:00:00.000Z",
  },
};
const imported = {
  summary: "Tournoi importé",
  value: {
    statusCode: 409,
    code: "TOURNOI_IMPORTE",
    message: "Ce tournoi est importé, en lecture seule : ses phases viennent de la source.",
  },
};
const tie = {
  summary: "Égalité à trancher",
  value: {
    statusCode: 409,
    code: "EGALITE_A_TRANCHER",
    message: "Égalité à la limite de qualification : un administrateur doit la trancher.",
    ties: [
      {
        teams: ["clxequipe3", "clxequipe7"],
        places: 1,
        group: "A",
        message: "2 équipes sont à égalité dans la poule A pour 1 place qualificative(s)…",
      },
    ],
  },
};
const invalidation = {
  summary: "Pronostics invalidés",
  value: {
    statusCode: 409,
    code: "invalidation_required",
    message:
      "Cette génération invalide 3 pronostic(s) d'arbre et 0 pronostic(s) de match… Renvoie la " +
      "requête avec confirmInvalidation: true.",
    invalidated: { bracketPredictions: 3, matchPredictions: 0 },
  },
};

const generationExample = {
  stageId: "clxetape2",
  regenerated: false,
  matchCount: 3,
  seeds: [
    { teamId: "clxequipeA1", seed: 1 },
    { teamId: "clxequipeB1", seed: 2 },
    { teamId: "clxequipeA2", seed: 3 },
    { teamId: "clxequipeB2", seed: 4 },
  ],
  invalidated: { bracketPredictions: 0, matchPredictions: 0 },
  warnings: [],
};

/** Qualifications entre étapes, seeding et génération d'une phase (administrateur). */
@ApiTags("qualifications")
@ApiCookieAuth(SESSION_COOKIE)
@Roles("admin")
@Controller("stages")
export class QualificationController {
  constructor(private readonly qualification: QualificationService) {}

  @Put(":stageId/qualification")
  @HttpCode(200)
  @ApiOperation({
    summary: "Règles de qualification et de placement d'une phase",
    description:
      "Sur la phase CIBLE (élimination simple ou double) : phase source, qui se qualifie " +
      "(K premiers par poule, N premiers au total, liste de places, plus les meilleurs d'un " +
      "rang) et comment les qualifiés sont placés (seeding standard, croisement automatique ou " +
      "explicite). `tiebreaks` : décision de l'administrateur sur une égalité à la limite. Le " +
      "nombre de qualifiés doit égaler le réglage « qualifiers » de la phase source. Refusé " +
      "(409) une fois la phase commencée, sur un tournoi importé ou un format incompatible. " +
      "Journal d'audit : stage.qualification.changed.",
  })
  @ApiBody({
    type: QualificationInputDto,
    examples: {
      deuxPoules: {
        summary: "2 premiers de chaque poule, croisement automatique",
        value: {
          sourceStageId: "clxetape1",
          rule: { kind: "top_per_group", perGroup: 2 },
          placement: { kind: "cross_groups" },
        },
      },
      meilleurs3es: {
        summary: "3 poules : 2 premiers + 2 meilleurs 3es",
        value: {
          sourceStageId: "clxetape1",
          rule: { kind: "top_per_group", perGroup: 2, bestOfRank: { rank: 3, count: 2 } },
        },
      },
      suisse: {
        summary: "Top 8 d'une ronde suisse, seeding standard",
        value: {
          sourceStageId: "clxetape1",
          rule: { kind: "top_overall", count: 8 },
          placement: { kind: "seeded" },
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    type: StageQualificationDto,
    example: {
      stageId: "clxetape2",
      qualification: {
        sourceStageId: "clxetape1",
        rule: { kind: "top_per_group", perGroup: 2 },
        placement: { kind: "cross_groups" },
        tiebreaks: [],
      },
      seedingMode: "AUTO",
    },
  })
  @ApiResponse(
    error(400, "Corps invalide, phase source inconnue ou postérieure, règle inapplicable.", {
      message: "Règle de qualification refusée.",
      errors: [
        {
          field: "rule.perGroup",
          message: "La poule B n'a que 3 équipe(s) : impossible d'en qualifier 4.",
        },
      ],
    }),
  )
  @ApiResponse(unauthorized)
  @ApiResponse(forbidden)
  @ApiResponse(notFound)
  @ApiResponse({
    status: 409,
    type: QualificationErrorDto,
    description:
      "PHASE_COMMENCEE, TOURNOI_IMPORTE ou FORMAT_INCOMPATIBLE (phase cible sans arbre).",
    examples: { started, imported },
  })
  setQualification(
    @Param("stageId") stageId: string,
    @Body(new ZodValidationPipe(qualificationInputSchema)) body: QualificationInputBody,
    @CurrentUser() user: AuthUser,
  ): Promise<StageQualificationView> {
    return this.qualification.setQualification(stageId, body, user);
  }

  @Get(":stageId/qualification-preview")
  @ApiOperation({
    summary: "Prévisualisation des qualifiés et du placement (aucune écriture)",
    description:
      "Qualifiés et leur origine (« 1er du groupe A »), arbre proposé, avertissements, égalités " +
      "à trancher, phase source terminée ou non, et indicateur « périmé » si la phase a été " +
      "générée et que les résultats de la source ont changé depuis (correction, #49).",
  })
  @ApiResponse({
    status: 200,
    type: QualificationPreviewDto,
    example: {
      stageId: "clxetape2",
      sourceStageId: "clxetape1",
      status: "ready",
      sourceComplete: true,
      seedingMode: "AUTO",
      qualifiers: [
        {
          teamId: "clxequipeA1",
          origin: { group: "A", rank: 1, bestOfRankIndex: null, label: "1er du groupe A" },
          seed: 1,
        },
      ],
      placement: [{ position: 1, teamId: "clxequipeA1", seed: 1, label: "1er du groupe A" }],
      ties: [],
      warnings: [],
      seedingErrors: [],
      generated: false,
      generatedAt: null,
      stale: false,
      staleReasons: [],
      startedMatches: 0,
    },
  })
  @ApiResponse(unauthorized)
  @ApiResponse(forbidden)
  @ApiResponse(notFound)
  @ApiResponse({
    status: 409,
    type: QualificationErrorDto,
    description:
      "QUALIFICATION_ABSENTE, TOURNOI_IMPORTE, REGLE_INAPPLICABLE ou CLASSEMENT_SOURCE_IMPOSSIBLE.",
    examples: {
      absente: {
        summary: "Aucune règle",
        value: {
          statusCode: 409,
          code: "QUALIFICATION_ABSENTE",
          message: "Aucune règle de qualification sur cette phase.",
        },
      },
      imported,
    },
  })
  preview(@Param("stageId") stageId: string): Promise<QualificationPreview> {
    return this.qualification.preview(stageId);
  }

  @Put(":stageId/seeding")
  @HttpCode(200)
  @ApiOperation({
    summary: "Mode de seeding d'une phase (automatique ou manuel)",
    description:
      "AUTO : têtes de série déduites des règles (ou, pour la première phase, de Team.seed puis " +
      "de l'identifiant). MANUAL : `order` = exactement les équipes qualifiées, sans doublon, " +
      "sans inconnu ni absent. Si la phase est déjà générée, elle est regénérée dans la même " +
      "transaction (mêmes règles que POST /generate). Refusé (409) dès qu'un match a commencé. " +
      "Journal d'audit : stage.seeding.changed.",
  })
  @ApiBody({
    type: SeedingInputDto,
    examples: {
      auto: { summary: "Automatique", value: { mode: "AUTO" } },
      manuel: {
        summary: "Manuel",
        value: {
          mode: "MANUAL",
          order: ["clxequipeB1", "clxequipeA1", "clxequipeA2", "clxequipeB2"],
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    type: StageSeedingDto,
    example: { stageId: "clxetape2", mode: "AUTO", order: null, generation: null },
  })
  @ApiResponse(
    error(400, "Mode inconnu, ordre manquant ou ordre invalide (une erreur par équipe).", {
      message: "Seeding manuel refusé.",
      errors: [
        { field: "order.1", message: "L'équipe « clxequipeA1 » figure deux fois (position 2)." },
        {
          field: "order",
          message: "L'équipe qualifiée « clxequipeB2 » manque dans l'ordre : ajoute-la.",
        },
      ],
    }),
  )
  @ApiResponse(unauthorized)
  @ApiResponse(forbidden)
  @ApiResponse(notFound)
  @ApiResponse({
    status: 409,
    type: QualificationErrorDto,
    description:
      "PHASE_COMMENCEE, TOURNOI_IMPORTE, FORMAT_INCOMPATIBLE, QUALIFICATION_ABSENTE, qualifiés " +
      "pas encore connus (PHASE_SOURCE_NON_TERMINEE, EGALITE_A_TRANCHER) ou invalidation_required.",
    examples: { started, imported, tie, invalidation },
  })
  setSeeding(
    @Param("stageId") stageId: string,
    @Body(new ZodValidationPipe(seedingInputSchema)) body: SeedingInputBody,
    @CurrentUser() user: AuthUser,
  ): Promise<StageSeedingView> {
    return this.qualification.setSeeding(stageId, body, user);
  }

  @Post(":stageId/generate")
  @ApiOperation({
    summary: "Génère les matchs d'une phase depuis les qualifiés et le seeding",
    description:
      "En une transaction, par le générateur existant (#35) : qualifiés de la phase source (ou " +
      "inscrits pour la première phase), têtes de série, arbre complet. Regénérer avant le début " +
      "remplace les matchs non commencés en gardant leurs identifiants. Pronostics devenus " +
      "invalides : 409 tant que confirmInvalidation n'est pas fourni ; avec, ils sont signalés, " +
      "jamais supprimés. Journal d'audit : stage.generated.",
  })
  @ApiBody({ type: GenerateInputDto, required: false })
  @ApiResponse({ status: 201, type: StageGenerationDto, example: generationExample })
  @ApiResponse(
    error(400, "Champ inconnu.", { message: "Certains champs sont invalides.", errors: [] }),
  )
  @ApiResponse(unauthorized)
  @ApiResponse(forbidden)
  @ApiResponse(notFound)
  @ApiResponse({
    status: 409,
    type: QualificationErrorDto,
    description:
      "PHASE_SOURCE_NON_TERMINEE, EGALITE_A_TRANCHER, PHASE_COMMENCEE, TOURNOI_IMPORTE, " +
      "FORMAT_INCOMPATIBLE, QUALIFICATION_ABSENTE, SEEDING_INVALIDE, " +
      "PRONOSTICS_SUR_MATCHS_SUPPRIMES ou invalidation_required. Première phase : " +
      "incomplete_teams (#31) si une équipe acceptée n'a pas assez de titulaires (liste dans " +
      "teams) ; check_in_pending (#32) si une inscription acceptée sans check-in a une échéance " +
      "à venir (liste dans pending ; relancer avec confirmExcludeUnchecked: true pour l'exclure).",
    examples: {
      source: {
        summary: "Phase source non terminée",
        value: {
          statusCode: 409,
          code: "PHASE_SOURCE_NON_TERMINEE",
          message: "La phase source n'est pas terminée : les qualifiés ne sont pas encore connus.",
        },
      },
      tie,
      started,
      imported,
      invalidation,
    },
  })
  generate(
    @Param("stageId") stageId: string,
    @Body(new ZodValidationPipe(generateInputSchema)) body: GenerateInputBody,
    @CurrentUser() user: AuthUser,
  ): Promise<StageGenerationView> {
    return this.qualification.generate(
      stageId,
      body.confirmInvalidation,
      user,
      body.confirmExcludeUnchecked,
    );
  }
}
