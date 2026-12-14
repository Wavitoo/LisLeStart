import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/* Documentation OpenAPI uniquement : le corps est validé par zod (predictions.schemas.ts) et les
 * types font foi dans @lislestart/shared (MyPrediction, MyPredictionsResponse). */

const CLOSED_REASONS = ["participants_unknown", "bye", "status", "started"];

/** Raisons détaillées (`PredictionLockReason` de @lislestart/shared). */
export const LOCK_REASONS = [
  "OUVERT",
  "DEBUT_REEL",
  "HEURE_PREVUE_ATTEINTE",
  "MATCH_TERMINE",
  "MATCH_ANNULE_OU_FORFAIT",
  "MATCH_EN_LITIGE",
  "MATCH_EN_DIRECT",
  "PARTICIPANTS_INCONNUS",
  "EXEMPT",
  "PHASE_COMMENCEE",
];

const LOCK_REASONS_DOC =
  "OUVERT (accepté), DEBUT_REEL (startedAt atteint), HEURE_PREVUE_ATTEINTE (scheduledAt " +
  "atteint), MATCH_EN_DIRECT, MATCH_EN_LITIGE, MATCH_TERMINE, MATCH_ANNULE_OU_FORFAIT (statut), " +
  "PARTICIPANTS_INCONNUS (emplacement vide), EXEMPT, PHASE_COMMENCEE (phase verrouillée).";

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
    description:
      "Début réel (`Match.startedAt`, horloge du serveur) ; null s'il n'a pas commencé. Pour " +
      "l'instant du verrouillage, lire lockAt.",
  })
  locksAt!: string | null;

  @ApiProperty({
    enum: LOCK_REASONS,
    example: "OUVERT",
    description: `Raison détaillée : ${LOCK_REASONS_DOC}`,
  })
  code!: string;

  @ApiProperty({
    nullable: true,
    example: "2026-12-14T18:30:00.000Z",
    description:
      "Instant du verrouillage : le plus tôt de startedAt et scheduledAt (horloge du serveur). " +
      "Fermé dès que l'heure du serveur l'atteint (à l'instant exact compris) ; null sans date.",
  })
  lockAt!: string | null;
}

export class StagePredictionLockDto {
  @ApiProperty({ example: "clxetape1" }) stageId!: string;
  @ApiProperty({ description: "La phase accepte encore les pronostics." }) open!: boolean;

  @ApiProperty({ enum: ["OUVERT", "PHASE_COMMENCEE"], example: "OUVERT" })
  reason!: string;

  @ApiProperty({
    nullable: true,
    example: "2026-12-14T18:30:00.000Z",
    description:
      "Début de la phase : le plus tôt des startedAt et scheduledAt de ses matchs (exempts " +
      "exclus) ; null sans date. La phase est aussi fermée dès qu'un match est lancé.",
  })
  lockAt!: string | null;

  @ApiProperty({ example: "2026-12-14T18:00:00.000Z", description: "Heure du serveur." })
  serverTime!: string;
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

  @ApiPropertyOptional({
    enum: LOCK_REASONS,
    example: "DEBUT_REEL",
    description: "409 d'un pronostic fermé seulement : raison détaillée.",
  })
  code?: string;

  @ApiPropertyOptional({
    nullable: true,
    example: "2026-12-14T18:00:00.000Z",
    description: "409 d'un pronostic fermé seulement : instant du verrouillage.",
  })
  lockAt?: string | null;
}
