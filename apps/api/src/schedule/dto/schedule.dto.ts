/**
 * Contrat OpenAPI de la planification, des postes et de l'appel (#46). Documentation seulement :
 * les corps sont validés par zod (schedule.schemas.ts).
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const CONFIRM =
  "Conflits bloquants (poste déjà occupé, équipe déjà en match) : 409 schedule_conflicts sans " +
  "true. Les avertissements ne bloquent jamais.";

export class RoundEntryDto {
  @ApiProperty({ example: 2, description: "Tour de la phase (Match.round)." }) round!: number;
  @ApiProperty({
    example: "2027-01-23T14:00:00+01:00",
    description: "Début du tour (ISO 8601, avec décalage), jamais dans le passé.",
  })
  startsAt!: string;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 5,
    maximum: 720,
    example: 45,
    description: "Durée estimée d'un match du tour ; null : phase, jeu, puis 30 min.",
  })
  durationMinutes?: number | null;
}

export class PutRoundsDto {
  @ApiProperty({ type: [RoundEntryDto], maxItems: 256 }) tours!: RoundEntryDto[];
  @ApiPropertyOptional({ default: false, description: CONFIRM }) confirmConflicts?: boolean;
}

export class PatchMatchScheduleDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "2027-01-23T15:30:00+01:00",
    description:
      "Horaire propre au match (MANUAL, jamais écrasé par l'horaire du tour). null : retour à " +
      "l'horaire du tour s'il existe. Jamais dans le passé.",
  })
  scheduledAt?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 5, maximum: 720, example: 40 })
  estimatedDurationMinutes?: number | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: "clxposte1",
    description: "Poste du tournoi (présentiel ou hybride) ; null : retiré.",
  })
  stationId?: string | null;
  @ApiPropertyOptional({ default: false, description: CONFIRM }) confirmConflicts?: boolean;
}

export class MatchChangeDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: "2027-01-23T15:30:00+01:00" })
  scheduledAt?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, example: 40 })
  estimatedDurationMinutes?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: "clxposte2" })
  stationId?: string | null;
}

export class PutMatchesDto {
  @ApiProperty({ type: [MatchChangeDto], maxItems: 256 }) matches!: MatchChangeDto[];
  @ApiPropertyOptional({ default: false, description: CONFIRM }) confirmConflicts?: boolean;
}

export class ShiftDto {
  @ApiPropertyOptional({ example: 3, description: "Premier tour décalé (tous par défaut)." })
  fromRound?: number;
  @ApiProperty({
    example: 20,
    minimum: -1440,
    maximum: 1440,
    description: "Décalage en minutes (négatif : plus tôt).",
  })
  minutes!: number;
  @ApiPropertyOptional({ default: false, description: CONFIRM }) confirmConflicts?: boolean;
}

export class PreviewDto {
  @ApiPropertyOptional({ type: [RoundEntryDto] }) tours?: RoundEntryDto[];
  @ApiPropertyOptional({ type: [MatchChangeDto] }) matches?: MatchChangeDto[];
}

export class CallDto {
  @ApiPropertyOptional({ example: "clxposte1", description: "Poste à affecter avec l'appel." })
  stationId?: string;
  @ApiPropertyOptional({ default: false, description: CONFIRM }) confirmConflicts?: boolean;
}

export class ConflictDto {
  @ApiProperty({
    enum: [
      "STATION_OVERLAP",
      "TEAM_OVERLAP",
      "BEFORE_FEEDER_END",
      "OUTSIDE_TOURNAMENT",
      "ROUND_ORDER",
    ],
  })
  code!: string;
  @ApiProperty({ enum: ["error", "warning"] }) severity!: string;
  @ApiProperty({ type: [String], example: ["clxmatch1", "clxmatch2"] }) matchIds!: string[];
  @ApiPropertyOptional({ example: "clxposte1" }) stationId?: string;
  @ApiPropertyOptional({ example: "clxequipe1" }) teamId?: string;
  @ApiProperty({ example: "Le poste est déjà occupé par un autre match sur ce créneau." })
  message!: string;
}

export class StationRefDto {
  @ApiProperty({ example: "clxposte1" }) id!: string;
  @ApiProperty({ example: "Table 3" }) name!: string;
  @ApiProperty({ enum: ["POSTE", "TABLE", "TERRAIN", "AUTRE"] }) kind!: string;
}

export class ParticipantRefDto {
  @ApiProperty({ example: "clxequipe1" }) teamId!: string;
  @ApiProperty({ example: "Équipe Exemple" }) name!: string;
}

export class MatchScheduleDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;
  @ApiProperty({ example: "clxphase1" }) stageId!: string;
  @ApiProperty({ example: 1 }) stageOrder!: number;
  @ApiProperty({ example: 2 }) round!: number;
  @ApiProperty({ example: 1 }) number!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ["winners", "losers", "grand_final", null],
    description: "Élimination double seulement.",
  })
  bracket!: string | null;
  @ApiProperty({ enum: ["scheduled", "called", "live", "disputed", "done", "forfeit"] })
  status!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: "2027-01-23T14:30:00.000Z",
    description: "Horaire effectif en UTC (match > tour) ; null s'il n'est pas planifié.",
  })
  scheduledAt!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: "sam. 23 janv. à 15:30",
    description: "Le même horaire, formaté dans le fuseau du tournoi.",
  })
  scheduledLabel!: string | null;
  @ApiProperty({ example: 45, description: "Durée effective : match > tour > phase > jeu > 30." })
  durationMinutes!: number;
  @ApiProperty({ type: String, nullable: true, example: "2027-01-23T15:15:00.000Z" })
  endsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: ["ROUND", "MANUAL", null] })
  scheduleSource!: string | null;
  @ApiProperty({ type: StationRefDto, nullable: true }) station!: StationRefDto | null;
  @ApiProperty({ example: false }) called!: boolean;
  @ApiProperty({ type: String, nullable: true, example: null }) calledAt!: string | null;
  @ApiProperty({ example: 0 }) callCount!: number;
  @ApiProperty({
    type: [ParticipantRefDto],
    description: "Un élément par emplacement ; null : à déterminer.",
  })
  participants!: (ParticipantRefDto | null)[];
}

export class ScheduleChangeDto {
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ example: "Europe/Paris" }) timezone!: string;
  @ApiProperty({ type: [MatchScheduleDto] }) changed!: MatchScheduleDto[];
  @ApiProperty({
    type: [ConflictDto],
    description: "Avertissements, et conflits bloquants acceptés avec confirmConflicts.",
  })
  conflicts!: ConflictDto[];
  @ApiProperty({ example: 4, description: "Notifications créées (une par destinataire)." })
  notified!: number;
}

export class RoundViewDto {
  @ApiProperty({ example: 1 }) round!: number;
  @ApiProperty({ type: String, nullable: true, example: null }) bracket!: string | null;
  @ApiProperty({ type: String, nullable: true, example: "2027-01-23T13:00:00.000Z" })
  startsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, example: "sam. 23 janv. à 14:00" })
  startsAtLabel!: string | null;
  @ApiProperty({ type: Number, nullable: true, example: 45 }) durationMinutes!: number | null;
  @ApiProperty({ example: 4 }) matchCount!: number;
}

export class RoundsDto {
  @ApiProperty({ example: "clxphase1" }) stageId!: string;
  @ApiProperty({ example: "Europe/Paris" }) timezone!: string;
  @ApiProperty({ type: [RoundViewDto] }) rounds!: RoundViewDto[];
}

export class PreviewResultDto {
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ example: "Europe/Paris" }) timezone!: string;
  @ApiProperty({ type: [ConflictDto] }) conflicts!: ConflictDto[];
  @ApiProperty({ type: [MatchScheduleDto] }) matches!: MatchScheduleDto[];
}

export class SuggestionAssignmentDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;
  @ApiProperty({ example: 1 }) round!: number;
  @ApiProperty({ example: 1 }) number!: number;
  @ApiProperty({ example: "clxposte1" }) stationId!: string;
  @ApiProperty({ example: "Table 1" }) stationName!: string;
}

export class SuggestionUnplacedDto {
  @ApiProperty({ example: "clxmatch5" }) matchId!: string;
  @ApiProperty({ example: 1 }) round!: number;
  @ApiProperty({ example: 5 }) number!: number;
  @ApiProperty({ enum: ["NO_SCHEDULE", "NO_FREE_STATION"] }) reason!: string;
}

export class StationSuggestionDto {
  @ApiProperty({ example: "clxphase1" }) stageId!: string;
  @ApiProperty({ type: [SuggestionAssignmentDto] }) assignments!: SuggestionAssignmentDto[];
  @ApiProperty({ type: [SuggestionUnplacedDto] }) unplaced!: SuggestionUnplacedDto[];
}

export class ScheduleRoundGroupDto {
  @ApiProperty({ example: "clxphase1" }) stageId!: string;
  @ApiProperty({ example: 1 }) stageOrder!: number;
  @ApiProperty({ example: 1 }) round!: number;
  @ApiProperty({ type: [MatchScheduleDto] }) matches!: MatchScheduleDto[];
}

export class ScheduleDayDto {
  @ApiProperty({ example: "2027-01-23", description: "Jour dans le fuseau du tournoi." })
  day!: string;
  @ApiProperty({ type: [ScheduleRoundGroupDto] }) rounds!: ScheduleRoundGroupDto[];
}

export class TournamentScheduleDto {
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ example: "Europe/Paris", description: "Fuseau IANA du tournoi." })
  timezone!: string;
  @ApiProperty({ example: "2027-01-23T12:00:00.000Z", description: "Heure du serveur." })
  serverTime!: string;
  @ApiProperty({ type: [ScheduleDayDto] }) days!: ScheduleDayDto[];
  @ApiProperty({ type: [MatchScheduleDto] }) unscheduled!: MatchScheduleDto[];
}

export class MyScheduleDto {
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ example: "Europe/Paris" }) timezone!: string;
  @ApiProperty({ example: "2027-01-23T12:00:00.000Z" }) serverTime!: string;
  @ApiProperty({ type: [MatchScheduleDto], description: "Mes matchs non terminés, par horaire." })
  matches!: MatchScheduleDto[];
}

export class MatchCallDto {
  @ApiProperty({ type: MatchScheduleDto }) match!: MatchScheduleDto;
  @ApiProperty({ example: false }) reminder!: boolean;
  @ApiProperty({ example: 6 }) notified!: number;
  @ApiProperty({ type: [ConflictDto] }) conflicts!: ConflictDto[];
}

export class CreateStationDto {
  @ApiProperty({ maxLength: 60, example: "Table 3" }) name!: string;
  @ApiPropertyOptional({ enum: ["POSTE", "TABLE", "TERRAIN", "AUTRE"], default: "POSTE" })
  kind?: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 200,
    example: "Près de la scène",
  })
  note?: string | null;
  @ApiPropertyOptional({ default: true }) active?: boolean;
  @ApiPropertyOptional({ example: 3, description: "Ordre d'affichage (à la suite par défaut)." })
  order?: number;
}

export class UpdateStationDto {
  @ApiPropertyOptional({ maxLength: 60, example: "Table 3 bis" }) name?: string;
  @ApiPropertyOptional({ enum: ["POSTE", "TABLE", "TERRAIN", "AUTRE"] }) kind?: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 }) note?: string | null;
  @ApiPropertyOptional({ example: false, description: "false : désactivé (plus proposé)." })
  active?: boolean;
  @ApiPropertyOptional({ example: 1 }) order?: number;
}

export class StationDto {
  @ApiProperty({ example: "clxposte1" }) id!: string;
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ example: "Table 3" }) name!: string;
  @ApiProperty({ enum: ["POSTE", "TABLE", "TERRAIN", "AUTRE"] }) kind!: string;
  @ApiProperty({ type: String, nullable: true, example: null }) note!: string | null;
  @ApiProperty({ example: true }) active!: boolean;
  @ApiProperty({ example: 3 }) order!: number;
  @ApiProperty({ example: 1, description: "Matchs non terminés rattachés." })
  pendingMatches!: number;
  @ApiProperty({ example: "2027-01-20T09:00:00.000Z" }) createdAt!: string;
}

export class ScheduleUpdatedEventDto {
  @ApiProperty({ example: "clxtournoi1" }) tournamentId!: string;
  @ApiProperty({ type: [String], example: ["clxmatch1"] }) matchIds!: string[];
  @ApiProperty({ example: "2027-01-23T12:00:00.000Z" }) updatedAt!: string;
}
