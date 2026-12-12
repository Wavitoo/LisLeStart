import { Module } from "@nestjs/common";
import { BadgesController } from "./badges.controller";
import { BadgesRepository, PrismaBadgesRepository } from "./badges.repository";
import { BadgesService } from "./badges.service";

@Module({
  controllers: [BadgesController],
  providers: [BadgesService, { provide: BadgesRepository, useClass: PrismaBadgesRepository }],
})
export class BadgesModule {}
