import { Injectable } from "@nestjs/common";
import type { RegistrationStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  toStoredRegistration,
  type CheckInSettings,
  type StoredRegistration,
} from "../registrations/registrations.repository";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";
import { PrismaTeamsTransaction, type TeamsTransaction } from "../teams/teams.repository";

/**
 * Opérations d'une transaction de check-in (#32) : celles des équipes (#31) et des inscriptions
 * (#30), plus le réglage de la plage et la lecture des inscriptions par statut. Tout est annulé
 * si une étape échoue.
 */
export interface CheckInTransaction extends TeamsTransaction {
  /** null : plage supprimée (le délai de grâce garde sa dernière valeur, sans effet). */
  setCheckInSettings(tournamentId: string, settings: CheckInSettings | null): Promise<void>;
  /** Inscriptions de ces statuts, dans l'ordre (createdAt, id). */
  registrationsWithStatus(
    tournamentId: string,
    statuses: readonly RegistrationStatusName[],
  ): Promise<StoredRegistration[]>;
  /** Équipes importées par fichier (#47) : sans inscription, check-in par l'administrateur. */
  importedTeams(tournamentId: string): Promise<ImportedTeamCheckIn[]>;
  setImportedCheckIn(teamId: string, checkedIn: boolean): Promise<void>;
}

/** Équipe importée par fichier (#47), vue par le check-in. */
export interface ImportedTeamCheckIn {
  id: string;
  name: string;
  checkedIn: boolean;
}

/** Accès du check-in ; remplacé par un faux en mémoire dans les tests. */
export abstract class CheckInRepository {
  abstract transaction<T>(fn: (tx: CheckInTransaction) => Promise<T>): Promise<T>;
  /**
   * Tournois internes, non générés, avec une plage de check-in, qui peuvent encore demander un
   * traitement (début à venir, ou inscription acceptée sans check-in) : reprise au démarrage.
   */
  abstract resumable(now: Date): Promise<string[]>;
}

const toDbStatus = (status: RegistrationStatusName) => status.toUpperCase() as RegistrationStatus;

/** Transaction Prisma interactive. Exportée pour les tests du dépôt. */
export class PrismaCheckInTransaction extends PrismaTeamsTransaction implements CheckInTransaction {
  async setCheckInSettings(tournamentId: string, settings: CheckInSettings | null): Promise<void> {
    await this.db.tournament.update({
      where: { id: tournamentId },
      data: settings
        ? {
            checkInOpensAt: settings.opensAt,
            checkInClosesAt: settings.closesAt,
            replacementGraceMinutes: settings.graceMinutes,
          }
        : { checkInOpensAt: null, checkInClosesAt: null },
    });
  }

  async registrationsWithStatus(
    tournamentId: string,
    statuses: readonly RegistrationStatusName[],
  ): Promise<StoredRegistration[]> {
    const rows = await this.db.registration.findMany({
      where: { tournamentId, status: { in: statuses.map(toDbStatus) } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toStoredRegistration);
  }

  importedTeams(tournamentId: string): Promise<ImportedTeamCheckIn[]> {
    return this.db.team.findMany({
      where: { tournamentId, origin: "IMPORT" },
      select: { id: true, name: true, checkedIn: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async setImportedCheckIn(teamId: string, checkedIn: boolean): Promise<void> {
    await this.db.team.updateMany({ where: { id: teamId, origin: "IMPORT" }, data: { checkedIn } });
  }
}

@Injectable()
export class PrismaCheckInRepository extends CheckInRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: CheckInTransaction) => Promise<T>): Promise<T> {
    // Même délai que les inscriptions : les écritures d'un tournoi attendent derrière son verrou
    return this.prisma.$transaction((db) => fn(new PrismaCheckInTransaction(db)), {
      maxWait: 10_000,
      timeout: 15_000,
    });
  }

  async resumable(now: Date): Promise<string[]> {
    const rows = await this.prisma.tournament.findMany({
      where: {
        checkInClosesAt: { not: null },
        source: "INTERNAL",
        readOnly: false,
        stages: { none: { matches: { some: {} } } },
        OR: [
          { startsAt: { gt: now } },
          { registrations: { some: { status: "ACCEPTED", checkedInAt: null } } },
        ],
      },
      select: { id: true },
      orderBy: { checkInClosesAt: "asc" },
      take: 500,
    });
    return rows.map((row) => row.id);
  }
}
