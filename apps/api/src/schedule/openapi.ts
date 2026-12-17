/**
 * Réponses OpenAPI communes de la planification, des postes, de l'appel et des notifications
 * (#46) : une réponse par code, avec un exemple de corps.
 */
import { applyDecorators } from "@nestjs/common";
import { ApiProperty, ApiPropertyOptional, ApiResponse } from "@nestjs/swagger";

export class ScheduleErrorDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiPropertyOptional({ example: "schedule_conflicts" }) code?: string;
  @ApiProperty({ example: "Conflits de planification : confirme avec confirmConflicts: true." })
  message!: string;
  @ApiPropertyOptional({ type: Object, description: "Détail selon le code (conflits, délai…)." })
  details?: object;
}

const ERRORS: Record<number, { description: string; example: object }> = {
  400: {
    description: "Corps ou paramètre invalide : une erreur par champ (errors[]).",
    example: {
      statusCode: 400,
      message: "Certains champs sont invalides.",
      errors: [{ field: "scheduledAt", message: "L'horaire ne peut pas être dans le passé." }],
    },
  },
  401: {
    description: "Pas de session valide.",
    example: { statusCode: 401, message: "Connecte-toi pour continuer." },
  },
  403: {
    description: "Réservé aux administrateurs.",
    example: { statusCode: 403, message: "Tu n'as pas les droits pour cette action." },
  },
  404: {
    description:
      "Introuvable (un tournoi privé est introuvable pour qui n'est pas administrateur).",
    example: { statusCode: 404, message: "Match introuvable." },
  },
  409: {
    description:
      "État incompatible (code) : imported (tournoi importé, lecture seule), online (postes " +
      "d'un tournoi en ligne), match_started, match_finished, participants_unknown, " +
      "not_called, station_in_use, station_inactive, station_name_taken, too_many_stations, " +
      "schedule_conflicts (conflits bloquants : renvoyer avec confirmConflicts: true), " +
      "concurrent_write.",
    example: {
      statusCode: 409,
      code: "schedule_conflicts",
      message:
        "1 conflit bloquant (poste déjà occupé, équipe déjà en match) : renvoie la requête avec " +
        "confirmConflicts: true pour l'accepter.",
      details: {
        conflicts: [
          {
            code: "STATION_OVERLAP",
            severity: "error",
            matchIds: ["clxmatch1", "clxmatch2"],
            stationId: "clxposte1",
            message: "Le poste est déjà occupé par un autre match sur ce créneau.",
          },
        ],
      },
    },
  },
  429: {
    description:
      "Trop de requêtes : limitation de débit de la route, ou rappel d'un match avant le délai " +
      "minimal (code recall_too_soon, retryAfterSeconds).",
    example: {
      statusCode: 429,
      code: "recall_too_soon",
      message: "Ce match a été appelé il y a moins de 5 minutes : réessaie dans 180 secondes.",
      details: { retryAfterSeconds: 180 },
    },
  },
};

export const ApiScheduleErrors = (...codes: (keyof typeof ERRORS)[]) =>
  applyDecorators(
    ...codes.map((status) => ApiResponse({ status, type: ScheduleErrorDto, ...ERRORS[status]! })),
  );
