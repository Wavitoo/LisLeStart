import type { Prisma } from "@prisma/client";
import type { MatchesTransaction, NewMatch } from "../src/matches/matches.repository";
import {
  QualificationRepository,
  type QualificationTransaction,
} from "../src/qualification/qualification.repository";
import type { MemoryMatchesRepository, Mutable } from "./memory-matches";
import type { MemoryPrisma } from "./support";

type AuditDraft = Parameters<MemoryPrisma["auditLog"]["create"]>[0];

/**
 * Qualifications (#43) en mémoire, sur les données de `MemoryMatchesRepository` : même copie de
 * travail, même file d'attente, journal d'audit versé au COMMIT. Les réglages de phase (hors de
 * la copie de travail) sont rétablis si la transaction échoue.
 */
export class MemoryQualificationRepository extends QualificationRepository {
  /** Panne simulée après l'écriture des matchs (test d'atomicité). */
  failAfterMatches = false;

  constructor(readonly base: MemoryMatchesRepository) {
    super();
  }

  transaction<T>(fn: (tx: QualificationTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const audit: AuditDraft[] = [];
      const undo: (() => void)[] = [];
      const matches = (
        this.base as unknown as { tx(state: Mutable, audit: AuditDraft[]): MatchesTransaction }
      ).tx(working, audit);
      try {
        const result = await fn(this.tx(working, matches, undo));
        const flush = (
          this.base as unknown as { flushAudit(audit: AuditDraft[]): Promise<void> }
        ).flushAudit.bind(this.base);
        return { result, commit: () => flush(audit) };
      } catch (error) {
        for (const revert of undo.reverse()) revert();
        throw error;
      }
    });
  }

  private tx(
    working: Mutable,
    matches: MatchesTransaction,
    undo: (() => void)[],
  ): QualificationTransaction {
    const base = this.base;
    const fail = () => {
      if (this.failAfterMatches) throw new Error("Panne simulée après l'écriture des matchs.");
    };
    return {
      db: matches.db as Prisma.TransactionClient,
      matches: {
        ...matches,
        createMatches: async (stageId: string, rows: NewMatch[]) => {
          await matches.createMatches(stageId, rows);
          fail();
        },
      },
      stagesOf: async (tournamentId) =>
        [...base.stages.values()]
          .filter((s) => s.tournamentId === tournamentId)
          .sort((a, b) => a.order - b.order)
          .map(({ id, order, format, settings }) =>
            structuredClone({ id, order, format, settings }),
          ),
      setStageSettings: async (stageId, settings) => {
        const stage = base.stages.get(stageId)!;
        const previous = stage.settings;
        undo.push(() => {
          stage.settings = previous;
        });
        stage.settings = structuredClone(settings);
      },
      addMatches: async (stageId, rows) => {
        for (const m of rows) {
          working.matches.push({
            ...structuredClone(m),
            id: base.id("match"),
            stageId,
            scheduledAt: null,
            startedAt: null,
            games: [],
          });
        }
        if (rows.length > 0) fail();
      },
      deleteMatches: async (ids) => {
        working.matches = working.matches.filter((m) => !ids.includes(m.id));
      },
      teamsByIds: async (ids) =>
        base.teams
          .filter((t) => ids.includes(t.id))
          .map(({ id, tournamentId }) => ({ id, tournamentId })),
    };
  }
}
