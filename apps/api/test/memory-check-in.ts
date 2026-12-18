import type { CheckInTransaction } from "../src/check-in/check-in.repository";
import { CheckInRepository } from "../src/check-in/check-in.repository";
import type { CheckInSettings } from "../src/registrations/registrations.repository";
import type { RegistrationStatusName } from "../src/registrations/registrations.schemas";
import type { State } from "./memory-registrations";
import { MemoryTeamsRepository, MemoryTeamsTransaction, type TeamsState } from "./memory-teams";

/**
 * Check-in (#32) en mémoire, au-dessus des équipes (#31) et des inscriptions (#30) : un seul
 * état partagé, mêmes transactions sérialisées sur une copie (ROLLBACK en cas d'erreur). Le même
 * objet sert de RegistrationsRepository, TeamsRepository et CheckInRepository.
 */
export class MemoryCheckInRepository extends MemoryTeamsRepository {
  /** Vue CheckInRepository du même état (le dépôt ne peut hériter de deux classes abstraites). */
  readonly checkIn: CheckInRepository;

  constructor() {
    super();
    const transaction = <T>(fn: (tx: CheckInTransaction) => Promise<T>): Promise<T> =>
      this.transaction(fn as never);
    const resumable = async (now: Date) => this.resumable(now);
    this.checkIn = new (class extends CheckInRepository {
      transaction<T>(fn: (tx: CheckInTransaction) => Promise<T>): Promise<T> {
        return transaction(fn);
      }
      resumable(now: Date): Promise<string[]> {
        return resumable(now);
      }
    })();
  }

  /** Comme la requête Prisma : plage, interne, non généré, et début à venir ou ACCEPTED sans check-in. */
  resumable(now: Date): string[] {
    return Object.values(this.state.tournaments)
      .filter(
        (t) =>
          t.checkIn &&
          t.source === "internal" &&
          !t.readOnly &&
          !this.state.generated.includes(t.id) &&
          (t.startsAt.getTime() > now.getTime() ||
            this.state.registrations.some(
              (r) => r.tournamentId === t.id && r.status === "accepted" && !r.checkedInAt,
            )),
      )
      .map((t) => t.id);
  }

  protected override newTransaction(draft: State) {
    return new MemoryCheckInTransaction(draft as TeamsState, this.names, this);
  }
}

class MemoryCheckInTransaction extends MemoryTeamsTransaction implements CheckInTransaction {
  async setCheckInSettings(tournamentId: string, settings: CheckInSettings | null) {
    this.write("setCheckInSettings");
    const tournament = this.s.tournaments[tournamentId];
    if (tournament) tournament.checkIn = settings ? { ...settings } : null;
  }

  async registrationsWithStatus(tournamentId: string, statuses: readonly RegistrationStatusName[]) {
    return this.s.registrations
      .filter((r) => r.tournamentId === tournamentId && statuses.includes(r.status))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .map((r) => ({ ...r }));
  }

  async importedTeams(tournamentId: string) {
    return this.s.teams
      .filter((t) => t.tournamentId === tournamentId && t.origin === "import")
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((t) => ({ id: t.id, name: t.name, checkedIn: t.checkedIn === true }));
  }

  async setImportedCheckIn(teamId: string, checkedIn: boolean) {
    this.write("setImportedCheckIn");
    const team = this.s.teams.find((t) => t.id === teamId && t.origin === "import");
    if (team) team.checkedIn = checkedIn;
  }
}
