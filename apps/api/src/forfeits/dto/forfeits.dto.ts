/**
 * Contrat OpenAPI des forfaits, disqualifications et retards (#45). Documentation seulement : les
 * corps sont validés par zod (forfeits.schemas.ts).
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { InvalidationImpactDto } from "../../matches/dto/correct-result.dto";
import { LateMarkerDto, MatchDto } from "../../matches/dto/match.dto";

export class ForfeitDto {
  @ApiPropertyOptional({
    description: "Équipe qui déclare forfait : l'autre gagne. Exclusif de both.",
    example: "clxequipe4",
  })
  forfeitingTeamId?: string;

  @ApiPropertyOptional({
    enum: [true],
    description:
      "Double forfait : aucune des deux ne gagne. Élimination simple : les deux sont éliminées, " +
      "l'équipe du match suivant avance d'office. Élimination double : la mieux classée (plus " +
      "petite tête de série) avance, l'autre suit le chemin d'un perdant.",
  })
  both?: true;

  @ApiPropertyOptional({ maxLength: 500, example: "Équipe absente à l'appel." })
  reason?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      "Match déjà décidé : le forfait le corrige (ResultEvent CORRECTED). Si des résultats en " +
      "aval ne tiennent plus, passer true après un 409 invalidation_required.",
  })
  confirmInvalidation?: boolean;
}

export class StaleStageDto {
  @ApiProperty({ description: "Phase cible générée depuis cette phase (#43)." }) stageId!: string;
  @ApiProperty({ description: "Pronostics d'arbre complet enregistrés sur la phase cible." })
  bracketPredictions!: number;
}

export class ForfeitResponseDto {
  @ApiProperty({ type: MatchDto, description: "Match au statut forfeit." }) match!: MatchDto;
  @ApiProperty({ type: [MatchDto], description: "Matchs réécrits, celui-ci compris." })
  changed!: MatchDto[];
  @ApiProperty({ type: [InvalidationImpactDto] }) invalidated!: InvalidationImpactDto[];
  @ApiProperty({ description: "Pronostics match par match dont les points ont changé." })
  rescoredPredictions!: number;
  @ApiProperty({ description: "Pronostics d'arbre dont les points ont changé." })
  rescoredBracketPredictions!: number;
  @ApiProperty({
    type: [StaleStageDto],
    description: "Phases suivantes déjà générées devenues périmées (jamais modifiées).",
  })
  staleStages!: StaleStageDto[];
  @ApiProperty({
    description: "Vrai si le même forfait était déjà enregistré : rien n'a été écrit.",
  })
  alreadyApplied!: boolean;
  @ApiProperty({ type: [String], description: "Avertissements en français." })
  warnings!: string[];
}

export class DisqualifyDto {
  @ApiProperty({ enum: ["stage", "tournament"], description: "Une phase, ou tout le tournoi." })
  scope!: string;
  @ApiPropertyOptional({ description: "Phase visée : obligatoire avec scope = stage." })
  stageId?: string;
  @ApiProperty({
    enum: ["keep", "void"],
    description:
      "keep (CONSERVER) : matchs joués gardés, matchs non joués gagnés d'office par l'adversaire. " +
      "void (ANNULER) : tous ses matchs ignorés (poules, suisse, FFA ; refusé en élimination).",
  })
  policy!: string;
  @ApiProperty({ minLength: 1, maxLength: 500, example: "Triche avérée." })
  reason!: string;
  @ApiPropertyOptional({
    default: false,
    description: "Confirme l'invalidation de résultats déjà joués (après un 409).",
  })
  confirmInvalidation?: boolean;
}

export class ReinstateDto {
  @ApiProperty({ enum: ["stage", "tournament"] }) scope!: string;
  @ApiPropertyOptional() stageId?: string;
  @ApiPropertyOptional({ maxLength: 500 }) reason?: string;
  @ApiPropertyOptional({ default: false }) confirmInvalidation?: boolean;
}

export class StageImpactDto {
  @ApiProperty() stageId!: string;
  @ApiProperty({
    enum: ["single_elimination", "double_elimination", "round_robin", "swiss", "free_for_all"],
  })
  format!: string;
  @ApiProperty({ type: [String], description: "Matchs où joue l'équipe." })
  affectedMatches!: string[];
  @ApiProperty({ type: [String], description: "Matchs gagnés d'office par l'adversaire." })
  walkovers!: string[];
  @ApiProperty({ type: [String], description: "Matchs joués dont le résultat est annulé (void)." })
  voidedResults!: string[];
  @ApiProperty({ type: [InvalidationImpactDto], description: "Résultats en aval invalidés." })
  invalidated!: InvalidationImpactDto[];
  @ApiProperty({
    type: "array",
    items: {
      type: "object",
      properties: {
        teamId: { type: "string" },
        group: { type: "string" },
        before: { type: "integer", nullable: true },
        after: { type: "integer", nullable: true },
      },
    },
    description: "Rangs qui changent dans le classement de la phase (disqualifiée : dernière).",
  })
  standingChanges!: {
    teamId: string;
    group: string;
    before: number | null;
    after: number | null;
  }[];
  @ApiProperty({ description: "Pronostics match par match sur les matchs touchés." })
  matchPredictions!: number;
  @ApiProperty({ description: "Pronostics d'arbre qui choisissent l'équipe sur cette phase." })
  bracketPredictions!: number;
}

export class DisqualificationPreviewDto {
  @ApiProperty() tournamentId!: string;
  @ApiProperty() teamId!: string;
  @ApiProperty({ enum: ["stage", "tournament"] }) scope!: string;
  @ApiProperty({ type: String, nullable: true }) stageId!: string | null;
  @ApiProperty({ enum: ["keep", "void"] }) policy!: string;
  @ApiProperty({ type: [StageImpactDto] }) stages!: StageImpactDto[];
  @ApiProperty({ type: [StaleStageDto] }) staleStages!: StaleStageDto[];
  @ApiProperty({
    description:
      "Vrai si l'enregistrement exigera confirmInvalidation (résultats joués invalidés).",
  })
  requiresConfirmation!: boolean;
  @ApiProperty({ type: [String] }) warnings!: string[];
}

export class DisqualificationResponseDto {
  @ApiProperty() tournamentId!: string;
  @ApiProperty() teamId!: string;
  @ApiProperty({ enum: ["stage", "tournament"] }) scope!: string;
  @ApiProperty({ type: String, nullable: true }) stageId!: string | null;
  @ApiProperty({
    enum: ["keep", "void"],
    nullable: true,
    description: "null pour une réintégration.",
  })
  policy!: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Événement d'équipe écrit." })
  eventId!: string | null;
  @ApiProperty({ description: "Vrai si rien n'a été écrit (état déjà en place)." })
  alreadyApplied!: boolean;
  @ApiProperty({ type: [StageImpactDto] }) stages!: StageImpactDto[];
  @ApiProperty({ type: [StaleStageDto] }) staleStages!: StaleStageDto[];
  @ApiProperty({ type: [String] }) warnings!: string[];
}

export class LateDto {
  @ApiProperty({ description: "Équipe en retard, l'une des deux du match." }) teamId!: string;
  @ApiPropertyOptional({ maxLength: 200, example: "Bloquée dans les transports." })
  note?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 240, example: 10 })
  expectedDelayMinutes?: number;
}

export class LateResponseDto {
  @ApiProperty({ type: MatchDto, description: "Match, avec lateness (aucun effet sur le score)." })
  match!: MatchDto;
  @ApiProperty({ type: LateMarkerDto }) marker!: LateMarkerDto;
}
