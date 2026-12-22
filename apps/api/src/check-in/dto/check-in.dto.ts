import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { REGISTRATION_STATUSES } from "../../registrations/registrations.schemas";
import { CHECK_IN_LIMITS as L } from "../check-in.limits";
import { CHECK_IN_STATES } from "../check-in.rules";

/**
 * Classes de documentation OpenAPI du check-in (#32). Les corps sont validés par zod
 * (check-in.schemas.ts) : ces classes ne servent qu'au contrat.
 */

const TOURNAMENT = "clx0tournoi0000000000001";
const TEAM = "clx0equipe00000000000001";
const REGISTRATION = "clx0inscription000000001";

export class CheckInSettingsDto {
  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2027-01-23T08:00:00+01:00",
    description: "Ouverture du check-in (incluse, horloge du serveur).",
  })
  opensAt!: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    example: "2027-01-23T09:30:00+01:00",
    description:
      "Fermeture (exclue) : après l'ouverture, au plus tard au début du tournoi, et à venir. À " +
      "cet instant, les inscrits sans check-in deviennent absents (NO_SHOW).",
  })
  closesAt!: string;

  @ApiPropertyOptional({
    example: L.defaultGraceMinutes,
    minimum: L.minGraceMinutes,
    maximum: L.maxGraceMinutes,
    default: L.defaultGraceMinutes,
    description:
      "Délai (minutes) laissé à un remplaçant promu après la fermeture pour faire son check-in : " +
      "échéance = min(promotion + délai, début du tournoi).",
  })
  graceMinutes?: number;
}

export class CheckInWindowDto {
  @ApiProperty({ type: String, format: "date-time", example: "2027-01-23T07:00:00.000Z" })
  opensAt!: string;
  @ApiProperty({ type: String, format: "date-time", example: "2027-01-23T08:30:00.000Z" })
  closesAt!: string;
  @ApiProperty({ example: 10 }) graceMinutes!: number;
}

export class CheckInPublicDto {
  @ApiProperty({ example: TOURNAMENT }) tournamentId!: string;
  @ApiProperty({
    enum: CHECK_IN_STATES,
    example: "open",
    description:
      "not_configured : pas de check-in ; not_yet_open : avant l'ouverture ; open : ouverture ≤ " +
      "maintenant < fermeture ; closed : après la fermeture (remplaçants éventuels jusqu'au début).",
  })
  state!: string;
  @ApiProperty({ type: CheckInWindowDto, nullable: true }) window!: CheckInWindowDto | null;
  @ApiProperty({ type: String, format: "date-time", example: "2027-01-23T09:00:00.000Z" })
  startsAt!: string;
  @ApiProperty({ example: 8, description: "Équipes (ou joueurs) acceptés, attendus." })
  expected!: number;
  @ApiProperty({ example: 6, description: "Acceptés qui ont fait leur check-in." })
  checkedIn!: number;
  @ApiProperty({ example: 1, description: "Remplaçants promus dont l'échéance court encore." })
  pendingReplacements!: number;
  @ApiProperty({ example: 2, description: "Absents (NO_SHOW)." }) noShow!: number;
}

export class CheckInBlockerDto {
  @ApiProperty({
    enum: [
      "not_configured",
      "frozen",
      "not_captain",
      "not_accepted",
      "no_show",
      "not_yet_open",
      "deadline_passed",
      "roster_incomplete",
    ],
    example: "roster_incomplete",
  })
  code!: string;
  @ApiProperty({ example: "Il manque 1 titulaire pour faire le check-in." }) message!: string;
  @ApiPropertyOptional({ example: 1 }) missingStarters?: number;
  @ApiPropertyOptional({ example: [] }) issues?: Array<{ code: string; message: string }>;
}

export class MyCheckInDto {
  @ApiProperty({ example: TOURNAMENT }) tournamentId!: string;
  @ApiProperty({ enum: CHECK_IN_STATES, example: "closed" }) state!: string;
  @ApiProperty({ type: CheckInWindowDto, nullable: true }) window!: CheckInWindowDto | null;
  @ApiProperty({ example: REGISTRATION }) registrationId!: string;
  @ApiProperty({ example: TEAM, nullable: true }) teamId!: string | null;
  @ApiProperty({ enum: REGISTRATION_STATUSES, example: "accepted" }) status!: string;
  @ApiProperty({ example: false }) checkedIn!: boolean;
  @ApiProperty({ type: String, format: "date-time", nullable: true, example: null })
  checkedInAt!: string | null;
  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    example: "2027-01-23T08:40:00.000Z",
    description:
      "Mon échéance (fin exclue) : fermeture de la plage, ou échéance personnelle d'un " +
      "remplaçant promu. À afficher : il n'y a pas de notification.",
  })
  deadline!: string | null;
  @ApiProperty({ example: true, description: "Remplaçant promu après la fermeture." })
  isReplacement!: boolean;
  @ApiProperty({ example: true, description: "Solo, ou capitaine de l'équipe." })
  isCaptain!: boolean;
  @ApiProperty({ example: true }) canCheckIn!: boolean;
  @ApiProperty({ example: false }) canCancel!: boolean;
  @ApiProperty({ type: [CheckInBlockerDto], example: [] }) blockers!: CheckInBlockerDto[];
}

export class CheckInReportRowDto {
  @ApiProperty({
    example: REGISTRATION,
    nullable: true,
    description: "null : équipe importée par fichier (#47), sans inscription.",
  })
  registrationId!: string | null;
  @ApiProperty({ example: TEAM, nullable: true }) teamId!: string | null;
  @ApiProperty({ example: "Équipe Fictive", nullable: true }) teamName!: string | null;
  @ApiProperty({ example: ["Joueur Fictif 1", "Joueur Fictif 2"] }) members!: string[];
  @ApiProperty({ enum: REGISTRATION_STATUSES, example: "accepted" }) status!: string;
  @ApiProperty({
    enum: ["confirmed", "awaiting", "pending_replacement", "absent", "no_show", "replaced"],
    example: "pending_replacement",
    description:
      "confirmed : check-in fait ; awaiting : échéance à venir ; pending_replacement : " +
      "remplaçant promu, échéance personnelle à venir ; absent : échéance passée, pas encore " +
      "traitée ; no_show : absent ; replaced : absent dont la place est passée à replacedBy.",
  })
  state!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) checkedInAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) deadline!: string | null;
  @ApiProperty({ example: true }) isReplacement!: boolean;
  @ApiProperty({ example: true }) complete!: boolean;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) noShowAt!: string | null;
  @ApiProperty({ nullable: true, example: "clx0inscription000000007" }) replaces!: string | null;
  @ApiProperty({ nullable: true, example: null }) replacedBy!: string | null;
  @ApiPropertyOptional({
    enum: ["import"],
    description: "Présent seulement pour une équipe importée par fichier (#47).",
  })
  origin?: "import";
}

export class CheckInReportDto {
  @ApiProperty({ example: TOURNAMENT }) tournamentId!: string;
  @ApiProperty({ enum: CHECK_IN_STATES, example: "closed" }) state!: string;
  @ApiProperty({ type: CheckInWindowDto, nullable: true }) window!: CheckInWindowDto | null;
  @ApiProperty({ type: String, format: "date-time" }) startsAt!: string;
  @ApiProperty({ example: 8 }) capacity!: number;
  @ApiProperty({ example: 0 }) freePlaces!: number;
  @ApiProperty({ example: 2 }) waitlisted!: number;
  @ApiProperty({ type: [CheckInReportRowDto] }) rows!: CheckInReportRowDto[];
}

export class CheckInProcessDto {
  @ApiProperty({ example: TOURNAMENT }) tournamentId!: string;
  @ApiProperty({ type: String, format: "date-time" }) processedAt!: string;
  @ApiProperty({ example: true, description: "false : pas de check-in, importé ou généré." })
  applicable!: boolean;
  @ApiProperty({ example: 2 }) noShow!: number;
  @ApiProperty({ example: 1 }) promoted!: number;
  @ApiProperty({ example: 1, description: "Équipes en attente sautées car incomplètes." })
  skippedIncomplete!: number;
  @ApiProperty({ example: 1 }) freePlaces!: number;
  @ApiProperty({ example: 1 }) pendingReplacements!: number;
  @ApiProperty({ type: String, format: "date-time", nullable: true })
  nextDeadline!: string | null;
}

export class CheckInConflictDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({
    enum: [
      "imported",
      "frozen",
      "no_show",
      "check_in_not_configured",
      "check_in_not_open",
      "check_in_closed",
      "check_in_settings_locked",
      "check_in_closes_in_past",
      "check_in_pending",
      "not_accepted",
      "roster_incomplete",
      "no_free_place",
    ],
    example: "roster_incomplete",
  })
  code!: string;
  @ApiProperty({
    example: "L'équipe est incomplète : il manque 1 titulaire pour faire le check-in.",
  })
  message!: string;
  @ApiPropertyOptional({ enum: REGISTRATION_STATUSES, description: "not_accepted : le statut." })
  status?: string;
  @ApiPropertyOptional({ example: 1, description: "roster_incomplete." }) missingStarters?: number;
  @ApiPropertyOptional({
    description: "roster_incomplete : problèmes de composition.",
    example: [],
  })
  issues?: Array<{ code: string; message: string }>;
  @ApiPropertyOptional({
    description:
      "check_in_pending (génération) : inscriptions dont l'échéance court encore, et équipes " +
      "importées par fichier (#47) sans check-in (registrationId et deadline à null).",
    example: [
      {
        registrationId: REGISTRATION,
        teamId: TEAM,
        deadline: "2027-01-23T08:40:00.000Z",
        isReplacement: true,
      },
    ],
  })
  pending?: Array<{
    registrationId: string | null;
    teamId: string | null;
    deadline: string | null;
    isReplacement: boolean;
  }>;
}

export class GenerateMatchesDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "Tournoi avec check-in (#32) : true déclare absentes (NO_SHOW, sans promotion) les " +
      "inscriptions acceptées sans check-in dont l'échéance court encore ; sinon 409 check_in_pending.",
  })
  confirmExcludeUnchecked?: boolean;
}
