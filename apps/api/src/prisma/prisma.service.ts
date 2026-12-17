import { Global, Inject, Injectable, Module, type OnModuleDestroy } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";

@Injectable()
export class PrismaService extends PrismaClient {}

/** Opérations refusées sur les modèles en ajout seul. */
const FORBIDDEN = new Set([
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
]);

/** Le refus d'une opération, pour un modèle en ajout seul. */
export class AppendOnlyError extends Error {
  constructor(model: string, operation: string) {
    super(`${model} est en ajout seul : ${operation} refusé.`);
    this.name = "AppendOnlyError";
  }
}

function assertAppendOnly(model: string, operation: string): void {
  if (FORBIDDEN.has(operation)) throw new AppendOnlyError(model, operation);
}

/**
 * L'historique des résultats (ADR 0005) et le journal d'audit sont en ajout seul : le client de
 * l'application refuse toute modification ou suppression de ces lignes, transactions comprises.
 * AuditLog a en plus un trigger PostgreSQL. Les suppressions en cascade faites par la base
 * (suppression d'un tournoi) ne passent pas par ce client et restent possibles.
 */
export const appendOnly = Prisma.defineExtension({
  name: "ajout-seul",
  query: {
    resultEvent: {
      $allOperations({ operation, args, query }) {
        assertAppendOnly("ResultEvent", operation);
        return query(args);
      },
    },
    auditLog: {
      $allOperations({ operation, args, query }) {
        assertAppendOnly("AuditLog", operation);
        return query(args);
      },
    },
    // Événements d'équipe (#45) : disqualifications et retards, même règle que ResultEvent
    competitionEvent: {
      $allOperations({ operation, args, query }) {
        assertAppendOnly("CompetitionEvent", operation);
        return query(args);
      },
    },
  },
});

/** Client de l'application : PrismaService avec la protection d'ajout seul. */
export function createPrismaService(options?: Prisma.PrismaClientOptions): PrismaService {
  return new PrismaService(options).$extends(appendOnly) as unknown as PrismaService;
}

/** Client Prisma partagé par tous les modules. */
@Global()
@Module({
  providers: [{ provide: PrismaService, useFactory: () => createPrismaService() }],
  exports: [PrismaService],
})
export class PrismaModule implements OnModuleDestroy {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async onModuleDestroy(): Promise<void> {
    // Dans les tests de bout en bout, PrismaService est remplacé par un faux sans connexion
    if (typeof this.prisma.$disconnect === "function") await this.prisma.$disconnect();
  }
}
