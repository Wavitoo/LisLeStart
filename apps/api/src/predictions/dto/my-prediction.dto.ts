import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/* Documentation OpenAPI uniquement : le corps est validé par zod (predictions.schemas.ts) et les
 * types font foi dans @lislestart/shared (MyPrediction, MyPredictionsResponse). */

const CLOSED_REASONS = ["participants_unknown", "bye", "status", "started"];

export class PredictionInputDto {
  @ApiProperty({
    example: "clxequipe1",
    description: "Identifiant d'un des deux participants du match (`Match.slots`).",
  })
  winnerId!: string;

  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    minItems: 2,
    maxItems: 2,
    example: [2, 1],
    description:
      "Score exact facultatif, **dans l'ordre des emplacements** : [manches de l'emplacement 0, " +
      "manches de l'emplacement 1]. Doit être possible pour le BO (un côté à ⌈BO/2⌉ manches, " +
      "l'autre moins) et donner la victoire à `winnerId`. Absent ou null : pas de score.",
  })
  score?: [number, number] | null;
}

export class PredictionLockDto {
  @ApiProperty({ description: "Le match accepte encore les pronostics." }) open!: boolean;

  @ApiProperty({
    enum: CLOSED_REASONS,
    nullable: true,
    example: null,
    description:
      "Raison de la fermeture : participants_unknown (adversaire à déterminer), bye (exempt), " +
      "status (en direct, en litige, terminé ou forfait), started (heure de début atteinte).",
  })
  reason!: string | null;

  @ApiProperty({
    nullable: true,
    example: "2026-12-14T18:30:00.000Z",
    description: "Verrouillage connu (`Match.startedAt`, horloge du serveur).",
  })
  locksAt!: string | null;
}

export class MyPredictionDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;
  @ApiProperty({ example: "clxequipe1" }) winnerId!: string;

  @ApiProperty({ type: [Number], nullable: true, example: [2, 1] })
  score!: [number, number] | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: null,
    description: "Points obtenus ; null tant que le match n'est pas résolu.",
  })
  points!: number | null;

  @ApiProperty({ example: "2026-12-14T17:02:11.000Z", description: "Ne change jamais." })
  createdAt!: string;

  @ApiProperty({ example: "2026-12-14T17:40:05.000Z" }) updatedAt!: string;
  @ApiProperty({ type: PredictionLockDto }) lock!: PredictionLockDto;
}

export class MyPredictionEntryDto extends MyPredictionDto {
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ example: "clxetape1" }) stageId!: string;
  @ApiProperty({ example: 2 }) round!: number;
  @ApiProperty({ example: 1 }) number!: number;
  @ApiProperty({ example: 3 }) bestOf!: number;

  @ApiProperty({ enum: ["scheduled", "called", "live", "disputed", "done", "forfeit"] })
  status!: string;

  @ApiProperty({
    type: [String],
    nullable: true,
    example: ["clxequipe1", "clxequipe2"],
    description: "Participants par emplacement ; null : à déterminer.",
  })
  participantIds!: (string | null)[];

  @ApiProperty({
    nullable: true,
    example: "2026-12-14T18:30:00.000Z",
    description: "Début réel, sinon heure planifiée ; sert au tri.",
  })
  matchDate!: string | null;
}

export class MyPredictionsDto {
  @ApiProperty({ description: "Heure du serveur (ISO 8601)." }) serverTime!: string;

  @ApiProperty({
    type: [MyPredictionEntryDto],
    description: "Par date du match (les matchs sans date en dernier), puis étape, tour, numéro.",
  })
  predictions!: MyPredictionEntryDto[];
}

export class PredictionErrorDto {
  @ApiProperty({ example: 409 }) statusCode!: number;

  @ApiProperty({ example: "Pronostic fermé : le match a commencé." })
  message!: string;

  @ApiPropertyOptional({
    example: [{ field: "winnerId", message: "Ce participant ne joue pas ce match." }],
    description: "400 seulement : une erreur par champ.",
  })
  errors?: { field: string; message: string }[];
}
