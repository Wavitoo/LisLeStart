import type { StatDefinitionInput } from "@lislestart/engine";
import type { Prisma } from "@prisma/client";
import {
  ConcurrentWriteError,
  MatchesRepository,
  type MatchesTransaction,
  type MatchStatusName,
  type MatchUpdate,
  type NewMatch,
  type NewResultEvent,
  type StageFormatName,
  type StageSnapshot,
  type StageTeam,
  type StoredGame,
  type StoredMatch,
} from "../src/matches/matches.repository";
import type { MemoryPrisma } from "./support";

interface MemoryTournament {
  id: string;
  gameId: string;
  source: StageSnapshot["tournament"]["source"];
  readOnly: boolean;
}

interface MemoryStage {
  id: string;
  tournamentId: string;
  order: number;
  format: StageFormatName;
  settings: Record<string, unknown>;
}

export interface MemoryResultEvent extends NewResultEvent {
  id: string;
  type: "ENTERED";
  source: "INTERNAL";
  createdAt: Date;
}

/** Données modifiables par une transaction : copiées au début, gardées seulement si tout réussit. */
interface Mutable {
  matches: StoredMatch[];
  events: MemoryResultEvent[];
}

const byRound = (a: StoredMatch, b: StoredMatch) => a.round - b.round || a.number - b.number;

/**
 * Matchs, équipes et résultats en mémoire. `transaction` reproduit ce qu'apporte PostgreSQL :
 * - tout ou rien : l'état est copié, puis remplacé seulement si `fn` réussit (sinon ROLLBACK) ;
 * - verrou d'étape : les transactions passent l'une après l'autre (comme `SELECT … FOR UPDATE`).
 * Le journal d'audit écrit dans un tampon, versé dans `MemoryPrisma.auditRows` au COMMIT.
 */
export class MemoryMatchesRepository extends MatchesRepository {
  readonly tournaments = new Map<string, MemoryTournament>();
  readonly stages = new Map<string, MemoryStage>();
  readonly teams: (StageTeam & { tournamentId: string })[] = [];
  readonly members: { teamId: string; userId: string }[] = [];
  readonly statistics = new Map<string, StatDefinitionInput[]>();
  state: Mutable = { matches: [], events: [] };
  private next = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** Faux Prisma de l'application, où le journal d'audit est versé au COMMIT. */
  auditSink: MemoryPrisma | null = null;

  id(prefix: string): string {
    return `${prefix}-${++this.next}`;
  }

  async stageIdOfMatch(matchId: string): Promise<string | null> {
    return this.state.matches.find((m) => m.id === matchId)?.stageId ?? null;
  }

  async findStage(stageId: string): Promise<StageSnapshot | null> {
    return this.snapshot(this.state, stageId);
  }

  transaction<T>(fn: (tx: MatchesTransaction) => Promise<T>): Promise<T> {
    const run = async () => {
      const working: Mutable = structuredClone(this.state);
      const audit: Parameters<MemoryPrisma["auditLog"]["create"]>[0][] = [];
      const result = await fn(this.tx(working, audit));
      this.state = working; // COMMIT
      for (const entry of audit) await this.auditSink?.auditLog.create(entry);
      return result;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private snapshot(state: Mutable, stageId: string): StageSnapshot | null {
    const stage = this.stages.get(stageId);
    const tournament = stage && this.tournaments.get(stage.tournamentId);
    if (!stage || !tournament) return null;
    const matches = state.matches.filter((m) => m.stageId === stageId).sort(byRound);
    const ids = new Set(matches.map((m) => m.id));
    const latest = new Map<string, MemoryResultEvent>();
    for (const event of state.events) if (ids.has(event.matchId)) latest.set(event.matchId, event);
    return structuredClone({
      id: stage.id,
      order: stage.order,
      format: stage.format,
      settings: stage.settings,
      tournament: { ...tournament },
      matches,
      results: [...latest.values()].map((e) => ({
        matchId: e.matchId,
        winnerId: (e.payload as { winnerId: string }).winnerId,
      })),
    });
  }

  private tx(
    state: Mutable,
    audit: Parameters<MemoryPrisma["auditLog"]["create"]>[0][],
  ): MatchesTransaction {
    const db = {
      auditLog: {
        create: async (args: Parameters<MemoryPrisma["auditLog"]["create"]>[0]) => {
          audit.push(args);
          return { ...args.data, id: "en-attente", createdAt: new Date() };
        },
      },
    } as unknown as Prisma.TransactionClient;

    return {
      db,
      lockStage: async (stageId) => this.stages.has(stageId),
      loadStage: async (stageId) => this.snapshot(state, stageId),
      statDefinitions: async (gameId) => this.statistics.get(gameId) ?? [],
      playerIds: async (teamIds) =>
        this.members.filter((m) => teamIds.includes(m.teamId)).map((m) => m.userId),
      teams: async (tournamentId) =>
        this.teams
          .filter((t) => t.tournamentId === tournamentId)
          .map(({ id, name, seed }) => ({ id, name, seed })),
      createMatches: async (stageId: string, matches: NewMatch[]) => {
        if (state.matches.some((m) => m.stageId === stageId)) throw new ConcurrentWriteError();
        for (const m of matches) {
          state.matches.push({
            ...structuredClone(m),
            id: this.id("match"),
            stageId,
            scheduledAt: null,
            startedAt: null,
            games: [],
          });
        }
      },
      createGames: async (matchId: string, games: StoredGame[]) => {
        const match = state.matches.find((m) => m.id === matchId)!;
        if (match.games.length > 0) throw new ConcurrentWriteError();
        match.games = structuredClone(games);
      },
      updateMatch: async (id: string, expected: MatchStatusName, update: MatchUpdate) => {
        const match = state.matches.find((m) => m.id === id);
        if (!match || match.status !== expected) return false;
        match.status = update.status;
        match.slots = structuredClone(update.slots);
        if (update.startedAt) match.startedAt = update.startedAt;
        return true;
      },
      createResultEvent: async (event: NewResultEvent) => {
        state.events.push({
          ...structuredClone(event),
          id: this.id("event"),
          type: "ENTERED",
          source: "INTERNAL",
          createdAt: new Date(),
        });
      },
    };
  }
}
