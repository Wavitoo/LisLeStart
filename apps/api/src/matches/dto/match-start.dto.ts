import { ApiProperty } from "@nestjs/swagger";

/* Documentation OpenAPI uniquement : les types font foi dans @lislestart/shared
 * (MatchStartedResponse). */

export class MatchStartedDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;

  @ApiProperty({ enum: ["live"], example: "live" }) status!: string;

  @ApiProperty({
    example: "2026-12-14T18:30:00.000Z",
    description:
      "Début réel, pris sur l'horloge du serveur (jamais dans la requête). Les pronostics du " +
      "match et de sa phase sont fermés à partir de cet instant.",
  })
  startedAt!: string;
}

export class MatchStartErrorDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({ example: "Ce match a déjà commencé." }) message!: string;
}
