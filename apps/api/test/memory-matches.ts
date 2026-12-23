import type { StatDefinitionInput } from "@lislestart/engine";
import type { BracketPickInput, BracketPickPoints, PredictionMode } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import {
  ConcurrentWriteError,
  MatchesRepository,
  type MatchesTransaction,
  type MatchStatusName,
  type MatchUpdate,
  type NewMatch,
  type NewResultEvent,
  type ResultEventRecord,
  type StageFormatName,
  type StageSnapshot,
  type StageTeam,
  type StoredGame,
  type StoredMatch,
  type IncompleteTeam,
  type StoredMatchPrediction,
  type StoredResultEvent,
  type StoredTeamEvent,
} from "../src/matches/matches.repository";
import type { BracketPointsUpdate } from "../src/matches/bracket-structure";
import type { MemoryDisputesState } from "./memory-disputes";
import type { MemoryScheduleState } from "./memory-schedule";
import type { MemoryPrisma } from "./support";

interface MemoryTournament {
  id: string;
  gameId: string;
  source: StageSnapshot["tournament"]["source"];
  readOnly: boolean;
  /** Public par défaut. */
  isPublic?: boolean;
  /** Plage de check-in réglée (#32) : seules les équipes `checkedIn` participent. */
  hasCheckIn?: boolean;
}

interface MemoryStage {
  id: string;
  tournamentId: string;
  order: number;
  format: StageFormatName;
  settings: Record<string, unknown>;
  /** Mode de pronostic (#53) ; MATCH par défaut. */
  predictionMode?: PredictionMode;
}

export type MemoryResultEvent = StoredResultEvent;

/** Une ligne `Prediction`. */
export interface MemoryPrediction extends StoredMatchPrediction {
  userId: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Une ligne `BracketPrediction` (#53). */
export interface MemoryBracketPrediction {
  id: string;
  userId: string;
  stageId: string;
  picks: BracketPickInput[];
  points: number | null;
  pointsBreakdown: BracketPickPoints[] | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Données modifiables par une transaction : copiées au début, gardées seulement si tout réussit. */
export interface Mutable {
  matches: StoredMatch[];
  events: MemoryResultEvent[];
  predictions: MemoryPrediction[];
  /** Absent tant qu'aucun pronostic d'arbre n'est écrit (#53) : voir `bracketsOf`. */
  bracketPredictions?: MemoryBracketPrediction[];
  /** Mode de pronostic changé par une transaction, par étape (#53). */
  modes?: Record<string, PredictionMode>;
  /** Événements d'équipe (#45), par tournoi ; absent tant qu'aucun n'est écrit. */
  teamEvents?: (StoredTeamEvent & { tournamentId: string })[];
  /** Déclarations, litiges et preuves (#44) ; absent tant qu'aucun n'est écrit. */
  disputes?: MemoryDisputesState;
  /** Planification et notifications (#46) ; absent tant que rien n'est planifié. */
  schedule?: MemoryScheduleState;
}

/** Pronostics d'arbre d'un état, créés à la première écriture. */
export const bracketsOf = (state: Mutable): MemoryBracketPrediction[] =>
  (state.bracketPredictions ??= []);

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
  readonly teams: (StageTeam & { tournamentId: string; checkedIn?: boolean })[] = [];
  readonly members: { teamId: string; userId: string }[] = [];
  /** Équipes incomplètes par tournoi (#31) ; aucune par défaut. */
  readonly incomplete = new Map<string, IncompleteTeam[]>();
  readonly statistics = new Map<string, StatDefinitionInput[]>();
  state: Mutable = { matches: [], events: [], predictions: [] };

  /** Mode de pronostic d'une étape dans un état donné (#53) ; undefined : jamais fixé. */
  explicitModeOf(state: Mutable, stageId: string): PredictionMode | undefined {
    return state.modes?.[stageId] ?? this.stages.get(stageId)?.predictionMode;
  }

  /** Mode de pronostic d'une étape (MATCH par défaut, comme la colonne en base). */
  modeOf(state: Mutable, stageId: string): PredictionMode {
    return this.explicitModeOf(state, stageId) ?? "MATCH";
  }
  private next = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** Panne simulée à l'écriture des points d'arbre (test d'atomicité du recalcul, #53). */
  failOnBracketPoints = false;

  /** Faux Prisma de l'application, où le journal d'audit est versé au COMMIT. */
  auditSink: MemoryPrisma | null = null;
  /** Copie de travail de chaque transaction ouverte (faux des litiges, #44). */
  readonly workingOf = new WeakMap<MatchesTransaction, Mutable>();
  /** Noms affichés des auteurs d'événements (sinon l'identifiant). */
  readonly displayNames = new Map<string, string>();

  id(prefix: string): string {
    return `${prefix}-${++this.next}`;
  }

  async stageIdOfMatch(matchId: string): Promise<string | null> {
    return this.state.matches.find((m) => m.id === matchId)?.stageId ?? null;
  }

  async findStage(stageId: string): Promise<StageSnapshot | null> {
    return this.snapshot(this.state, stageId);
  }

  async listEvents(
    filter: { matchId: string } | { stageId: string },
  ): Promise<ResultEventRecord[]> {
    const matchIds = new Set(
      "matchId" in filter
        ? [filter.matchId]
        : this.state.matches.filter((m) => m.stageId === filter.stageId).map((m) => m.id),
    );
    return structuredClone(
      chronological(this.state.events.filter((e) => matchIds.has(e.matchId))),
    ).map(({ actorId, ...event }) => ({
      ...event,
      actor: actorId
        ? { id: actorId, displayName: this.displayNames.get(actorId) ?? actorId }
        : null,
    }));
  }

  transaction<T>(fn: (tx: MatchesTransaction) => Promise<T>): Promise<T> {
    return this.serialize(async (working) => {
      const audit: Parameters<MemoryPrisma["auditLog"]["create"]>[0][] = [];
      const result = await fn(this.tx(working, audit));
      return { result, commit: () => this.flushAudit(audit) };
    });
  }

  /**
   * Transaction générique sur une copie de l'état, gardée seulement si `fn` réussit. Toutes les
   * transactions (saisies et pronostics) passent l'une après l'autre : plus strict que les
   * verrous de PostgreSQL, testés à part dans les tests `*.postgres.test.ts`.
   */
  serialize<T>(
    fn: (working: Mutable) => Promise<{ result: T; commit?: () => Promise<void> }>,
  ): Promise<T> {
    const run = async () => {
      const working: Mutable = structuredClone(this.state);
      const { result, commit } = await fn(working);
      this.state = working; // COMMIT
      await commit?.();
      return result;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async flushAudit(audit: Parameters<MemoryPrisma["auditLog"]["create"]>[0][]) {
    for (const entry of audit) await this.auditSink?.auditLog.create(entry);
  }

  private snapshot(state: Mutable, stageId: string): StageSnapshot | null {
    const stage = this.stages.get(stageId);
    const tournament = stage && this.tournaments.get(stage.tournamentId);
    if (!stage || !tournament) return null;
    const matches = state.matches.filter((m) => m.stageId === stageId).sort(byRound);
    const ids = new Set(matches.map((m) => m.id));
    return structuredClone({
      id: stage.id,
      order: stage.order,
      format: stage.format,
      settings: stage.settings,
      // Comme la colonne en base, mais absent tant qu'aucun test ne le fixe
      ...(this.explicitModeOf(state, stageId)
        ? { predictionMode: this.explicitModeOf(state, stageId) }
        : {}),
      tournament: { ...tournament },
      matches,
      events: chronological(state.events.filter((e) => ids.has(e.matchId))),
      // Comme le dépôt Prisma : présent seulement si le tournoi a des événements d'équipe (#45)
      ...teamEventsOf(state, stage.tournamentId),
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

    const tx: MatchesTransaction = {
      db,
      lockStage: async (stageId) => this.stages.has(stageId),
      loadStage: async (stageId) => this.snapshot(state, stageId),
      statDefinitions: async (gameId) => this.statistics.get(gameId) ?? [],
      playerIds: async (teamIds) =>
        this.members.filter((m) => teamIds.includes(m.teamId)).map((m) => m.userId),
      teams: async (tournamentId) =>
        this.teams
          .filter(
            (t) =>
              t.tournamentId === tournamentId &&
              (!this.tournaments.get(tournamentId)?.hasCheckIn || t.checkedIn === true),
          )
          .map(({ id, name, seed }) => ({ id, name, seed })),
      incompleteTeams: async (tournamentId) => this.incomplete.get(tournamentId) ?? [],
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
      replaceGames: async (matchId: string, games: StoredGame[]) => {
        state.matches.find((m) => m.id === matchId)!.games = structuredClone(games);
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
        const id = this.id("event");
        state.events.push({ ...structuredClone(event), id });
        return id;
      },
      predictionsOf: async (matchIds: string[]) =>
        state.predictions
          .filter((p) => matchIds.includes(p.matchId))
          .map(({ id, matchId, winner, score, points }) => ({
            id,
            matchId,
            winner,
            score,
            points,
          })),
      setPredictionPoints: async (ids: string[], points: number | null) => {
        for (const p of state.predictions) if (ids.includes(p.id)) p.points = points;
      },
      bracketPredictionsOf: async (stageId: string) =>
        structuredClone(
          (state.bracketPredictions ?? [])
            .filter((p) => p.stageId === stageId)
            .map(({ id, userId, picks, points, pointsBreakdown }) => ({
              id,
              userId,
              picks,
              points,
              pointsBreakdown,
            })),
        ),
      // Horaires par tour (#46) recopiés à la génération, comme le dépôt Prisma
      applyRoundSchedules: async (stageId: string) => {
        for (const r of state.schedule?.rounds.filter((x) => x.stageId === stageId) ?? []) {
          for (const m of state.matches) {
            if (m.stageId !== stageId || m.round !== r.round) continue;
            if (m.status !== "scheduled" || m.startedAt !== null) continue;
            if (m.scheduleSource === "MANUAL") continue;
            m.scheduledAt = new Date(r.startsAt);
            m.scheduleSource = "ROUND";
          }
        }
      },
      setBracketPredictionPoints: async (updates: readonly BracketPointsUpdate[]) => {
        if (this.failOnBracketPoints && updates.length > 0)
          throw new Error("Panne simulée pendant l'écriture des points.");
        for (const { id, points, breakdown } of updates) {
          const row = bracketsOf(state).find((p) => p.id === id)!;
          row.points = points;
          row.pointsBreakdown = structuredClone(breakdown);
        }
      },
    };
    this.workingOf.set(tx, state);
    return tx;
  }
}

function teamEventsOf(state: Mutable, tournamentId: string): { teamEvents?: StoredTeamEvent[] } {
  const rows = (state.teamEvents ?? [])
    .filter((e) => e.tournamentId === tournamentId)
    .map(({ tournamentId: _t, ...e }) => e);
  return rows.length > 0 ? { teamEvents: chronological(rows) } : {};
}

/** Ordre de PostgreSQL dans le dépôt Prisma : date puis identifiant. */
function chronological<E extends { id: string; createdAt: Date }>(events: E[]): E[] {
  return [...events].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
