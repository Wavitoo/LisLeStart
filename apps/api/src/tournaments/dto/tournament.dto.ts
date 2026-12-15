import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { RegistrationSettingsViewDto } from "../../registrations/dto/registrations.dto";
import { SettingsBaseDto, StageDto, TeamSizeDto } from "./tournament-settings.dto";

export class GameRefDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Baby-foot" }) name!: string;
}

export class StoredStageDto extends StageDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 1, description: "Position de l'étape, à partir de 1." }) order!: number;
  @ApiProperty({
    enum: ["MATCH", "BRACKET", "BOTH"],
    example: "MATCH",
    description:
      "Mode de pronostic (#53) : match par match (défaut), arbre complet ou les deux. Se change " +
      "par PUT /stages/:stageId/prediction-mode.",
  })
  predictionMode!: string;
}

/** Réglages tels que renvoyés : tailles d'équipe toujours renseignées (1 et 0 en solo). */
class StoredSettingsBaseDto extends SettingsBaseDto {
  @ApiProperty({ type: TeamSizeDto }) teamSize!: TeamSizeDto;
  @ApiProperty() maxSubs!: number;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, nullable: true }) rules!: string | null;
}

export class TemplateConfigDto extends StoredSettingsBaseDto {
  @ApiProperty({ type: [StageDto], description: "Dans l'ordre, réglages par défaut appliqués." })
  stages!: StageDto[];
}

export class TournamentDto extends StoredSettingsBaseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: GameRefDto }) game!: GameRefDto;
  @ApiProperty({ enum: ["internal", "file_import", "startgg"] }) source!: string;
  @ApiProperty({ description: "Vrai pour un import : les résultats viennent de la source." })
  readOnly!: boolean;
  @ApiProperty({ format: "date-time" }) startsAt!: string;
  @ApiProperty({ format: "date-time" }) endsAt!: string;
  @ApiProperty({ type: [StoredStageDto] }) stages!: StoredStageDto[];
  @ApiPropertyOptional({
    type: RegistrationSettingsViewDto,
    description:
      "Mode et fenêtre d'inscription (#30) ; état et places : GET /tournaments/{id}/registrations/summary.",
  })
  registration?: RegistrationSettingsViewDto;
  @ApiProperty({ format: "date-time" }) createdAt!: string;
}

export class TemplateDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Suisse puis élimination, 5v5" }) name!: string;
  @ApiProperty({ type: GameRefDto }) game!: GameRefDto;
  @ApiProperty({ type: TemplateConfigDto, description: "Réglages sans nom, jeu ni dates." })
  config!: TemplateConfigDto;
  @ApiProperty({ format: "date-time" }) createdAt!: string;
}
