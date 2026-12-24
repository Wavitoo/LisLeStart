import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { FIELD_TYPES } from "../registration-fields";
import { REGISTRATION_LIMITS as L } from "../registration.limits";
import { REGISTRATION_STATES } from "../registrations.rules";
import { REGISTRATION_MODES, REGISTRATION_STATUSES } from "../registrations.schemas";

/**
 * Classes de documentation OpenAPI des inscriptions (#30). Les corps sont validés par zod
 * (registrations.schemas.ts, registration-fields.ts) : ces classes ne servent qu'au contrat.
 */

export class RegistrationSettingsDto {
  @ApiProperty({
    enum: REGISTRATION_MODES,
    example: "open",
    description:
      "open : acceptée tant qu'il reste une place, puis liste d'attente ; validation : un " +
      "administrateur décide (obligatoire pour un tournoi sur invitation) ; closed : aucune demande.",
  })
  mode!: string;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    example: "2027-01-02T09:00:00+01:00",
    description: "Ouverture (incluse, horloge du serveur) ; absente ou null = dès maintenant.",
  })
  opensAt?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    example: "2027-01-20T18:00:00+01:00",
    description:
      "Fermeture (exclue) ; au plus tard au début du tournoi. Absente ou null = jusqu'à la " +
      "génération des matchs.",
  })
  closesAt?: string | null;

  @ApiPropertyOptional({
    example: 32,
    minimum: 2,
    description:
      "Nombre de places (facultatif, inchangé si absent). Plus de places : les premières " +
      "personnes en attente sont promues tout de suite. Moins de places que d'acceptés : 409.",
  })
  capacity?: number;
}

export class RegistrationSummaryDto {
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({ enum: REGISTRATION_MODES, example: "open" }) mode!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) opensAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) closesAt!: string | null;
  @ApiProperty({ enum: ["solo", "team"], example: "solo" }) participantMode!: string;
  @ApiProperty({
    enum: REGISTRATION_STATES,
    example: "full",
    description:
      "closed (fermées ou tournoi importé), not_yet_open, open, full (complet : nouvelles " +
      "demandes en liste d'attente), ended, frozen (matchs générés).",
  })
  state!: string;
  @ApiProperty({ example: 16 }) capacity!: number;
  @ApiProperty({ example: 16 }) accepted!: number;
  @ApiProperty({ example: 0 }) available!: number;
  @ApiProperty({ example: 3 }) waitlisted!: number;
  @ApiProperty({ example: 0, description: "Demandes en attente de validation." }) pending!: number;
}

export class FieldChoiceDto {
  @ApiProperty({ example: "milieu" }) key!: string;
  @ApiProperty({ example: "Milieu de terrain" }) label!: string;
}

export class RegistrationFieldInputDto {
  @ApiProperty({
    example: "poste",
    pattern: L.keyPattern.source,
    description:
      "Clé stable : jamais modifiée ; un champ retiré après des inscriptions est archivé.",
  })
  key!: string;
  @ApiProperty({ example: "Poste préféré", maxLength: L.maxLabel }) label!: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: L.maxHelpText })
  helpText?: string | null;
  @ApiProperty({ enum: FIELD_TYPES, example: "single_choice" }) type!: string;
  @ApiPropertyOptional({ example: true, default: false }) required?: boolean;
  @ApiPropertyOptional({
    type: [FieldChoiceDto],
    nullable: true,
    description: `Choix unique ou multiples : ${L.minChoices} à ${L.maxChoices} choix.`,
  })
  choices?: FieldChoiceDto[] | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      "Longueur minimale (textes, lien), valeur minimale (nombre entier) ou nombre minimal de " +
      "cases (choix multiples).",
  })
  min?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: `Maximum, mêmes unités. Textes : ${L.maxShortText} (court), ${L.maxLongText} (long), lien ${L.maxUrl}.`,
  })
  max?: number | null;
}

export class RegistrationFieldsDto {
  @ApiProperty({
    type: [RegistrationFieldInputDto],
    maxItems: L.maxFields,
    example: [
      {
        key: "poste",
        label: "Poste préféré",
        type: "single_choice",
        required: true,
        choices: [
          { key: "attaque", label: "Attaque" },
          { key: "defense", label: "Défense" },
        ],
      },
      { key: "commentaire", label: "Un mot pour l'organisation", type: "long_text", max: 500 },
    ],
  })
  fields!: RegistrationFieldInputDto[];
}

export class RegistrationFieldDto extends RegistrationFieldInputDto {
  @ApiProperty({ example: 1 }) order!: number;
}

export class AnswersDto {
  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    example: { poste: "attaque", commentaire: "Disponible à partir de 10 h." },
    description:
      "Clé du champ → réponse : texte, nombre entier, true/false, clé d'un choix ou liste de " +
      "clés. Champs inconnus refusés ; textes stockés en texte brut, nettoyés.",
  })
  answers?: Record<string, unknown>;
}

export class RejectDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: L.maxReason,
    example: "Tournoi réservé aux membres du club.",
    description: "Motif visible de l'administrateur et de la personne concernée, jamais publié.",
  })
  reason?: string | null;
}

export class MyRegistrationDto {
  @ApiProperty({ example: "clx0inscription000000001" }) id!: string;
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({ enum: REGISTRATION_STATUSES, example: "waitlisted" }) status!: string;
  @ApiProperty({ type: "object", additionalProperties: true, example: { poste: "attaque" } })
  answers!: Record<string, unknown>;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 2,
    description: "Rang en liste d'attente (1 = prochaine place libérée) ; null hors attente.",
  })
  waitlistPosition!: number | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) decidedAt!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt!: string;
}

export class AdminRegistrationDto {
  @ApiProperty({ example: "clx0inscription000000001" }) id!: string;
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({ example: "clx0utilisateur000000001" }) userId!: string;
  @ApiProperty({ example: "Joueur Fictif 7" }) displayName!: string;
  @ApiProperty({ type: String, nullable: true, description: "Équipe solo créée à l'acceptation." })
  teamId!: string | null;
  @ApiProperty({ enum: REGISTRATION_STATUSES, example: "pending" }) status!: string;
  @ApiProperty({ type: "object", additionalProperties: true, example: { poste: "defense" } })
  answers!: Record<string, unknown>;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) waitlistedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) decidedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) decidedById!: string | null;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt!: string;
}

export class RegistrationPageDto {
  @ApiProperty({ type: [AdminRegistrationDto] }) items!: AdminRegistrationDto[];
  @ApiProperty({ type: String, nullable: true, example: null }) nextCursor!: string | null;
}

export class AcceptedParticipantDto {
  @ApiProperty({ example: "Joueur Fictif 7" }) displayName!: string;
}

export class AcceptedListDto {
  @ApiProperty({ example: "clx0tournoi0000000000001" }) tournamentId!: string;
  @ApiProperty({ type: [AcceptedParticipantDto] }) participants!: AcceptedParticipantDto[];
}

export class RegistrationConflictDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({
    enum: [
      "imported",
      "team_tournament",
      "frozen",
      "closed",
      "not_yet_open",
      "ended",
      "rejected",
      "cancelled",
      "not_active",
      "invite_only",
      "capacity_below_accepted",
      "capacity_below_qualifiers",
      "fields_locked",
      "no_show",
      "not_pending",
      "not_reopenable",
      "full",
      "places_available",
    ],
    example: "closed",
  })
  code!: string;
  @ApiProperty({ example: "Les inscriptions à ce tournoi sont fermées." }) message!: string;
  @ApiPropertyOptional({
    description: "Détail par champ (fields_locked).",
    example: [{ field: "fields.2.required", message: "…" }],
  })
  errors?: Array<{ field: string; message: string }>;
  @ApiPropertyOptional({
    description: "team_tournament (#31) : l'alternative, créer une équipe.",
    example: {
      action: "create_team",
      method: "POST",
      path: "/tournaments/clx0tournoi0000000000001/teams",
      message:
        "Crée une équipe (tu en deviens capitaine), ou rejoins-en une par un lien d'invitation.",
    },
  })
  alternative?: { action: string; method: string; path: string; message: string };
}

export class RegistrationSettingsViewDto {
  @ApiProperty({ enum: REGISTRATION_MODES, example: "closed" }) mode!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) opensAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) closesAt!: string | null;
}
