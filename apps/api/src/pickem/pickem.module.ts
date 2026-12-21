import { Module } from "@nestjs/common";
import { AdminPickemController, PickemController } from "./pickem.controller";
import { PickemService } from "./pickem.service";

/** Pick'em : questions, réponses, constructeur. La résolution vit dans le recalcul (pickem.data). */
@Module({
  controllers: [PickemController, AdminPickemController],
  providers: [PickemService],
})
export class PickemModule {}
