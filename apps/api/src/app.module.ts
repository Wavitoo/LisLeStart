import { Global, Inject, Injectable, Module, type ExecutionContext } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { AccessGuard } from "./auth/access";
import { AdminModule } from "./admin/admin.module";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { BadgesModule } from "./badges/badges.module";
import { CheckInModule } from "./check-in/check-in.module";
import { ClockModule } from "./common/clock";
import { ConnectorRegistryModule, ConnectorsModule } from "./connectors/connectors.module";
import { DisputesInfraModule, DisputesModule } from "./disputes/disputes.module";
import { webClientIp } from "./common/client-ip";
import { APP_CONFIG, loadConfig, type AppConfig } from "./config";
import { ForfeitsModule } from "./forfeits/forfeits.module";
import { GamesModule } from "./games/games.module";
import { GroupsModule } from "./groups/groups.module";
import { HealthController } from "./health/health.controller";
import { ImportsModule } from "./imports/imports.module";
import { MatchesModule } from "./matches/matches.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { QualificationModule } from "./qualification/qualification.module";
import { PickemModule } from "./pickem/pickem.module";
import { PredictionsModule } from "./predictions/predictions.module";
import { PrismaModule } from "./prisma/prisma.service";
import { RealtimeModule } from "./realtime/realtime.module";
import { RegistrationsModule } from "./registrations/registrations.module";
import { ScheduleModule } from "./schedule/schedule.module";
import { SyncInfraModule } from "./sync/sync-infra.module";
import { SyncModule } from "./sync/sync.module";
import { TeamsModule } from "./teams/teams.module";
import { TournamentsModule } from "./tournaments/tournaments.module";

/** Les gardes globales s'appliquent aussi à Socket.IO, où il n'y a ni IP ni en-têtes HTTP. */
@Injectable()
export class HttpThrottlerGuard extends ThrottlerGuard {
  @Inject(APP_CONFIG) private readonly config!: AppConfig;

  protected override async shouldSkip(context: ExecutionContext): Promise<boolean> {
    return context.getType() !== "http";
  }

  /** Visiteur du web relayé par le serveur Next (secret partagé), sinon IP de la requête. */
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const relayed = webClientIp(
      req.headers as Record<string, string | string[] | undefined>,
      this.config.webProxySecret,
    );
    return super.getTracker(relayed ? { ...req, ip: relayed } : req);
  }
}

@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }],
  exports: [APP_CONFIG],
})
class ConfigModule {}

@Module({
  imports: [
    ConfigModule,
    ClockModule,
    // Limite générale par IP ; les routes sensibles (connexion, inscription) ont la leur
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuthModule,
    AuditModule,
    RealtimeModule,
    GamesModule,
    BadgesModule,
    PredictionsModule,
    PickemModule,
    GroupsModule,
    TournamentsModule,
    AdminModule,
    RegistrationsModule,
    TeamsModule,
    CheckInModule,
    DisputesInfraModule,
    MatchesModule,
    ForfeitsModule,
    DisputesModule,
    QualificationModule,
    SyncInfraModule,
    ConnectorRegistryModule,
    ConnectorsModule,
    SyncModule,
    NotificationsModule,
    ScheduleModule,
    ImportsModule,
  ],
  controllers: [HealthController],
  providers: [
    // Ordre voulu : limitation de débit, puis authentification et rôles
    { provide: APP_GUARD, useClass: HttpThrottlerGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
export class AppModule {}
