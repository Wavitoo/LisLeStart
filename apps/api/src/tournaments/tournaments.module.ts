import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { PublicTournamentsController } from "./public-tournaments.controller";
import { PublicTournamentsService } from "./public-tournaments.service";
import { TournamentsController, TournamentTemplatesController } from "./tournaments.controller";
import { PrismaTournamentsRepository, TournamentsRepository } from "./tournaments.repository";
import { TournamentsService } from "./tournaments.service";

@Module({
  imports: [GamesModule],
  controllers: [TournamentsController, TournamentTemplatesController, PublicTournamentsController],
  providers: [
    TournamentsService,
    PublicTournamentsService,
    { provide: TournamentsRepository, useClass: PrismaTournamentsRepository },
  ],
})
export class TournamentsModule {}
