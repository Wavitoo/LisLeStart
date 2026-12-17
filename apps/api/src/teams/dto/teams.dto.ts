import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { TEAM_NAME_LENGTH } from "@lislestart/shared";
import { MyRegistrationDto } from "../../registrations/dto/registrations.dto";
import { REGISTRATION_STATUSES } from "../../registrations/registrations.schemas";
import { TEAM_LIMITS as L } from "../teams.limits";
import { TEAM_ROLES } from "../teams.schemas";

/**
 * Classes de documentation OpenAPI des équipes et invitations (#31). Les corps sont validés par
 * zod (teams.schemas.ts) : ces classes ne servent qu'au contrat. Exemples fictifs uniquement ;
 * le jeton d'exemple est un motif évident, jamais un vrai jeton.
 */

const EXAMPLE_TOKEN = "<jeton-de-43-caracteres-renvoye-une-seule-fois>";

// --- Corps ----------------------------------------------------------------------------------

export class CreateTeamDto {
  @ApiProperty({
    example: "Les Écureuils Fictifs",
    minLength: TEAM_NAME_LENGTH.min,
    maxLength: TEAM_NAME_LENGTH.max,
    description:
      "Texte brut nettoyé (espaces réduits, caractères invisibles retirés). Unique dans le " +
      "tournoi sans tenir compte des majuscules ni des accents.",
  })
  name!: string;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    example: { niveau: "intermediaire" },
    description:
      "Réponses du capitaine, pour l'équipe, aux champs personnalisés du tournoi (#30). " +
      "Lisibles par le capitaine et les administrateurs seulement.",
  })
  answers?: Record<string, unknown>;
}

export class UpdateTeamDto {
  @ApiPropertyOptional({ example: "Les Hérons Fictifs" }) name?: string;
  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    example: { niveau: "confirme" },
    description: "Remplace les réponses (inscriptions ouvertes seulement).",
  })
  answers?: Record<string, unknown>;
}

export class MemberRoleDto {
  @ApiProperty({ enum: TEAM_ROLES, example: "substitute" }) role!: string;
}

export class SwapMembersDto {
  @ApiProperty({ example: "clx0joueur00000000000002", description: "Titulaire qui sort." })
  starterUserId!: string;
  @ApiProperty({ example: "clx0joueur00000000000005", description: "Remplaçant qui entre." })
  substituteUserId!: string;
}

export class RosterLockedHintDto {
  @ApiProperty({ example: "swap" }) action!: string;
  @ApiProperty({ example: "POST" }) method!: string;
  @ApiProperty({ example: "/teams/{id}/members/swap" }) path!: string;
  @ApiProperty() message!: string;
}

export class CaptainDto {
  @ApiProperty({ example: "clx0joueur00000000000002", description: "Membre de l'équipe." })
  userId!: string;
}

export class CreateInvitationDto {
  @ApiProperty({ enum: TEAM_ROLES, example: "starter", description: "Rôle donné à qui accepte." })
  role!: string;

  @ApiPropertyOptional({
    example: 2,
    minimum: 1,
    maximum: L.maxInviteUses,
    default: 1,
    description: `Utilisations : de 1 à ${L.maxInviteUses}, et au plus les places libres du rôle.`,
  })
  maxUses?: number;

  @ApiPropertyOptional({
    example: 48,
    minimum: 1,
    maximum: L.maxInviteHours,
    default: L.defaultInviteHours,
    description: `Validité en heures (${L.defaultInviteHours} par défaut, ${L.maxInviteHours} au plus).`,
  })
  expiresInHours?: number;
}

export class InvitationTokenDto {
  @ApiProperty({
    example: EXAMPLE_TOKEN,
    description:
      "Jeton du lien partagé par le capitaine. Envoyé dans le corps, jamais dans l'URL d'une " +
      "requête à l'API (journaux des proxys).",
  })
  token!: string;
}

// --- Réponses -------------------------------------------------------------------------------

export class TeamMemberDto {
  @ApiProperty({ example: "clx0joueur00000000000001" }) userId!: string;
  @ApiProperty({ example: "Joueur Fictif 1" }) displayName!: string;
  @ApiProperty({ enum: TEAM_ROLES, example: "starter" }) role!: string;
  @ApiProperty({ example: true }) isCaptain!: boolean;
  @ApiProperty({ type: String, format: "date-time" }) joinedAt!: string;
}

export class RosterIssueDto {
  @ApiProperty({
    enum: ["too_many_starters", "too_many_substitutes", "duplicate_member"],
    example: "too_many_starters",
  })
  code!: string;
  @ApiProperty({ example: "Titulaires au maximum : 3 titulaires autorisés, 4 dans l'équipe." })
  message!: string;
}

export class RosterSettingsDto {
  @ApiProperty({ example: 2 }) teamSizeMin!: number;
  @ApiProperty({ example: 3 }) teamSize!: number;
  @ApiProperty({ example: 1 }) maxSubs!: number;
}

export class RosterSlotsDto {
  @ApiProperty({ example: 1 }) starter!: number;
  @ApiProperty({ example: 1 }) substitute!: number;
}

export class RosterDto {
  @ApiProperty({ example: true }) valid!: boolean;
  @ApiProperty({ example: true, description: "Au moins teamSizeMin titulaires." })
  complete!: boolean;
  @ApiProperty({ type: [RosterIssueDto] }) issues!: RosterIssueDto[];
  @ApiProperty({ example: 2 }) starters!: number;
  @ApiProperty({ example: 0 }) substitutes!: number;
  @ApiProperty({ example: 0 }) missingStarters!: number;
  @ApiProperty({ type: RosterSlotsDto }) slots!: RosterSlotsDto;
  @ApiProperty({ type: RosterSettingsDto }) settings!: RosterSettingsDto;
}

export class TeamRegistrationDto {
  @ApiProperty({ example: "clx0inscription0000000001" }) id!: string;
  @ApiProperty({ enum: REGISTRATION_STATUSES, example: "accepted" }) status!: string;
  @ApiProperty({ type: Number, nullable: true, example: null }) waitlistPosition!: number | null;
}

export class TeamDto {
  @ApiProperty({ example: "clx0equipe00000000000001" }) id!: string;
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({ example: "Les Écureuils Fictifs" }) name!: string;
  @ApiProperty({ type: String, nullable: true, example: "clx0joueur00000000000001" })
  captainId!: string | null;
  @ApiProperty({ type: [TeamMemberDto] }) members!: TeamMemberDto[];
  @ApiProperty({ type: RosterDto }) roster!: RosterDto;
  @ApiProperty({ type: TeamRegistrationDto, nullable: true })
  registration!: TeamRegistrationDto | null;
  @ApiProperty({
    example: false,
    description: "Composition verrouillée : première phase générée ou tournoi commencé.",
  })
  locked!: boolean;
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    nullable: true,
    example: { niveau: "intermediaire" },
    description: "Réponses aux champs : capitaine et administrateurs seulement ; null sinon.",
  })
  answers!: Record<string, unknown> | null;
}

export class InvitationDto {
  @ApiProperty({ example: "clx0invitation00000000001" }) id!: string;
  @ApiProperty({ enum: TEAM_ROLES, example: "starter" }) role!: string;
  @ApiProperty({ example: 2 }) maxUses!: number;
  @ApiProperty({ example: 0 }) usesCount!: number;
  @ApiProperty({ example: 2 }) remainingUses!: number;
  @ApiProperty({ type: String, format: "date-time" }) expiresAt!: string;
  @ApiProperty({ example: false }) revoked!: boolean;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) revokedAt!: string | null;
  @ApiProperty({ example: true, description: "Ni révoqué, ni expiré, ni épuisé." })
  active!: boolean;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
}

export class CreatedInvitationDto extends InvitationDto {
  @ApiProperty({
    example: EXAMPLE_TOKEN,
    description:
      "Jeton secret, renvoyé UNE SEULE FOIS (seul son hachage est stocké) : il ne pourra plus " +
      "être relu. À placer dans le lien partagé (de préférence après #, jamais journalisé).",
  })
  token!: string;
}

export class MyTeamDto {
  @ApiProperty({ type: TeamDto }) team!: TeamDto;
  @ApiProperty({
    type: [InvitationDto],
    nullable: true,
    description: "Liens de l'équipe, sans jeton : capitaine seulement, sinon null.",
  })
  invitations!: InvitationDto[] | null;
}

export class CreatedTeamDto {
  @ApiProperty({ type: TeamDto }) team!: TeamDto;
  @ApiProperty({ type: MyRegistrationDto, description: "Inscription de l'équipe (#30)." })
  registration!: MyRegistrationDto;
}

export class TeamListMemberDto {
  @ApiProperty({ example: "Joueur Fictif 1" }) displayName!: string;
  @ApiPropertyOptional({ example: "clx0joueur00000000000001", description: "Administrateur." })
  userId?: string;
  @ApiPropertyOptional({ enum: TEAM_ROLES, description: "Administrateur." }) role?: string;
  @ApiPropertyOptional({ description: "Administrateur." }) isCaptain?: boolean;
}

export class TeamListItemDto {
  @ApiProperty({ example: "clx0equipe00000000000001" }) id!: string;
  @ApiProperty({ example: "Les Écureuils Fictifs" }) name!: string;
  @ApiProperty({ type: [TeamListMemberDto] }) members!: TeamListMemberDto[];
  @ApiPropertyOptional({
    enum: REGISTRATION_STATUSES,
    nullable: true,
    description: "Administrateur.",
  })
  status?: string | null;
  @ApiPropertyOptional({ description: "Administrateur." }) complete?: boolean;
}

export class TeamListDto {
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({
    enum: ["admin", "public"],
    example: "public",
    description: "admin : toutes les équipes ; public : équipes acceptées, pseudos seulement.",
  })
  scope!: string;
  @ApiProperty({ type: [TeamListItemDto] }) teams!: TeamListItemDto[];
}

export class InvitationPreviewDto {
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({ example: "Coupe Fictive de Printemps" }) tournamentName!: string;
  @ApiProperty({ example: "Les Écureuils Fictifs" }) teamName!: string;
  @ApiProperty({ enum: TEAM_ROLES, example: "starter" }) role!: string;
  @ApiProperty({ type: RosterSlotsDto }) slots!: RosterSlotsDto;
  @ApiProperty({ example: 1 }) remainingUses!: number;
  @ApiProperty({ type: String, format: "date-time" }) expiresAt!: string;
}

export class TeamConflictDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({
    enum: [
      "imported",
      "solo_tournament",
      "frozen",
      "closed",
      "not_yet_open",
      "ended",
      "rejected",
      "not_active",
      "roster_locked",
      "team_name_taken",
      "already_in_team",
      "already_registered",
      "roster_full",
      "captain_must_transfer",
      "already_captain",
      "new_captain_rejected",
      "no_free_slot",
      "uses_above_free_slots",
      "invitation_limit",
      "match_in_progress",
      "tournament_finished",
    ],
    example: "roster_full",
  })
  code!: string;
  @ApiProperty({ example: "Titulaires au maximum : 3 titulaires autorisés, 4 dans l'équipe." })
  message!: string;
  @ApiPropertyOptional({ type: [RosterIssueDto], description: "roster_full : problèmes précis." })
  issues?: RosterIssueDto[];
  @ApiPropertyOptional({
    type: RosterLockedHintDto,
    description: "roster_locked (#45) : l'échange titulaire / remplaçant reste possible.",
  })
  hint?: RosterLockedHintDto;
}

export class InvitationGoneDto {
  @ApiProperty({ example: 410 }) statusCode!: number;
  @ApiProperty({
    enum: [
      "invitation_expired",
      "invitation_revoked",
      "invitation_exhausted",
      "team_disbanded",
      "roster_locked",
      "registration_inactive",
    ],
    example: "invitation_expired",
  })
  code!: string;
  @ApiProperty({ example: "Ce lien d'invitation a expiré : demande-en un nouveau au capitaine." })
  message!: string;
}

export class IncompleteTeamsConflictDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({ example: "incomplete_teams" }) code!: string;
  @ApiProperty({ example: "Une équipe acceptée n'a pas assez de titulaires pour jouer : …" })
  message!: string;
  @ApiProperty({
    example: [
      { id: "clx0equipe00000000000003", name: "Équipe Fictive C", starters: 1, required: 2 },
    ],
  })
  teams!: Array<{ id: string; name: string; starters: number; required: number }>;
}
