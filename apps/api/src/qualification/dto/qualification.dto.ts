/**
 * Contrat OpenAPI des qualifications entre étapes et du seeding (#43). Formes :
 * `StageQualificationSettings`, `QualificationPreview`, `StageSeedingView` et
 * `StageGenerationView` de `@lislestart/shared`.
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class GroupRankRefDto {
  @ApiProperty({ example: "A", description: "Poule (lettre) ; « A » pour un classement unique." })
  group!: string;

  @ApiProperty({ example: 1, description: "Place dans la poule, après départage (1 = premier)." })
  rank!: number;
}

export class BestOfRankDto {
  @ApiProperty({ example: 3, description: "Rang comparé entre poules (3 = les 3es)." })
  rank!: number;

  @ApiProperty({ example: 2, description: "Nombre de meilleurs de ce rang qualifiés." })
  count!: number;
}

export class QualificationRuleDto {
  @ApiProperty({
    enum: ["top_per_group", "top_overall", "explicit"],
    description:
      "top_per_group : les `perGroup` premiers de chaque poule ; top_overall : les `count` " +
      "premiers au total ; explicit : la liste `refs` de places (« 1er de A », « 2e de B »). " +
      "`bestOfRank` (top_per_group, explicit) ajoute les meilleurs d'un rang, comparés entre " +
      "poules sur des moyennes par match.",
  })
  kind!: string;

  @ApiPropertyOptional({ example: 2 }) perGroup?: number;
  @ApiPropertyOptional({ example: 8 }) count?: number;
  @ApiPropertyOptional({ type: [GroupRankRefDto] }) refs?: GroupRankRefDto[];
  @ApiPropertyOptional({ type: BestOfRankDto }) bestOfRank?: BestOfRankDto;
}

export class PlacementRuleDto {
  @ApiProperty({
    enum: ["seeded", "cross_groups", "explicit_pairs"],
    description:
      "seeded : qualifiés classés (rang, statistiques, seed, identifiant) puis seeding standard. " +
      "cross_groups (défaut) : deux équipes d'une même poule se croisent le plus tard possible. " +
      "explicit_pairs : matchs du premier tour donnés dans l'ordre de l'arbre.",
  })
  kind!: string;

  @ApiPropertyOptional({
    description:
      "explicit_pairs : une paire par match du premier tour. Une place est « bye », " +
      "{ group, rank } ou { bestOfRank, index } (meilleur 3e n° 1).",
    example: [
      [
        { group: "A", rank: 1 },
        { group: "B", rank: 2 },
      ],
      [
        { group: "B", rank: 1 },
        { group: "A", rank: 2 },
      ],
    ],
    type: "array",
    items: { type: "array", items: { oneOf: [{ type: "string" }, { type: "object" }] } },
  })
  pairs?: unknown[];
}

export class QualificationTiebreakDto {
  @ApiProperty({
    type: [String],
    example: ["clxequipe3", "clxequipe7"],
    description:
      "Décision de l'administrateur : EXACTEMENT les équipes à égalité signalées par la " +
      "prévisualisation, de la mieux à la moins bien classée.",
  })
  teams!: string[];
}

export class QualificationInputDto {
  @ApiProperty({
    example: "clxetape1",
    description: "Phase source : une phase antérieure du tournoi.",
  })
  sourceStageId!: string;

  @ApiProperty({ type: QualificationRuleDto }) rule!: QualificationRuleDto;
  @ApiPropertyOptional({ type: PlacementRuleDto }) placement?: PlacementRuleDto;
  @ApiPropertyOptional({ type: [QualificationTiebreakDto] }) tiebreaks?: QualificationTiebreakDto[];
}

export class StageQualificationDto {
  @ApiProperty({ example: "clxetape2" }) stageId!: string;
  @ApiProperty({ type: QualificationInputDto }) qualification!: QualificationInputDto;
  @ApiProperty({ enum: ["AUTO", "MANUAL"] }) seedingMode!: string;
}

export class QualifierOriginDto {
  @ApiProperty({ example: "A" }) group!: string;
  @ApiProperty({ example: 1 }) rank!: number;
  @ApiProperty({ type: Number, nullable: true, example: null }) bestOfRankIndex!: number | null;
  @ApiProperty({ example: "1er du groupe A" }) label!: string;
}

export class QualifiedTeamDto {
  @ApiProperty({ example: "clxequipe1" }) teamId!: string;
  @ApiProperty({ type: QualifierOriginDto }) origin!: QualifierOriginDto;
  @ApiProperty({ type: Number, nullable: true, example: 1 }) seed!: number | null;
}

export class PlacementSlotDto {
  @ApiProperty({ example: 1 }) position!: number;
  @ApiProperty({ type: String, nullable: true, example: "clxequipe1" }) teamId!: string | null;
  @ApiProperty({ type: Number, nullable: true, example: 1 }) seed!: number | null;
  @ApiProperty({ example: "1er du groupe A" }) label!: string;
}

export class QualificationTieDto {
  @ApiProperty({ type: [String], example: ["clxequipe3", "clxequipe7"] }) teams!: string[];
  @ApiProperty({ example: 1 }) places!: number;
  @ApiProperty({ type: String, nullable: true, example: "A" }) group!: string | null;
  @ApiProperty() message!: string;
}

export class QualificationWarningDto {
  @ApiProperty({
    enum: [
      "groups_unequal_size",
      "same_group_first_round",
      "same_group_early",
      "single_group_crossing",
      "large_group_count",
      "source_incomplete",
      "stale",
      "target_started",
    ],
  })
  code!: string;

  @ApiProperty() message!: string;
}

export class FieldErrorDto {
  @ApiProperty({ example: "order.2" }) field!: string;
  @ApiProperty() message!: string;
}

export class QualificationPreviewDto {
  @ApiProperty({ example: "clxetape2" }) stageId!: string;
  @ApiProperty({ example: "clxetape1" }) sourceStageId!: string;
  @ApiProperty({ enum: ["ready", "incomplete", "manual_decision_required"] }) status!: string;
  @ApiProperty() sourceComplete!: boolean;
  @ApiProperty({ enum: ["AUTO", "MANUAL"] }) seedingMode!: string;
  @ApiProperty({ type: [QualifiedTeamDto] }) qualifiers!: QualifiedTeamDto[];

  @ApiProperty({
    type: [PlacementSlotDto],
    nullable: true,
    description: "Positions de l'arbre de haut en bas (premier tour) ; null si une égalité bloque.",
  })
  placement!: PlacementSlotDto[] | null;

  @ApiProperty({ type: [QualificationTieDto] }) ties!: QualificationTieDto[];
  @ApiProperty({ type: [QualificationWarningDto] }) warnings!: QualificationWarningDto[];
  @ApiProperty({ type: [FieldErrorDto] }) seedingErrors!: FieldErrorDto[];
  @ApiProperty() generated!: boolean;
  @ApiProperty({ type: String, nullable: true }) generatedAt!: string | null;

  @ApiProperty({
    description:
      "Vrai si la phase a été générée et que les résultats de la source, la règle ou le " +
      "placement ont changé depuis. La phase n'est jamais modifiée automatiquement.",
  })
  stale!: boolean;

  @ApiProperty({
    type: [String],
    enum: ["source_results_changed", "rule_changed", "placement_changed"],
  })
  staleReasons!: string[];

  @ApiProperty({ example: 0 }) startedMatches!: number;
}

export class SeedingInputDto {
  @ApiProperty({ enum: ["AUTO", "MANUAL"] }) mode!: string;

  @ApiPropertyOptional({
    type: [String],
    description: "MANUAL : les équipes qualifiées, de la tête de série 1 à la dernière.",
  })
  order?: string[];

  @ApiPropertyOptional({
    description: "Confirme la regénération si des pronostics deviennent invalides (409 sinon).",
  })
  confirmInvalidation?: boolean;
}

export class GenerateInputDto {
  @ApiPropertyOptional({
    description: "Confirme la regénération si des pronostics deviennent invalides (409 sinon).",
  })
  confirmInvalidation?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "Première phase d'un tournoi avec check-in (#32) : true déclare absentes (NO_SHOW, sans " +
      "promotion) les inscriptions acceptées sans check-in dont l'échéance court encore ; " +
      "sinon 409 check_in_pending avec leur liste.",
  })
  confirmExcludeUnchecked?: boolean;
}

export class InvalidatedCountsDto {
  @ApiProperty({ example: 0 }) bracketPredictions!: number;
  @ApiProperty({ example: 0 }) matchPredictions!: number;
}

export class SeedDto {
  @ApiProperty({ example: "clxequipe1" }) teamId!: string;
  @ApiProperty({ example: 1 }) seed!: number;
}

export class LostScheduleWarningDto {
  @ApiProperty({ enum: ["MANUAL_SCHEDULE_LOST"] }) code!: string;
  @ApiProperty({ example: 3 }) round!: number;
  @ApiProperty({ example: 2 }) number!: number;
  @ApiProperty({ type: String, nullable: true, example: "2027-01-23T15:00:00.000Z" })
  scheduledAt!: string | null;
  @ApiProperty({
    example:
      "Le match M3.2 est supprimé par la regénération : son horaire fixé à la main est perdu.",
  })
  message!: string;
}

export class StageGenerationDto {
  @ApiProperty({ example: "clxetape2" }) stageId!: string;
  @ApiProperty({ description: "Faux : première génération ; vrai : matchs remplacés." })
  regenerated!: boolean;
  @ApiProperty({ example: 7 }) matchCount!: number;
  @ApiProperty({ type: [SeedDto] }) seeds!: SeedDto[];
  @ApiProperty({ type: InvalidatedCountsDto }) invalidated!: InvalidatedCountsDto;
  @ApiProperty({ type: [QualificationWarningDto] }) warnings!: QualificationWarningDto[];
  @ApiPropertyOptional({
    type: [LostScheduleWarningDto],
    description:
      "Planification (#46) : horaires fixés à la main perdus avec les matchs supprimés par la " +
      "regénération. Absent quand rien n'est perdu. Les horaires par tour sont réappliqués aux " +
      "nouveaux matchs.",
  })
  scheduleWarnings?: LostScheduleWarningDto[];
}

export class StageSeedingDto {
  @ApiProperty({ example: "clxetape2" }) stageId!: string;
  @ApiProperty({ enum: ["AUTO", "MANUAL"] }) mode!: string;
  @ApiProperty({ type: [String], nullable: true }) order!: string[] | null;
  @ApiProperty({ type: StageGenerationDto, nullable: true }) generation!: StageGenerationDto | null;
}

export class QualificationErrorDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiPropertyOptional({ example: "PHASE_COMMENCEE" }) code?: string;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ type: [FieldErrorDto] }) errors?: FieldErrorDto[];
}
