/**
 * État de synchronisation en mémoire (#57), sur les données de `MemoryImportRepository` et de
 * `MemoryMatchesRepository` : les tailles et matchs restants viennent de ce qui a été importé.
 */
import {
  SyncRepository,
  type SyncPatch,
  type SyncRecord,
  type SyncTournamentInfo,
} from "../../src/sync/sync.repository";
import type { MemoryImportRepository } from "../connectors/memory-import";

const FINISHED = ["done", "forfeit"];
const DB_SOURCE = { internal: "INTERNAL", file_import: "FILE_IMPORT", startgg: "STARTGG" } as const;
const LIVE = ["live", "called"];

export class MemorySyncRepository extends SyncRepository {
  readonly records = new Map<string, SyncRecord>();
  /** Nombre d'écritures (test : une passe sans changement n'écrit que l'état de synchro). */
  writes = 0;

  constructor(private readonly imports: MemoryImportRepository) {
    super();
  }

  async find(tournamentId: string): Promise<SyncRecord | null> {
    const r = this.records.get(tournamentId);
    return r ? structuredClone(r) : null;
  }

  async tournament(tournamentId: string): Promise<SyncTournamentInfo | null> {
    const base = this.imports.base;
    const row = this.imports.tournaments.get(tournamentId);
    const internal = base.tournaments.get(tournamentId);
    if (!row && !internal) return null;
    const stageIds = new Set(
      [...base.stages.values()].filter((s) => s.tournamentId === tournamentId).map((s) => s.id),
    );
    const matches = base.state.matches.filter(
      (m) => stageIds.has(m.stageId) && !this.imports.matchRemoved.has(m.id),
    );
    const teams = base.teams.filter((t) => t.tournamentId === tournamentId);
    return {
      id: tournamentId,
      source: row ? row.source : DB_SOURCE[internal!.source],
      externalId: row?.externalId ?? null,
      sourceSlug: row?.sourceSlug ?? null,
      startsAt: row?.startsAt ?? new Date("2026-11-28T09:00:00Z"),
      endsAt: row?.endsAt ?? new Date("2026-11-28T18:00:00Z"),
      participants: teams.length,
      participantRefs: teams.flatMap((t) => {
        const ref = this.imports.teamExternal.get(t.id);
        return ref ? [ref] : [];
      }),
      phases: stageIds.size,
      matches: matches.length,
      unfinished: matches.filter((m) => !FINISHED.includes(m.status)).length,
      live: matches.filter((m) => LIVE.includes(m.status)).length,
    };
  }

  async upsert(
    tournamentId: string,
    create: Omit<SyncRecord, "tournamentId">,
    patch: SyncPatch,
  ): Promise<SyncRecord> {
    const current = this.records.get(tournamentId) ?? { tournamentId, ...create };
    return this.save({ ...current, ...patch, tournamentId });
  }

  async update(tournamentId: string, patch: SyncPatch): Promise<SyncRecord> {
    const current = this.records.get(tournamentId);
    if (!current) throw new Error("Synchronisation introuvable.");
    return this.save({ ...current, ...patch });
  }

  async listActive(): Promise<SyncRecord[]> {
    return [...this.records.values()]
      .filter((r) => r.enabled && !["finished", "token_rejected", "inactive"].includes(r.status))
      .sort((a, b) => a.tournamentId.localeCompare(b.tournamentId))
      .map((r) => structuredClone(r));
  }

  private save(record: SyncRecord): SyncRecord {
    this.writes += 1;
    this.records.set(record.tournamentId, structuredClone(record));
    return structuredClone(record);
  }
}
