import { Module } from "@nestjs/common";
import { RegistrationsController } from "./registrations.controller";
import { PrismaRegistrationsRepository, RegistrationsRepository } from "./registrations.repository";
import { RegistrationsService } from "./registrations.service";

/** Inscriptions aux tournois internes (#30). AuditService et Clock viennent de modules globaux. */
@Module({
  controllers: [RegistrationsController],
  providers: [
    RegistrationsService,
    { provide: RegistrationsRepository, useClass: PrismaRegistrationsRepository },
  ],
  // Les équipes (#31) réutilisent les places, la liste d'attente et les promotions
  exports: [RegistrationsService],
})
export class RegistrationsModule {}
