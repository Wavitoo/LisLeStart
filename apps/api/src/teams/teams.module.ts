import { Module } from "@nestjs/common";
import { RegistrationsModule } from "../registrations/registrations.module";
import { InvitationsController, TeamInvitationsController } from "./invitations.controller";
import { InvitationsService } from "./invitations.service";
import { TeamsController, TournamentTeamsController } from "./teams.controller";
import { PrismaTeamsRepository, TeamsRepository } from "./teams.repository";
import { TeamsService } from "./teams.service";

/** Équipes avec capitaine et invitations par lien (#31). AuditService et Clock sont globaux. */
@Module({
  imports: [RegistrationsModule],
  controllers: [
    TournamentTeamsController,
    TeamsController,
    TeamInvitationsController,
    InvitationsController,
  ],
  providers: [
    TeamsService,
    InvitationsService,
    { provide: TeamsRepository, useClass: PrismaTeamsRepository },
  ],
})
export class TeamsModule {}
