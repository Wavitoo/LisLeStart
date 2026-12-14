import { Global, Injectable, Module } from "@nestjs/common";

/**
 * Horloge du serveur, seule référence pour le verrouillage des pronostics. Injectée pour que les
 * tests fixent l'heure au milliseconde près, sans attente réelle. Une heure envoyée par un
 * client n'est jamais utilisée.
 */
export abstract class Clock {
  abstract now(): Date;
}

@Injectable()
export class SystemClock extends Clock {
  now(): Date {
    return new Date();
  }
}

@Global()
@Module({
  providers: [{ provide: Clock, useClass: SystemClock }],
  exports: [Clock],
})
export class ClockModule {}
