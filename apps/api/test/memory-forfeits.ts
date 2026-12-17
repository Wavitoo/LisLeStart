import type { Prisma } from "@prisma/client";
import { ForfeitsRepository, type ForfeitsTransaction } from "../src/forfeits/forfeits.repository";
import type { MatchesTransaction, StoredTeamEvent } from "../src/matches/matches.repository";
import type { MemoryMatchesRepository, Mutable } from "./memory-matches";
import type { MemoryPrisma } from "./support";

type AuditDraft = Parameters<MemoryPrisma["auditLog"]["create"]>[0];

/**
 * Forfaits et disqualifications (#45) en mémoire, sur les données de `MemoryMatchesRepository` :
 * même copie de travail (tout ou rien), même file d'attente, journal d'audit versé au COMMIT.
 * Les événements d'équipe sont en ajout seul : aucune méthode ne les modifie ni ne les supprime.
 */
export class MemoryForfeitsRepository extends ForfeitsRepository {
  /** Panne simulée après l'écriture de l'événement d'équipe (test d'atomicité). */
  failAfterTeamEvent = false;

  constructor(readonly base: MemoryMatchesRepository) {
    super();
  }

  transaction<T>(fn: (tx: ForfeitsTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const audit: AuditDraft[] = [];
      const matches = (
        this.base as unknown as { tx(state: Mutable, audit: AuditDraft[]): MatchesTransaction }
      ).tx(working, audit);
      const result = await fn(this.tx(working, matches));
      const flush = (
        this.base as unknown as { flushAudit(audit: AuditDraft[]): Promise<void> }
      ).flushAudit.bind(this.base);
      return { result, commit: () => flush(audit) };
    });
  }

  private tx(working: Mutable, matches: MatchesTransaction): ForfeitsTransaction {
    const base = this.base;
    return {
      db: matches.db as Prisma.TransactionClient,
      matches,
      stageIdOfMatch: async (matchId) =>
        working.matches.find((m) => m.id === matchId)?.stageId ?? null,
      tournament: async (id) => {
        const t = base.tournaments.get(id);
        return t ? { id: t.id, source: t.source, readOnly: t.readOnly } : null;
      },
      stagesOf: async (tournamentId) =>
        [...base.stages.values()]
          .filter((s) => s.tournamentId === tournamentId)
          .sort((a, b) => a.order - b.order)
          .map(({ id, order, format, settings }) =>
            structuredClone({ id, order, format, settings }),
          ),
      team: async (teamId) => {
        const t = base.teams.find((t) => t.id === teamId);
        return t ? { id: t.id, tournamentId: t.tournamentId } : null;
      },
      createTeamEvent: async (event) => {
        const row: StoredTeamEvent & { tournamentId: string } = {
          id: base.id("competition-event"),
          tournamentId: event.tournamentId,
          type: event.type,
          teamId: event.teamId,
          stageId: event.stageId,
          matchId: event.matchId,
          actorId: event.actorId,
          createdAt: new Date(event.createdAt),
          payload: structuredClone(event.payload),
        };
        (working.teamEvents ??= []).push(row);
        if (this.failAfterTeamEvent) throw new Error("Panne simulée après l'événement d'équipe.");
        const stored: Partial<typeof row> = structuredClone(row);
        delete stored.tournamentId;
        return stored as StoredTeamEvent;
      },
    };
  }
}
