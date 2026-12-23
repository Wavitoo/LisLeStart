/**
 * Contrat OpenAPI des notifications et des appareils (#46). Documentation seulement : les corps
 * sont validés par zod (notifications.schemas.ts).
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const TYPES = [
  "MATCH_CALLED",
  "MATCH_CALL_CANCELLED",
  "MATCH_RESCHEDULED",
  "MATCH_RESCHEDULED_DIGEST",
  "PICKEM_CANCELLED",
  "PICKEM_RESOLVED",
] as const;

export class NotificationDto {
  @ApiProperty({ example: "clxnotif1" }) id!: string;
  @ApiProperty({ enum: TYPES, example: "MATCH_CALLED" }) type!: string;
  @ApiProperty({ example: "Ton match est appelé" }) title!: string;
  @ApiProperty({
    example:
      "Match contre Équipe Exemple (Table 3) : présente-toi maintenant (prévu sam. 23 janv. à 14:30).",
  })
  body!: string;
  @ApiProperty({
    type: Object,
    description:
      "Charge utile structurée selon le type : identifiants (matchId, tournamentId), adversaire, " +
      "horaires ISO 8601 (UTC) et libellés formatés dans le fuseau du tournoi, poste. Voir " +
      "docs/notifications.md.",
    example: {
      matchId: "clxmatch1",
      tournamentId: "clxtournoi1",
      opponent: "Équipe Exemple",
      scheduledAt: "2027-01-23T13:30:00.000Z",
      scheduledLabel: "sam. 23 janv. à 14:30",
      stationName: "Table 3",
      reminder: false,
      callCount: 1,
    },
  })
  payload!: object;
  @ApiProperty({ example: "2027-01-23T13:25:00.000Z" }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, example: null }) readAt!: string | null;
}

export class InboxPageDto {
  @ApiProperty({ type: [NotificationDto] }) items!: NotificationDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: "À passer en `cursor` pour la page suivante ; null à la fin.",
    example: "clxnotif1",
  })
  nextCursor!: string | null;
  @ApiProperty({ example: 3 }) unreadCount!: number;
}

export class UnreadCountDto {
  @ApiProperty({ example: 3 }) unreadCount!: number;
}

export class MarkReadDto {
  @ApiPropertyOptional({
    type: [String],
    maxItems: 100,
    description: "Notifications à marquer comme lues (les siennes seulement). Exclusif de all.",
    example: ["clxnotif1", "clxnotif2"],
  })
  ids?: string[];
  @ApiPropertyOptional({ enum: [true], description: "Tout marquer comme lu. Exclusif de ids." })
  all?: true;
}

export class MarkReadResponseDto {
  @ApiProperty({ description: "Notifications passées à « lue » par cet appel.", example: 2 })
  updated!: number;
  @ApiProperty({ example: 1 }) unreadCount!: number;
}

export class RegisterDeviceDto {
  @ApiProperty({
    minLength: 16,
    maxLength: 255,
    description:
      "Jeton de notification de l'appareil (donnée personnelle : jamais renvoyé, journalisé ni " +
      "audité). Un jeton déjà connu est rattaché à l'utilisateur connecté.",
    example: "ExponentPushToken[jeton-fictif-de-documentation]",
  })
  token!: string;
  @ApiProperty({ enum: ["android"], example: "android" }) platform!: "android";
}

export class DeviceDto {
  @ApiProperty({ example: "clxappareil1" }) id!: string;
  @ApiProperty({ enum: ["android"] }) platform!: "android";
  @ApiProperty({ example: "2027-01-20T09:00:00.000Z" }) createdAt!: string;
  @ApiProperty({ example: "2027-01-23T08:00:00.000Z" }) lastSeenAt!: string;
}

export class NotificationSocketEventDto {
  @ApiProperty({ type: NotificationDto }) notification!: NotificationDto;
  @ApiProperty({ example: 4 }) unreadCount!: number;
}
