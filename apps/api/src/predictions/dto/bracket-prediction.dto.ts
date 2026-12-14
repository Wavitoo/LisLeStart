/**
 * Contrat OpenAPI des pronostics d'arbre complet et du mode de pronostic d'une phase (#53).
 * Formes : `MyBracketPrediction` et `StagePredictionModeView` de `@lislestart/shared`.
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export const PREDICTION_MODES = ["MATCH", "BRACKET", "BOTH"] as const;

const PICK_ERROR_CODES = [
  "unknown_match",
  "bye_match",
  "duplicate_pick",
  "team_not_in_match",
  "participants_unknown",
  "reset_not_reached",
] as const;

export class PredictionModeInputDto {
  @ApiProperty({
    enum: PREDICTION_MODES,
    example: "BOTH",
    description:
      "MATCH : match par match (défaut). BRACKET : arbre complet avant la phase. BOTH : les deux, " +
      "points additionnés.",
  })
  mode!: string;
}

export class StageLockSummaryDto {
  @ApiProperty({
    description: "La phase accepte encore les pronostics (et le changement de mode).",
  })
  open!: boolean;

  @ApiProperty({ enum: ["OUVERT", "PHASE_COMMENCEE"], example: "OUVERT" })
  reason!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: "2026-12-20T14:00:00.000Z",
    description: "Début de la phase (verrou, à l'instant exact compris) ; null sans date.",
  })
  lockAt!: string | null;
}

export class StagePredictionModeDto {
  @ApiProperty({ example: "clxetape1" }) stageId!: string;
  @ApiProperty({ enum: PREDICTION_MODES, example: "BOTH" }) mode!: string;

  @ApiProperty({
    enum: ["single_elimination", "double_elimination", "round_robin", "swiss", "free_for_all"],
    example: "double_elimination",
  })
  format!: string;

  @ApiProperty({
    description:
      "La phase peut recevoir un pronostic d'arbre : élimination simple ou double, matchs générés.",
  })
  bracketAvailable!: boolean;

  @ApiProperty({ type: StageLockSummaryDto }) lock!: StageLockSummaryDto;
  @ApiProperty({ example: "2026-12-14T18:00:00.000Z", description: "Heure du serveur." })
  serverTime!: string;
}

export class BracketPickDto {
  @ApiProperty({ example: "clxmatch1", description: "Identifiant du match (`Match.id`)." })
  matchId!: string;

  @ApiProperty({ example: "clxequipe1", description: "Équipe pronostiquée vainqueur (`Team.id`)." })
  winnerTeamId!: string;
}

export class BracketPredictionInputDto {
  @ApiProperty({
    type: [BracketPickDto],
    description:
      "Tous mes choix pour la phase (remplacent les précédents). Saisie partielle permise ; au " +
      "plus un choix par match ; pas de choix sur un exempt ; reset de grande finale seulement si " +
      "le vainqueur choisi de la grande finale vient de l'arbre des perdants.",
  })
  picks!: BracketPickDto[];
}

export class BracketPickIssueDto {
  @ApiProperty({ example: 2, description: "Position du choix dans la liste." }) index!: number;
  @ApiProperty({ example: "clxmatch5" }) matchId!: string;
  @ApiProperty({ example: "clxequipe1" }) winnerTeamId!: string;

  @ApiProperty({
    enum: [...PICK_ERROR_CODES, "match_removed"],
    example: "team_not_in_match",
    description:
      "unknown_match : match absent de la phase ; bye_match : exempt ; duplicate_pick : deux " +
      "choix sur un match ; team_not_in_match : l'équipe ne joue pas ce match d'après mes choix " +
      "précédents ; participants_unknown : un choix en amont manque ; reset_not_reached : reset " +
      "qui n'a pas lieu d'après mes choix ; match_removed (avertissement seulement) : match " +
      "retiré de la phase par la source après ma saisie.",
  })
  code!: string;

  @ApiProperty({
    example:
      "Choix refusé : « clxequipe1 » ne joue pas le match 1 du tour 2 d'après tes choix " +
      "précédents (clxequipe4 contre clxequipe2).",
  })
  message!: string;
}

export class SimulatedBracketMatchDto {
  @ApiProperty({ example: "clxmatch5" }) matchId!: string;
  @ApiProperty({ example: 2 }) round!: number;
  @ApiProperty({ example: 1 }) number!: number;

  @ApiProperty({
    enum: ["winners", "losers", "grand_final"],
    nullable: true,
    example: null,
    description: "null en élimination simple.",
  })
  bracket!: string | null;

  @ApiProperty({
    type: [String],
    nullable: true,
    example: ["clxequipe1", "clxequipe2"],
    description: "Participants hypothétiques d'après mes choix ; null : à déterminer.",
  })
  participants!: (string | null)[];

  @ApiProperty({
    enum: ["bye", "skipped", "pending", "open", "picked"],
    example: "picked",
    description:
      "bye : exempt ; skipped : reset qui n'a pas lieu ; pending : participant dépendant d'un " +
      "choix manquant ; open : à choisir ; picked : choisi.",
  })
  state!: string;

  @ApiProperty({ type: String, nullable: true, example: "clxequipe1" })
  pickedWinnerId!: string | null;

  @ApiProperty() isBye!: boolean;
  @ApiProperty({ description: "Reset de la grande finale." }) isReset!: boolean;
  @ApiProperty({ example: 2, description: "Tour effectif du barème (1 = premier tour)." })
  roundIndex!: number;
  @ApiProperty({ example: 15, description: "Valeur d'un choix juste sur ce match." })
  roundPoints!: number;
}

export class BracketCompletenessDto {
  @ApiProperty({ example: 6 }) picked!: number;
  @ApiProperty({ example: 7, description: "Matchs attendus (hors exempts et reset inutile)." })
  expected!: number;
  @ApiProperty({ example: false }) complete!: boolean;
  @ApiProperty({ type: [String], example: ["clxmatch7"] }) missingMatchIds!: string[];
}

export class BracketPickPointsDto {
  @ApiProperty({ example: "clxmatch5" }) matchId!: string;
  @ApiProperty({ example: "clxequipe1" }) winnerTeamId!: string;

  @ApiProperty({
    enum: ["correct", "wrong", "pending", "void"],
    example: "correct",
    description:
      "correct : l'équipe choisie a gagné ce match ; wrong : elle ne l'a pas gagné ; pending : " +
      "pas encore joué ou résultat invalidé ; void : forfait, match retiré, reset sans objet.",
  })
  status!: string;

  @ApiProperty({ type: Number, nullable: true, example: 2 }) roundIndex!: number | null;
  @ApiProperty({ example: 15 }) roundPoints!: number;
  @ApiProperty({ example: 15 }) points!: number;
}

export class BracketPointsDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 25,
    description: "Somme des points ; null tant qu'aucun match choisi n'est résolu.",
  })
  total!: number | null;

  @ApiProperty({ example: 90, description: "Total si tous mes choix étaient justes." })
  max!: number;

  @ApiProperty({ type: [BracketPickPointsDto] }) breakdown!: BracketPickPointsDto[];
}

export class StagePointsSummaryDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 30,
    description: "Mes points de pronostics match par match sur cette phase (#52).",
  })
  matchPoints!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 25 }) bracketPoints!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 55,
    description: "matchPoints + bracketPoints (null si les deux sont null).",
  })
  total!: number | null;
}

export class MyBracketPredictionDto {
  @ApiProperty({ example: "clxetape1" }) stageId!: string;
  @ApiProperty({ enum: PREDICTION_MODES, example: "BRACKET" }) mode!: string;
  @ApiProperty({ type: StageLockSummaryDto }) lock!: StageLockSummaryDto;
  @ApiProperty({ example: "2026-12-14T18:00:00.000Z" }) serverTime!: string;
  @ApiProperty({ type: [BracketPickDto] }) picks!: BracketPickDto[];
  @ApiProperty({ type: [SimulatedBracketMatchDto] }) bracket!: SimulatedBracketMatchDto[];
  @ApiProperty({ type: String, nullable: true, example: "clxequipe1" })
  championId!: string | null;
  @ApiProperty({ type: BracketCompletenessDto }) completeness!: BracketCompletenessDto;
  @ApiProperty({ type: BracketPointsDto }) points!: BracketPointsDto;
  @ApiProperty({ type: StagePointsSummaryDto }) summary!: StagePointsSummaryDto;

  @ApiProperty({
    type: [BracketPickIssueDto],
    description:
      "Choix devenus invalides après un changement de structure (tournoi synchronisé) : signalés, " +
      "jamais supprimés.",
  })
  warnings!: BracketPickIssueDto[];

  @ApiProperty({ example: "2026-12-14T17:02:11.000Z" }) createdAt!: string;
  @ApiProperty({ example: "2026-12-14T17:40:05.000Z" }) updatedAt!: string;
}

export class BracketPredictionErrorDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({ example: "Pronostic fermé : la phase a commencé." }) message!: string;

  @ApiPropertyOptional({
    example: "PHASE_COMMENCEE",
    description:
      "409 : PHASE_COMMENCEE, MODE_MATCH, MODE_ARBRE, FORMAT_SANS_ARBRE, PHASE_NON_GENEREE, " +
      "PRONOSTICS_EXISTANTS.",
  })
  code?: string;

  @ApiPropertyOptional({
    type: [BracketPickIssueDto],
    description: "400 d'un arbre refusé : un élément par choix invalide.",
  })
  picks?: BracketPickIssueDto[];

  @ApiPropertyOptional({
    example: [{ field: "picks.0.matchId", message: "Identifiant de match manquant." }],
    description: "400 d'un corps mal formé : une erreur par champ.",
  })
  errors?: { field: string; message: string }[];
}
