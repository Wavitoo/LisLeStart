import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  LOCATIONS,
  MAX_CAPACITY,
  MAX_STAGES,
  MAX_SUBS,
  MAX_TEAM_SIZE,
  PARTICIPANT_MODES,
  STAGE_FORMATS,
  VISIBILITIES,
  type Location,
  type ParticipantMode,
  type StageFormatName,
  type Visibility,
} from "../tournaments.schemas";

/** Documentation OpenAPI seulement : la validation est faite par les schémas zod. */
export class TeamSizeDto {
  @ApiProperty({
    minimum: 1,
    maximum: MAX_TEAM_SIZE,
    example: 5,
    description: "Titulaires minimum.",
  })
  min!: number;

  @ApiProperty({
    minimum: 2,
    maximum: MAX_TEAM_SIZE,
    example: 5,
    description: "Taille maximale d'une équipe, titulaires compris (≥ min).",
  })
  max!: number;
}

export class StageDto {
  @ApiProperty({ enum: STAGE_FORMATS, example: "swiss" })
  format!: StageFormatName;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    example: { rounds: 4, bestOf: 1, tiebreakers: ["buchholz", "head_to_head"], qualifiers: 8 },
    description:
      "Réglages du format, détaillés dans docs/tournament-formats.md. Communs : bestOf (1, 3, 5), " +
      "seeding (auto, manual), stations (postes ou null), qualifiers (obligatoire sauf sur la " +
      "dernière étape), matchDurationMinutes (durée estimée d'un match, 5 à 720, #46). swiss : rounds obligatoire. free_for_all : lobbySize et placementPoints " +
      "obligatoires.",
  })
  settings?: Record<string, unknown>;
}

/** Champs communs aux réglages saisis et renvoyés. */
export class SettingsBaseDto {
  @ApiProperty({ enum: LOCATIONS, example: "onsite" })
  location!: Location;

  @ApiPropertyOptional({
    example: "Europe/Paris",
    default: "Europe/Paris",
    description:
      "Fuseau horaire IANA (#46), pour l'affichage des horaires (planning, notifications). " +
      "Les horaires et verrous restent en UTC. Le front peut proposer celui du navigateur.",
  })
  timezone?: string;

  @ApiProperty({ enum: VISIBILITIES, example: "public", description: "invite : sur invitation." })
  visibility!: Visibility;

  @ApiProperty({ enum: PARTICIPANT_MODES, example: "team" })
  participantMode!: ParticipantMode;

  @ApiProperty({
    minimum: 2,
    maximum: MAX_CAPACITY,
    example: 16,
    description: "Places (équipes ou joueurs).",
  })
  capacity!: number;
}

export class TournamentSettingsDto extends SettingsBaseDto {
  @ApiPropertyOptional({
    type: TeamSizeDto,
    description: "Obligatoire par équipe ; absent (ou { min: 1, max: 1 }) en solo.",
  })
  teamSize?: TeamSizeDto;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_SUBS, default: 0, example: 1 })
  maxSubs?: number;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  description?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 10000 })
  rules?: string | null;

  @ApiProperty({
    type: [StageDto],
    minItems: 1,
    maxItems: MAX_STAGES,
    description: "Dans l'ordre.",
  })
  stages!: StageDto[];
}
