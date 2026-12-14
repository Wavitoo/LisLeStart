import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class SyncSettingsDto {
  @ApiProperty({ example: true, description: "true : activer ; false : arrêter." })
  enabled!: boolean;
  @ApiPropertyOptional({
    example: false,
    description:
      "Ignorer la fenêtre de synchronisation (dates de la source fausses). Arrêt automatique " +
      "conservé quand tous les matchs sont terminés.",
  })
  forceWindow?: boolean;
  @ApiPropertyOptional({
    example: 300,
    minimum: 30,
    maximum: 900,
    description:
      "Intervalle de base hors matchs en cours, en secondes (bornes : SYNC_INTERVAL_MIN_SECONDS " +
      "et SYNC_INTERVAL_MAX_SECONDS). En direct, l'intervalle court s'applique.",
  })
  intervalSeconds?: number;
}

class SyncWindowDto {
  @ApiProperty({ format: "date-time" }) opensAt!: string;
  @ApiProperty({ format: "date-time" }) closesAt!: string;
  @ApiProperty({ format: "date-time" }) hardStopAt!: string;
}

class SyncErrorInfoDto {
  @ApiProperty({
    example: "rate_limited",
    enum: [
      "rate_limited",
      "server",
      "timeout",
      "network",
      "token_rejected",
      "schema_changed",
      "source_not_found",
      "too_large",
      "not_configured",
      "scheduler_unavailable",
      "internal",
    ],
  })
  code!: string;
  @ApiProperty({ description: "Message en français, écrit par la plateforme (jamais recopié)." })
  message!: string;
}

class SyncRequestsDto {
  @ApiProperty({ description: "Requêtes envoyées par la dernière passe (essais compris)." })
  lastRun!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ example: 40 }) syncBudgetPerMinute!: number;
  @ApiProperty({ example: 20 }) adminReservedPerMinute!: number;
  @ApiProperty({ example: 3.3, description: "Estimation pour ce tournoi pendant le direct." })
  estimatedPerMinute!: number;
}

class SyncCacheDto {
  @ApiProperty() hitsLastRun!: number;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) staleServedAt!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: "Âge de la copie périmée servie." })
  staleAgeSeconds!: number | null;
}

class SyncWarningDto {
  @ApiProperty({ example: "set_removed" }) code!: string;
  @ApiProperty({ description: "Sans pseudo ni donnée personnelle." }) message!: string;
  @ApiProperty({ format: "date-time" }) at!: string;
}

export class SyncStatusDto {
  @ApiProperty() tournamentId!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() forceWindow!: boolean;
  @ApiProperty({
    enum: ["inactive", "running", "waiting_retry", "paused", "token_rejected", "finished"],
  })
  status!: string;
  @ApiProperty({ enum: ["available", "unavailable"], description: "Redis et BullMQ joignables." })
  scheduler!: string;
  @ApiProperty({ enum: ["closed", "open", "half_open"], description: "Disjoncteur." })
  circuit!: string;
  @ApiProperty() intervalSeconds!: number;
  @ApiProperty() baseIntervalSeconds!: number;
  @ApiProperty({ type: SyncWindowDto }) window!: SyncWindowDto;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) lastAttemptAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) lastSuccessAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) lastFullPassAt!:
    string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) nextRunAt!: string | null;
  @ApiProperty() consecutiveFailures!: number;
  @ApiProperty({ type: SyncErrorInfoDto, nullable: true }) lastError!: SyncErrorInfoDto | null;
  @ApiProperty({ type: SyncRequestsDto }) requests!: SyncRequestsDto;
  @ApiProperty({ type: SyncCacheDto }) cache!: SyncCacheDto;
  @ApiProperty({ type: [SyncWarningDto] }) warnings!: SyncWarningDto[];
  @ApiProperty({ example: "startgg" }) source!: string;
  @ApiProperty({ type: String, nullable: true }) sourceUrl!: string | null;
  @ApiProperty({ example: "Données provenant de start.gg" }) attribution!: string;
}

export class SyncConflictDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({
    enum: [
      "not_imported",
      "source_unknown",
      "finished",
      "sync_disabled",
      "too_many_tournaments",
      "budget_exceeded",
      "tournament_too_large",
    ],
  })
  code!: string;
  @ApiProperty() message!: string;
}

export class SyncTooManyDto {
  @ApiProperty({ example: 429 }) statusCode!: number;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ example: 42 }) retryAfterSeconds?: number;
}
