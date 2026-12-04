import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { TournamentsController, TournamentTemplatesController } from "./tournaments.controller";
import { PrismaTournamentsRepository, TournamentsRepository } from "./tournaments.repository";
import { TournamentsService } from "./tournaments.service";

@Module({
  imports: [GamesModule],
  controllers: [TournamentsController, TournamentTemplatesController],
  providers: [
    TournamentsService,
    { provide: TournamentsRepository, useClass: PrismaTournamentsRepository },
  ],
})
export class TournamentsModule {}
