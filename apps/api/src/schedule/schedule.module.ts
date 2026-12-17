import { Module } from "@nestjs/common";
import { MatchCallService } from "./match-call.service";
import {
  MatchScheduleController,
  StageScheduleController,
  TournamentScheduleController,
} from "./schedule.controller";
import { PrismaScheduleRepository, ScheduleRepository } from "./schedule.repository";
import { ScheduleService } from "./schedule.service";
import { ScheduleWriter } from "./schedule.writer";
import { StationsService } from "./stations.service";

/**
 * Planification, postes et appel des matchs (#46). AuditService, Clock, RealtimeService et
 * NotificationsService viennent des modules globaux.
 */
@Module({
  controllers: [StageScheduleController, MatchScheduleController, TournamentScheduleController],
  providers: [
    ScheduleWriter,
    ScheduleService,
    MatchCallService,
    StationsService,
    { provide: ScheduleRepository, useClass: PrismaScheduleRepository },
  ],
})
export class ScheduleModule {}
