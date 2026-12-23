import { Module } from "@nestjs/common";
import { QualificationModule } from "../qualification/qualification.module";
import { TournamentsModule } from "../tournaments/tournaments.module";
import { AdminController } from "./admin.controller";
import { AdminService } from "./admin.service";

/** Lectures agrégées du back-office (PrismaService, Clock et connecteurs : modules globaux). */
@Module({
  imports: [TournamentsModule, QualificationModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
