import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { ExternalSource } from "../../src/connectors/connector.types";
import {
  DuplicateImportError,
  ImportRepository,
  type ImportedMatchPatch,
  type SyncedTournamentState,
  type ImportedTournamentRecord,
  type ImportTransaction,
  type LockedTournament,
  type NewImportedMatch,
  type NewImportedStage,
  type NewImportedTeam,
  type NewImportedTournament,
  type PurgeCounts,
  type StatDefinitionDraft,
} from "../../src/connectors/import/import.repository";
import type { MatchesTransaction } from "../../src/matches/matches.repository";
import type { MemoryMatchesRepository, Mutable } from "../memory-matches";
import type { MemoryPrisma } from "../support";

export interface MemoryTournamentRow extends NewImportedTournament {
  id: string;
  readOnly: boolean;
  isPublic: boolean;
}

type AuditDraft = Parameters<MemoryPrisma["auditLog"]["create"]>[0];

/**
 * Import en mémoire, sur les données de `MemoryMatchesRepository` (matchs, événements,
 * pronostics) : les lectures de matchs et les pronostics voient ce qui a été importé.
 * `transaction` est tout ou rien comme PostgreSQL : l'état des matchs est une copie gardée
 * seulement si tout réussit, et chaque autre écriture est annulée en cas d'erreur.
 */
export class MemoryImportRepository extends ImportRepository {
  readonly games = new Map<string, { id: string; name: string }>();
  readonly tournaments = new Map<string, MemoryTournamentRow>();
  readonly teamExternal = new Map<string, string>();
  readonly stageExternal = new Map<string, string>();
  readonly matchExternal = new Map<string, string>();
  /** Retraits à la source (synchronisation #57) : équipe ou match → date. */
  readonly teamRemoved = new Map<string, Date>();
  readonly matchRemoved = new Map<string, Date>();
  /** Lève une erreur au passage de cette opération (test d'atomicité). */
  failOn: keyof ImportTransaction | null = null;
  /** Appelé au début de chaque transaction (test d'imports simultanés). */
  onTransaction: (() => Promise<void>) | null = null;

  constructor(readonly base: MemoryMatchesRepository) {
    super();
  }

  async findBySource(source: ExternalSource, externalId: string): Promise<string | null> {
    for (const t of this.tournaments.values()) {
      if (t.source === source && t.externalId === externalId) return t.id;
    }
    return null;
  }

  async findImported(id: string): Promise<ImportedTournamentRecord | null> {
    const t = this.tournaments.get(id);
    if (!t) return null;
    const game = [...this.games.values()].find((g) => g.id === t.gameId)!;
    return structuredClone({
      id: t.id,
      name: t.name,
      source: t.source,
      externalId: t.externalId,
      sourceSlug: t.sourceSlug,
      readOnly: t.readOnly,
      isPublic: t.isPublic,
      startsAt: t.startsAt,
      endsAt: t.endsAt,
      location: t.location,
      teamSize: t.teamSize,
      capacity: t.capacity,
      game,
      stages: [...this.base.stages.values()]
        .filter((s) => s.tournamentId === id)
        .sort((a, b) => a.order - b.order)
        .map((s) => ({ id: s.id, order: s.order, format: s.format, settings: s.settings })),
      teams: this.teamsOf(id),
    });
  }

  private teamsOf(tournamentId: string) {
    return this.base.teams
      .filter((t) => t.tournamentId === tournamentId)
      .map(({ id, name, seed }) => ({ id, name, seed }))
      .sort(
        (a, b) =>
          (a.seed ?? Infinity) - (b.seed ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }

  transaction<T>(fn: (tx: ImportTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      await this.onTransaction?.();
      const audit: AuditDraft[] = [];
      const undo: (() => void)[] = [];
      // Transaction des matchs du faux dépôt, sur la même copie de travail
      const matches = this.base["tx"](working, audit);
      try {
        const result = await fn(this.tx(working, matches, undo));
        return { result, commit: () => this.base["flushAudit"](audit) };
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
  ): ImportTransaction {
    const guard = (op: keyof ImportTransaction) => {
      if (this.failOn === op) throw new Error(`Panne simulée pendant ${op}.`);
    };
    const id = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;
    return {
      db: matches.db as Prisma.TransactionClient,
      matches,
      findOrCreateGame: async (name) => {
        guard("findOrCreateGame");
        const found = [...this.games.values()].find(
          (g) => g.name.toLowerCase() === name.toLowerCase(),
        );
        if (found) return { id: found.id, created: false };
        const game = { id: id("game"), name };
        this.games.set(game.id, game);
        undo.push(() => this.games.delete(game.id));
        return { id: game.id, created: true };
      },
      ensureChoiceStatistics: async (gameId, drafts: StatDefinitionDraft[], max) => {
        guard("ensureChoiceStatistics");
        const before = structuredClone(this.base.statistics.get(gameId) ?? []);
        undo.push(() => this.base.statistics.set(gameId, before));
        const defs = structuredClone(before);
        const skipped: string[] = [];
        for (const draft of drafts) {
          let def = defs.find((d) => d.key === draft.key);
          if (!def) {
            def = { key: draft.key, label: draft.label, kind: "CHOICE", choices: [] };
            defs.push(def);
          }
          if (def.kind !== "CHOICE") {
            skipped.push(draft.key);
            continue;
          }
          const choices = [...def.choices];
          for (const c of draft.choices) {
            if (choices.length >= max) break;
            if (!choices.includes(c)) choices.push(c);
          }
          defs[defs.indexOf(def)] = { ...def, choices };
        }
        this.base.statistics.set(gameId, defs);
        return skipped;
      },
      createTournament: async (data) => {
        guard("createTournament");
        if (await this.findBySource(data.source, data.externalId)) throw new DuplicateImportError();
        const row: MemoryTournamentRow = {
          ...data,
          id: id("tournament"),
          readOnly: true,
          isPublic: true,
        };
        this.tournaments.set(row.id, row);
        const visible = {
          id: row.id,
          gameId: row.gameId,
          source: row.source === "STARTGG" ? ("startgg" as const) : ("file_import" as const),
          readOnly: true,
          isPublic: true,
          sourceSlug: row.sourceSlug,
        };
        this.base.tournaments.set(row.id, visible);
        undo.push(() => {
          this.tournaments.delete(row.id);
          this.base.tournaments.delete(row.id);
        });
        return row.id;
      },
      createTeams: async (tournamentId, teams: NewImportedTeam[]) => {
        guard("createTeams");
        const map = new Map<string, string>();
        for (const t of teams) {
          const teamId = id("team");
          this.base.teams.push({ id: teamId, tournamentId, name: t.name, seed: t.seed });
          this.teamExternal.set(teamId, t.externalId);
          map.set(t.externalId, teamId);
        }
        undo.push(() => {
          for (const teamId of map.values()) {
            const i = this.base.teams.findIndex((t) => t.id === teamId);
            if (i >= 0) this.base.teams.splice(i, 1);
          }
        });
        return map;
      },
      createStage: async (tournamentId, stage: NewImportedStage) => {
        guard("createStage");
        const stageId = id("stage");
        this.base.stages.set(stageId, {
          id: stageId,
          tournamentId,
          order: stage.order,
          format: stage.format,
          settings: structuredClone(stage.settings) as Record<string, unknown>,
        });
        this.stageExternal.set(stageId, stage.externalId);
        undo.push(() => this.base.stages.delete(stageId));
        return stageId;
      },
      createMatches: async (stageId, rows: NewImportedMatch[]) => {
        guard("createMatches");
        const map = new Map<string, string>();
        for (const m of rows) {
          const matchId = id("match");
          working.matches.push({
            id: matchId,
            stageId,
            round: m.round,
            number: m.number,
            bestOf: m.bestOf,
            status: m.status,
            scheduledAt: m.scheduledAt,
            startedAt: m.startedAt,
            slots: structuredClone(m.slots),
            games: [],
          });
          this.matchExternal.set(matchId, m.externalId);
          map.set(m.externalId, matchId);
        }
        return map;
      },
      lockTournament: async (tournamentId): Promise<LockedTournament | null> => {
        const t = this.tournaments.get(tournamentId);
        if (t) return { id: t.id, source: t.source, externalId: t.externalId };
        const internal = this.base.tournaments.get(tournamentId);
        return internal ? { id: internal.id, source: "INTERNAL", externalId: null } : null;
      },
      purgeCounts: async (tournamentId): Promise<PurgeCounts> => {
        const stageIds = this.stagesOf(tournamentId);
        const matchIds = new Set(
          working.matches.filter((m) => stageIds.has(m.stageId)).map((m) => m.id),
        );
        return {
          stages: stageIds.size,
          teams: this.base.teams.filter((t) => t.tournamentId === tournamentId).length,
          matches: matchIds.size,
          games: working.matches
            .filter((m) => matchIds.has(m.id))
            .reduce((n, m) => n + m.games.length, 0),
          resultEvents: working.events.filter((e) => matchIds.has(e.matchId)).length,
          predictions: working.predictions.filter((p) => matchIds.has(p.matchId)).length,
          pickemQuestions: 0,
        };
      },
      deleteTournament: async (tournamentId) => {
        guard("deleteTournament");
        const stageIds = this.stagesOf(tournamentId);
        const matchIds = new Set(
          working.matches.filter((m) => stageIds.has(m.stageId)).map((m) => m.id),
        );
        working.matches = working.matches.filter((m) => !matchIds.has(m.id));
        working.events = working.events.filter((e) => !matchIds.has(e.matchId));
        working.predictions = working.predictions.filter((p) => !matchIds.has(p.matchId));
        const savedTeams = this.base.teams.filter((t) => t.tournamentId === tournamentId);
        const savedStages = [...stageIds].map((s) => this.base.stages.get(s)!);
        const savedRow = this.tournaments.get(tournamentId);
        const savedVisible = this.base.tournaments.get(tournamentId);
        for (const t of savedTeams) this.base.teams.splice(this.base.teams.indexOf(t), 1);
        for (const s of stageIds) this.base.stages.delete(s);
        this.tournaments.delete(tournamentId);
        this.base.tournaments.delete(tournamentId);
        undo.push(() => {
          this.base.teams.push(...savedTeams);
          for (const s of savedStages) this.base.stages.set(s.id, s);
          if (savedRow) this.tournaments.set(tournamentId, savedRow);
          if (savedVisible) this.base.tournaments.set(tournamentId, savedVisible);
        });
      },
      teams: async (tournamentId) => this.teamsOf(tournamentId),
      renameTeam: async (teamId, name) => {
        const team = this.base.teams.find((t) => t.id === teamId)!;
        const before = team.name;
        team.name = name;
        undo.push(() => (team.name = before));
      },
      syncState: async (tournamentId): Promise<SyncedTournamentState> => {
        guard("syncState");
        const t = this.tournaments.get(tournamentId)!;
        const stageIds = this.stagesOf(tournamentId);
        return structuredClone({
          tournament: {
            id: t.id,
            name: t.name,
            gameId: t.gameId,
            sourceSlug: t.sourceSlug,
            startsAt: t.startsAt,
            endsAt: t.endsAt,
          },
          stages: [...this.base.stages.values()]
            .filter((st) => st.tournamentId === tournamentId)
            .sort((a, b) => a.order - b.order)
            .map((st) => ({
              id: st.id,
              externalId: this.stageExternal.get(st.id) ?? null,
              order: st.order,
              format: st.format,
              settings: st.settings,
            })),
          teams: this.teamsOf(tournamentId).map((team) => ({
            ...team,
            externalId: this.teamExternal.get(team.id) ?? null,
            sourceRemovedAt: this.teamRemoved.get(team.id) ?? null,
          })),
          matches: working.matches
            .filter((m) => stageIds.has(m.stageId))
            .sort((a, b) => a.round - b.round || a.number - b.number)
            .map((m) => ({
              id: m.id,
              stageId: m.stageId,
              externalId: this.matchExternal.get(m.id) ?? null,
              round: m.round,
              number: m.number,
              bestOf: m.bestOf,
              status: m.status,
              scheduledAt: m.scheduledAt,
              startedAt: m.startedAt,
              slots: m.slots,
              sourceRemovedAt: this.matchRemoved.get(m.id) ?? null,
              predictions: working.predictions.filter((p) => p.matchId === m.id).length,
              events: working.events.filter((e) => e.matchId === m.id).length,
            })),
        });
      },
      updateTournament: async (tournamentId, patch) => {
        guard("updateTournament");
        const row = this.tournaments.get(tournamentId)!;
        const before = { ...row };
        Object.assign(row, patch);
        undo.push(() => Object.assign(row, before));
      },
      updateTeam: async (teamId, patch) => {
        guard("updateTeam");
        const team = this.base.teams.find((t) => t.id === teamId)!;
        const before = { ...team };
        const removedBefore = this.teamRemoved.get(teamId);
        if (patch.name !== undefined) team.name = patch.name;
        if (patch.seed !== undefined) team.seed = patch.seed;
        if (patch.sourceRemovedAt !== undefined) {
          if (patch.sourceRemovedAt) this.teamRemoved.set(teamId, patch.sourceRemovedAt);
          else this.teamRemoved.delete(teamId);
        }
        undo.push(() => {
          Object.assign(team, before);
          if (removedBefore) this.teamRemoved.set(teamId, removedBefore);
          else this.teamRemoved.delete(teamId);
        });
      },
      updateStageSettings: async (stageId, settings) => {
        guard("updateStageSettings");
        const stage = this.base.stages.get(stageId)!;
        const before = stage.settings;
        stage.settings = structuredClone(settings) as Record<string, unknown>;
        undo.push(() => (stage.settings = before));
      },
      updateImportedMatch: async (matchId, patch: ImportedMatchPatch) => {
        guard("updateImportedMatch");
        const match = working.matches.find((m) => m.id === matchId)!;
        const { sourceRemovedAt, ...fields } = structuredClone(patch);
        Object.assign(match, fields);
        if (sourceRemovedAt !== undefined) {
          const removedBefore = this.matchRemoved.get(matchId);
          if (sourceRemovedAt) this.matchRemoved.set(matchId, sourceRemovedAt);
          else this.matchRemoved.delete(matchId);
          undo.push(() => {
            if (removedBefore) this.matchRemoved.set(matchId, removedBefore);
            else this.matchRemoved.delete(matchId);
          });
        }
      },
      deleteMatch: async (matchId) => {
        guard("deleteMatch");
        if (
          working.predictions.some((p) => p.matchId === matchId) ||
          working.events.some((e) => e.matchId === matchId)
        ) {
          throw new Error("Match importé non supprimable (pronostics ou résultats).");
        }
        working.matches = working.matches.filter((m) => m.id !== matchId);
      },
    };
  }

  private stagesOf(tournamentId: string): Set<string> {
    return new Set(
      [...this.base.stages.values()]
        .filter((s) => s.tournamentId === tournamentId)
        .map((s) => s.id),
    );
  }
}
