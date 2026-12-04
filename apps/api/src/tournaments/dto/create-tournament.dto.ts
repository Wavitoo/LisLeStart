import { ApiProperty } from "@nestjs/swagger";
import { TournamentSettingsDto } from "./tournament-settings.dto";

/** Documentation OpenAPI seulement : la validation est faite par les schémas zod. */
export class NewEditionDto {
  @ApiProperty({ example: "Coupe d'hiver 5v5", minLength: 1, maxLength: 120 })
  name!: string;

  @ApiProperty({ format: "date-time", example: "2027-01-23T09:00:00+01:00" })
  startsAt!: string;

  @ApiProperty({
    format: "date-time",
    example: "2027-01-23T19:00:00+01:00",
    description: "Après startsAt.",
  })
  endsAt!: string;
}

export class CreateTournamentDto extends TournamentSettingsDto {
  @ApiProperty({ example: "Coupe d'hiver 5v5", minLength: 1, maxLength: 120 })
  name!: string;

  @ApiProperty({ description: "Identifiant d'un jeu existant." })
  gameId!: string;

  @ApiProperty({ format: "date-time", example: "2027-01-23T09:00:00+01:00" })
  startsAt!: string;

  @ApiProperty({
    format: "date-time",
    example: "2027-01-23T19:00:00+01:00",
    description: "Après startsAt.",
  })
  endsAt!: string;
}

export class SaveAsTemplateDto {
  @ApiProperty({ example: "Suisse puis élimination, 5v5", minLength: 1, maxLength: 120 })
  name!: string;
}

export class CreateTemplateDto extends TournamentSettingsDto {
  @ApiProperty({ example: "Suisse puis élimination, 5v5", minLength: 1, maxLength: 120 })
  name!: string;

  @ApiProperty({ description: "Identifiant d'un jeu existant." })
  gameId!: string;
}
