/**
 * Contrat OpenAPI des routes de connecteurs (issue #56). Exemples : données FICTIVES (fixtures
 * synthétiques de #58), jamais de données réelles.
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

const EXAMPLE_EVENT = "tournament/tournoi-exemple/event/simple-1c1";
const EXAMPLE_URL = `https://www.start.gg/${EXAMPLE_EVENT}`;

export class ConnectorDto {
  @ApiProperty({ example: "startgg" }) id!: string;
  @ApiProperty({ example: "start.gg" }) label!: string;
  @ApiProperty({ example: "https://www.start.gg" }) homepage!: string;
  @ApiProperty({
    description: "Jeton présent sur le serveur. Le jeton lui-même n'est JAMAIS renvoyé.",
    example: true,
  })
  configured!: boolean;
}

export class ConnectorWarningDto {
  @ApiProperty({ example: "phase_unsupported" }) code!: string;
  @ApiProperty({
    example:
      "Phase « Ligue » ignorée : format CUSTOM_SCHEDULE non pris en charge (élimination simple " +
      "ou double, poules et ronde suisse le sont).",
  })
  message!: string;
}

export class SearchResultDto {
  @ApiProperty({ example: "tournament/tournoi-exemple", description: "À passer à resolve." })
  reference!: string;
  @ApiProperty({ example: "Tournoi Exemple" }) name!: string;
  @ApiProperty({ type: String, nullable: true, format: "date-time" }) startsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: "date-time" }) endsAt!: string | null;
  @ApiProperty({ type: Number, nullable: true, example: 8 }) participants!: number | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: "https://www.start.gg/tournament/tournoi-exemple",
    description: "Page publique à la source.",
  })
  url!: string | null;
}

export class SearchPageDto {
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 10 }) perPage!: number;
  @ApiProperty({ example: 2 }) total!: number;
  @ApiProperty({ example: 1 }) totalPages!: number;
  @ApiProperty({ type: [SearchResultDto] }) results!: SearchResultDto[];
}

export class ResolveDto {
  @ApiPropertyOptional({
    example: EXAMPLE_URL,
    description:
      "Lien public start.gg (http ou https, start.gg ou www.start.gg). Il n'est JAMAIS appelé : " +
      "seul le chemin du tournoi et de l'événement en est extrait.",
    maxLength: 500,
  })
  @IsOptional()
  @IsString({ message: "Le lien doit être un texte." })
  @MaxLength(500, { message: "Lien trop long (500 caractères au plus)." })
  url?: string;

  @ApiPropertyOptional({
    example: "tournament/tournoi-exemple",
    description: "Référence renvoyée par la recherche, à la place de l'URL.",
    maxLength: 500,
  })
  @IsOptional()
  @IsString({ message: "La référence doit être un texte." })
  @MaxLength(500, { message: "Référence trop longue (500 caractères au plus)." })
  reference?: string;
}

export class EventSummaryDto {
  @ApiProperty({ example: EXAMPLE_EVENT, description: "À passer à import." }) reference!: string;
  @ApiProperty({ example: "10", description: "Identifiant stable à la source." })
  externalId!: string;
  @ApiProperty({ example: "Simple 1c1" }) name!: string;
  @ApiProperty({ type: String, nullable: true, example: "Jeu Exemple" }) game!: string | null;
  @ApiProperty({ type: Number, nullable: true, example: 8 }) participants!: number | null;
  @ApiProperty({ type: String, nullable: true, format: "date-time" }) startsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, example: EXAMPLE_URL }) url!: string | null;
}

class PhaseFormatDto {
  @ApiProperty({ example: "Tableau final" }) name!: string;
  @ApiProperty({
    enum: ["single_elimination", "double_elimination", "round_robin", "swiss"],
    example: "double_elimination",
  })
  format!: string;
}

class UnsupportedPhaseDto {
  @ApiProperty({ example: "Ligue" }) name!: string;
  @ApiProperty({ example: "CUSTOM_SCHEDULE" }) type!: string;
}

export class EventDetailsDto {
  @ApiProperty({ type: EventSummaryDto }) event!: EventSummaryDto;
  @ApiProperty({ example: 1 }) phases!: number;
  @ApiProperty({ type: [PhaseFormatDto] }) supportedPhases!: PhaseFormatDto[];
  @ApiProperty({ type: [UnsupportedPhaseDto] }) unsupportedPhases!: UnsupportedPhaseDto[];
  @ApiProperty({ type: Number, nullable: true, example: 8 }) participants!: number | null;
  @ApiProperty({ type: Number, nullable: true, example: 14 }) sets!: number | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Déjà importé : identifiant du tournoi existant (un import répondrait 409).",
  })
  alreadyImportedTournamentId!: string | null;
}

class PreviewTournamentDto {
  @ApiProperty({ example: "tournament/tournoi-exemple" }) reference!: string;
  @ApiProperty({ example: "Tournoi Exemple" }) name!: string;
  @ApiProperty({ type: String, nullable: true, format: "date-time" }) startsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: "date-time" }) endsAt!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: "https://www.start.gg/tournament/tournoi-exemple",
  })
  url!: string | null;
}

export class PreviewDto {
  @ApiProperty({ type: PreviewTournamentDto }) tournament!: PreviewTournamentDto;
  @ApiProperty({ type: [EventSummaryDto], description: "Tous les événements du tournoi." })
  events!: EventSummaryDto[];
  @ApiProperty({
    type: EventDetailsDto,
    nullable: true,
    description:
      "Événement visé par l'URL ou la référence (ou le seul du tournoi) ; null si " +
      "l'administrateur doit choisir parmi plusieurs événements.",
  })
  selected!: EventDetailsDto | null;
  @ApiProperty({ type: [ConnectorWarningDto] }) warnings!: ConnectorWarningDto[];
}

export class ImportDto {
  @ApiProperty({
    example: EXAMPLE_EVENT,
    description: "Référence d'UN événement (champ `reference` d'un événement de l'aperçu).",
    maxLength: 500,
  })
  @IsString({ message: "Indique la référence de l'événement à importer." })
  @MaxLength(500, { message: "Référence trop longue (500 caractères au plus)." })
  reference!: string;
}

class ImportCountsDto {
  @ApiProperty({ example: 1 }) stages!: number;
  @ApiProperty({ example: 8 }) participants!: number;
  @ApiProperty({ example: 14 }) matches!: number;
  @ApiProperty({ example: 37 }) games!: number;
  @ApiProperty({ example: 14, description: "Événements de résultat IMPORTED créés." })
  results!: number;
}

/** Champs d'attribution d'un contenu importé (rétrocompatibles : absents s'il est interne). */
export class AttributionDto {
  @ApiPropertyOptional({
    enum: ["startgg", "file_import"],
    description: "Présent seulement pour un contenu importé.",
  })
  source?: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: EXAMPLE_URL,
    description: "Lien public vers la source (calculé, jamais appelé par le serveur).",
  })
  sourceUrl?: string | null;
  @ApiPropertyOptional({
    example: "Données provenant de start.gg",
    description: "Mention d'origine à afficher avec les données.",
  })
  attribution?: string;
}

export class ImportResultDto {
  @ApiProperty({ example: "clx0tournoi0importe" }) tournamentId!: string;
  @ApiProperty({ enum: ["startgg", "file_import"], example: "startgg" }) source!: string;
  @ApiProperty({ type: String, nullable: true, example: EXAMPLE_URL }) sourceUrl!: string | null;
  @ApiProperty({ example: "Données provenant de start.gg" }) attribution!: string;
  @ApiProperty({ type: ImportCountsDto }) counts!: ImportCountsDto;
  @ApiProperty({ type: [ConnectorWarningDto] }) warnings!: ConnectorWarningDto[];
}

export class AlreadyImportedDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({
    example: "Cet événement est déjà importé. La re-synchronisation arrivera avec l'issue #57.",
  })
  message!: string;
  @ApiProperty({ example: "clx0tournoi0importe", description: "Tournoi existant." })
  tournamentId!: string;
}

export class ConnectorErrorDto {
  @ApiProperty({ example: 502 }) statusCode!: number;
  @ApiProperty({
    example:
      "start.gg a refusé le jeton du serveur : vérifie sa configuration (STARTGG_API_TOKEN).",
    description: "Message en français, sans aucune valeur sensible (ni jeton, ni réponse brute).",
  })
  message!: string;
}

class ImportedGroupDto {
  @ApiProperty({ example: "1" }) label!: string;
  @ApiProperty({ type: [String] }) teamIds!: string[];
}

export class ImportedStageDto extends AttributionDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 1 }) order!: number;
  @ApiProperty({ type: String, nullable: true, example: "Tableau final" }) name!: string | null;
  @ApiProperty({
    enum: ["single_elimination", "double_elimination", "round_robin", "swiss"],
    example: "double_elimination",
  })
  format!: string;
  @ApiProperty({ type: [ImportedGroupDto], description: "Groupes (poules, arbres) de la phase." })
  groups!: ImportedGroupDto[];
}

class ImportedParticipantDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Joueur 1", description: "Nom public tel que reçu." }) name!: string;
  @ApiProperty({ type: Number, nullable: true, example: 1 }) seed!: number | null;
}

export class ImportedStandingDto extends AttributionDto {
  @ApiProperty() teamId!: string;
  @ApiProperty({ example: "Joueur 1" }) name!: string;
  @ApiProperty({ example: 1 }) placement!: number;
}

class GameRefDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Jeu Exemple" }) name!: string;
}

export class ImportedTournamentDto extends AttributionDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Tournoi Exemple – Simple 1c1" }) name!: string;
  @ApiProperty({ type: String, nullable: true, example: "10" }) externalId!: string | null;
  @ApiProperty({ example: true, description: "Toujours vrai : un tournoi importé est figé." })
  readOnly!: boolean;
  @ApiProperty({ example: true }) isPublic!: boolean;
  @ApiProperty({ format: "date-time" }) startsAt!: string;
  @ApiProperty({ format: "date-time" }) endsAt!: string;
  @ApiProperty({ enum: ["online", "onsite", "mixed"] }) location!: string;
  @ApiProperty({ example: 1 }) teamSize!: number;
  @ApiProperty({ example: 8 }) capacity!: number;
  @ApiProperty({ type: GameRefDto }) game!: GameRefDto;
  @ApiProperty({ type: [ImportedStageDto] }) stages!: ImportedStageDto[];
  @ApiProperty({ type: [ImportedParticipantDto] }) participants!: ImportedParticipantDto[];
  @ApiProperty({ type: [ImportedStandingDto], description: "Vide si la source ne le donne pas." })
  standings!: ImportedStandingDto[];
}

class PurgeCountsDto {
  @ApiProperty({ example: 1 }) stages!: number;
  @ApiProperty({ example: 8 }) teams!: number;
  @ApiProperty({ example: 14 }) matches!: number;
  @ApiProperty({ example: 37 }) games!: number;
  @ApiProperty({ example: 14 }) resultEvents!: number;
  @ApiProperty({ example: 42 }) predictions!: number;
  @ApiProperty({ example: 0 }) pickemQuestions!: number;
}

export class PurgeResultDto {
  @ApiProperty() tournamentId!: string;
  @ApiProperty({ type: PurgeCountsDto }) deleted!: PurgeCountsDto;
}

export class AnonymizeResultDto {
  @ApiProperty() teamId!: string;
  @ApiProperty({ example: "Participant anonymisé 3" }) name!: string;
}
