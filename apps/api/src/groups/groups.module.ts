import { Module } from "@nestjs/common";
import { GroupsController } from "./groups.controller";
import { GroupsRepository, PrismaGroupsRepository } from "./groups.repository";
import { GroupsService } from "./groups.service";

@Module({
  controllers: [GroupsController],
  providers: [GroupsService, { provide: GroupsRepository, useClass: PrismaGroupsRepository }],
})
export class GroupsModule {}
