import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** Documentation OpenAPI seulement : la validation est faite par `createGameSchema` (zod). */
export class CreateGameDto {
  @ApiProperty({
    example: "Baby-foot",
    minLength: 1,
    maxLength: 80,
    description: "Nom du jeu, unique (espaces de début et de fin retirés).",
  })
  name!: string;

  @ApiPropertyOptional({
    example: 25,
    minimum: 5,
    maximum: 720,
    description:
      "Durée estimée d'un match, en minutes (#46). Utilisée quand ni le match, ni le tour, ni " +
      "la phase n'en fixent ; absente : 30 minutes.",
  })
  defaultMatchDurationMinutes?: number;
}
