/**
 * Déclarations, litiges et preuves (#44) en mémoire, sur la copie de travail de
 * `MemoryMatchesRepository` : même transaction (tout ou rien), même file d'attente. Les index
 * uniques partiels de PostgreSQL (une déclaration ACTIVE par camp, un litige OPEN par match) sont
 * reproduits par une erreur P2002, comme Prisma.
 */
import { Prisma } from "@prisma/client";
import type { MatchesTransaction } from "../src/matches/matches.repository";
import {
  DisputesStore,
  type DisputesScope,
  type StoredDeclaration,
  type StoredDispute,
  type StoredEvidence,
  type StoredStatement,
} from "../src/disputes/disputes.store";
import type { MemoryMatchesRepository, Mutable } from "./memory-matches";

export interface MemoryDisputesState {
  declarations: StoredDeclaration[];
  disputes: StoredDispute[];
  statements: StoredStatement[];
  evidence: StoredEvidence[];
}

const uniqueViolation = (target: string) =>
  new Prisma.PrismaClientKnownRequestError(`Unique constraint failed on ${target}`, {
    code: "P2002",
    clientVersion: "test",
  });

const byDate =
  <T extends { id: string }>(date: (row: T) => Date) =>
  (a: T, b: T) =>
    date(a).getTime() - date(b).getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export class MemoryDisputesStore extends DisputesStore {
  /** Capitaine de chaque équipe (identifiant d'utilisateur). */
  readonly captains = new Map<string, string>();
  /** Panne simulée juste avant d'écrire la référence du résultat sur le litige (atomicité). */
  failOnResultEventLink = false;

  constructor(readonly base: MemoryMatchesRepository) {
    super();
  }

  /** État validé (après COMMIT). */
  get state(): MemoryDisputesState {
    return (this.base.state.disputes ??= empty());
  }

  scope(tx: MatchesTransaction): DisputesScope | null {
    const working = this.base.workingOf.get(tx);
    return working ? this.scopeOf(working) : null;
  }

  private scopeOf(working: Mutable): DisputesScope {
    const base = this.base;
    const s = (working.disputes ??= empty());
    const tournamentOfMatch = (matchId: string) => {
      const match = working.matches.find((m) => m.id === matchId);
      const stage = match ? base.stages.get(match.stageId) : undefined;
      return stage ? { stageId: stage.id, tournamentId: stage.tournamentId } : null;
    };
    const clone = <T>(value: T): T => structuredClone(value);

    return {
      teamOfUser: async (userId, teamIds) =>
        base.members.find((m) => m.userId === userId && teamIds.includes(m.teamId))?.teamId ?? null,
      captains: async (teamIds) =>
        new Map(teamIds.map((id) => [id, this.captains.get(id) ?? null])),
      declarations: async (matchId, statuses) =>
        clone(
          s.declarations
            .filter((d) => d.matchId === matchId && (!statuses || statuses.includes(d.status)))
            .sort(byDate((d) => d.createdAt)),
        ),
      createDeclaration: async (input) => {
        if (
          s.declarations.some(
            (d) =>
              d.matchId === input.matchId && d.teamId === input.teamId && d.status === "active",
          )
        ) {
          throw uniqueViolation("ResultDeclaration_one_active_per_team");
        }
        const row: StoredDeclaration = {
          id: base.id("declaration"),
          ...clone(input),
          status: "active",
          disputeId: null,
          closedAt: null,
        };
        s.declarations.push(row);
        return clone(row);
      },
      closeDeclarations: async (ids, status, at) => {
        let count = 0;
        for (const d of s.declarations) {
          if (ids.includes(d.id) && d.status === "active") {
            d.status = status;
            d.closedAt = new Date(at);
            count += 1;
          }
        }
        return count;
      },
      linkDeclarations: async (ids, disputeId) => {
        for (const d of s.declarations) if (ids.includes(d.id)) d.disputeId = disputeId;
      },
      openDispute: async (matchId) =>
        clone(s.disputes.find((d) => d.matchId === matchId && d.status === "open") ?? null),
      dispute: async (id) => clone(s.disputes.find((d) => d.id === id) ?? null),
      createDispute: async (input) => {
        if (s.disputes.some((d) => d.matchId === input.matchId && d.status === "open")) {
          throw uniqueViolation("Dispute_one_open_per_match");
        }
        const row: StoredDispute = {
          id: base.id("dispute"),
          ...clone(input),
          status: "open",
          decision: null,
          decidedTeamId: null,
          resolvedById: null,
          resolvedAt: null,
          resolutionNote: null,
          resultEventId: null,
        };
        s.disputes.push(row);
        return clone(row);
      },
      closeDispute: async (id, closing) => {
        const d = s.disputes.find((x) => x.id === id && x.status === "open");
        if (!d) return false;
        d.status = closing.status;
        d.decision = closing.decision ?? null;
        d.decidedTeamId = closing.decidedTeamId ?? null;
        d.resolvedById = closing.resolvedById;
        d.resolvedAt = new Date(closing.resolvedAt);
        d.resolutionNote = closing.resolutionNote ?? null;
        return true;
      },
      setDisputeResultEvent: async (id, eventId) => {
        if (this.failOnResultEventLink) throw new Error("Panne simulée pendant la décision.");
        s.disputes.find((d) => d.id === id)!.resultEventId = eventId;
      },
      statements: async (disputeId) =>
        clone(
          s.statements.filter((x) => x.disputeId === disputeId).sort(byDate((x) => x.createdAt)),
        ),
      createStatement: async (input) => {
        if (
          s.statements.some((x) => x.disputeId === input.disputeId && x.teamId === input.teamId)
        ) {
          throw uniqueViolation("DisputeStatement_disputeId_teamId_key");
        }
        const row = { id: base.id("statement"), ...clone(input) };
        s.statements.push(row);
        return clone(row);
      },
      evidence: async (disputeId) =>
        clone(s.evidence.filter((e) => e.disputeId === disputeId).sort(byDate((e) => e.createdAt))),
      createEvidence: async (input) => {
        const row: StoredEvidence = {
          id: base.id("evidence"),
          disputeId: input.disputeId,
          teamId: input.teamId,
          uploadedById: input.uploadedById,
          kind: input.kind,
          storageKey: input.kind === "file" ? input.storageKey : null,
          mime: input.kind === "file" ? input.mime : null,
          size: input.kind === "file" ? input.size : null,
          sha256: input.kind === "file" ? input.sha256 : null,
          width: input.kind === "file" ? input.width : null,
          height: input.kind === "file" ? input.height : null,
          url: input.kind === "link" ? input.url : null,
          createdAt: new Date(input.createdAt),
          expiresAt: null,
        };
        s.evidence.push(row);
        return clone(row);
      },
      deleteEvidence: async (id) => {
        const index = s.evidence.findIndex((e) => e.id === id);
        if (index < 0) return false;
        s.evidence.splice(index, 1);
        return true;
      },
      setEvidenceExpiry: async (disputeId, expiresAt) => {
        for (const e of s.evidence)
          if (e.disputeId === disputeId) e.expiresAt = new Date(expiresAt);
      },
      disputesOfTournament: async (tournamentId, status) =>
        clone(
          s.disputes
            .flatMap((d) => {
              const place = tournamentOfMatch(d.matchId);
              return place?.tournamentId === tournamentId && (!status || d.status === status)
                ? [{ ...d, ...place }]
                : [];
            })
            .sort(byDate((d) => d.openedAt)),
        ),
      activeDeclarationsOfTournament: async (tournamentId) =>
        clone(
          s.declarations
            .flatMap((d) => {
              const place = tournamentOfMatch(d.matchId);
              return place?.tournamentId === tournamentId && d.status === "active"
                ? [{ ...d, stageId: place.stageId }]
                : [];
            })
            .sort(byDate((d) => d.createdAt)),
        ),
      expiredEvidence: async (now, limit) =>
        clone(
          s.evidence
            .filter((e) => e.expiresAt && e.expiresAt.getTime() <= now.getTime())
            .slice(0, limit),
        ),
      existingStorageKeys: async (keys) =>
        new Set(
          s.evidence.flatMap((e) =>
            e.storageKey && keys.includes(e.storageKey) ? [e.storageKey] : [],
          ),
        ),
    };
  }
}

function empty(): MemoryDisputesState {
  return { declarations: [], disputes: [], statements: [], evidence: [] };
}
