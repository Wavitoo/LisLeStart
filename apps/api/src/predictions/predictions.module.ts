import { Module } from "@nestjs/common";
import { PredictionsController } from "./predictions.controller";
import { PredictionsRepository, PrismaPredictionsRepository } from "./predictions.repository";
import { PredictionsService } from "./predictions.service";

@Module({
  controllers: [PredictionsController],
  providers: [
    PredictionsService,
    { provide: PredictionsRepository, useClass: PrismaPredictionsRepository },
  ],
})
export class PredictionsModule {}
