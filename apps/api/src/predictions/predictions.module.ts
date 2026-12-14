import { Module } from "@nestjs/common";
import {
  MatchPredictionController,
  MyPredictionsController,
  StagePredictionLockController,
} from "./match-predictions.controller";
import {
  MatchPredictionsRepository,
  PrismaMatchPredictionsRepository,
} from "./match-predictions.repository";
import { MatchPredictionsService } from "./match-predictions.service";
import { PredictionsController } from "./predictions.controller";
import { PredictionsRepository, PrismaPredictionsRepository } from "./predictions.repository";
import { PredictionsService } from "./predictions.service";

@Module({
  controllers: [
    PredictionsController,
    MatchPredictionController,
    MyPredictionsController,
    StagePredictionLockController,
  ],
  providers: [
    PredictionsService,
    { provide: PredictionsRepository, useClass: PrismaPredictionsRepository },
    MatchPredictionsService,
    { provide: MatchPredictionsRepository, useClass: PrismaMatchPredictionsRepository },
  ],
})
export class PredictionsModule {}
