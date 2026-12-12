import { ApiProperty } from "@nestjs/swagger";

export class BadgeDto {
  @ApiProperty({ example: "streak-5" }) id!: string;
  @ApiProperty({ example: "En feu" }) name!: string;
  @ApiProperty({ example: "Série de 5" }) description!: string;
  @ApiProperty({ format: "date-time" }) earnedAt!: string;
}

export class BadgeProgressDto {
  @ApiProperty({ example: "top-predictor:clx0", description: "Un badge par tournoi gagné." })
  id!: string;
  @ApiProperty({ example: "Meilleur pronostiqueur" }) name!: string;
  @ApiProperty({ example: "1er d'un tournoi" }) description!: string;
  @ApiProperty({ type: String, nullable: true, example: "Coupe d'automne" })
  tournamentName!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) earnedAt!: string | null;
  @ApiProperty({ example: 3 }) progress!: number;
  @ApiProperty({ example: 5 }) target!: number;
}

export class PredictorStatsDto {
  @ApiProperty({ description: "Pronostics et Pick'em résolus." }) points!: number;
  @ApiProperty({ description: "Pronostics de match résolus." }) resolved!: number;
  @ApiProperty() correct!: number;
  @ApiProperty() bestStreak!: number;
  @ApiProperty() currentStreak!: number;
}

export class UserProfileDto {
  @ApiProperty({ type: BadgeProgressDto, nullable: true }) title!: BadgeProgressDto | null;
  @ApiProperty({ type: PredictorStatsDto }) stats!: PredictorStatsDto;
  @ApiProperty({ type: [BadgeProgressDto] }) badges!: BadgeProgressDto[];
}

/** Documentation OpenAPI seulement : la validation est faite par `setTitleSchema` (zod). */
export class SetTitleDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: "streak-5",
    description: "Identifiant d'un badge obtenu ; null retire le titre.",
  })
  badgeId!: string | null;
}
