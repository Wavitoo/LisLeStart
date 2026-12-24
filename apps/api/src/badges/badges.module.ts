import { Module } from "@nestjs/common";
import { GroupsModule } from "../groups/groups.module";
import { BadgesController } from "./badges.controller";
import { BadgesRepository, PrismaBadgesRepository } from "./badges.repository";
import { BadgesService } from "./badges.service";

@Module({
  imports: [GroupsModule],
  controllers: [BadgesController],
  providers: [BadgesService, { provide: BadgesRepository, useClass: PrismaBadgesRepository }],
})
export class BadgesModule {}
