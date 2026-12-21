import { Module } from "@nestjs/common";
import {
  BracketPredictionController,
  StagePredictionModeController,
} from "./bracket-predictions.controller";
import {
  BracketPredictionsRepository,
  PrismaBracketPredictionsRepository,
} from "./bracket-predictions.repository";
import { BracketPredictionsService } from "./bracket-predictions.service";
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
import { PredictionFeedController, PredictionsController } from "./predictions.controller";
import { PredictionFeedService } from "./prediction-feed.service";
import { PredictionsRepository, PrismaPredictionsRepository } from "./predictions.repository";
import { PredictionsService } from "./predictions.service";

@Module({
  controllers: [
    PredictionsController,
    PredictionFeedController,
    MatchPredictionController,
    MyPredictionsController,
    StagePredictionLockController,
    StagePredictionModeController,
    BracketPredictionController,
  ],
  providers: [
    PredictionsService,
    PredictionFeedService,
    { provide: PredictionsRepository, useClass: PrismaPredictionsRepository },
    MatchPredictionsService,
    { provide: MatchPredictionsRepository, useClass: PrismaMatchPredictionsRepository },
    BracketPredictionsService,
    { provide: BracketPredictionsRepository, useClass: PrismaBracketPredictionsRepository },
  ],
})
export class PredictionsModule {}
