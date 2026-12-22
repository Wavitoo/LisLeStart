import type { ImportStatus } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import type { ForfeitsTransaction } from "../src/forfeits/forfeits.repository";
import {
  ActiveBatchExistsError,
  ImportsRepository,
  type BatchPatch,
  type ImportsTransaction,
  type ImportTeam,
  type NewBatch,
  type StoredBatch,
} from "../src/imports/imports.repository";
import type { MatchesTransaction, StageTeam } from "../src/matches/matches.repository";
import type { QualificationTransaction } from "../src/qualification/qualification.repository";
import type {
  AfterCreate,
  NewTournament,
  StoredTournament,
} from "../src/tournaments/tournaments.repository";
import type { MemoryForfeitsRepository } from "./memory-forfeits";
import { bracketsOf, type MemoryMatchesRepository, type Mutable } from "./memory-matches";
import type { MemoryQualificationRepository } from "./memory-qualification";
import type { MemoryPrisma } from "./support";

type AuditDraft = Parameters<MemoryPrisma["auditLog"]["create"]>[0];

/** Équipe des faux dépôts des matchs, avec les champs de l'import (#47). */
export type MemoryImportTeam = StageTeam & {
  tournamentId: string;
  checkedIn?: boolean;
  origin?: "import";
  externalId?: string | null;
  importBatchId?: string | null;
  nameKey?: string | null;
};

/** Données propres au tournoi que les faux des matchs n'ont pas. */
export interface ImportTournamentInfo {
  capacity: number;
  teamSize: number;
  /** Inscriptions acceptées (#30) ; 0 par défaut. */
  accepted?: number;
  /** Inscriptions hors annulées (#30) ; 0 par défaut. */
  registrations?: number;
}

type ImportsState = Mutable & { importBatches?: StoredBatch[] };

const batchesOf = (state: ImportsState) => (state.importBatches ??= []);

/** Le lot tel que le dépôt le renvoie : sans `activeKey`, copie détachée. */
function publicView(batch: StoredBatch & { activeKey?: string | null }): StoredBatch {
  const view = structuredClone(batch);
  delete view.activeKey;
  return view;
}

/**
 * Lots d'import (#47) en mémoire, sur les données de `MemoryMatchesRepository` : même copie de
 * travail (tout ou rien), même file d'attente, journal d'audit versé au COMMIT. Les transactions
 * de matchs, forfaits et qualifications sont celles des faux de #35, #45 et #43, sur la MÊME copie.
 * Ce qui vit hors de la copie (équipes, tournois) est rétabli si la transaction échoue.
 */
export class MemoryImportsRepository extends ImportsRepository {
  readonly info = new Map<string, ImportTournamentInfo>();
  readonly games = new Set<string>();
  /** Panne simulée après la n-ième saisie d'un résultat (test d'atomicité). */
  failAfterEvents: number | null = null;
  private createdTournaments = 0;

  constructor(
    readonly base: MemoryMatchesRepository,
    readonly forfeits: MemoryForfeitsRepository,
    readonly qualification: MemoryQualificationRepository,
  ) {
    super();
  }

  get teams(): MemoryImportTeam[] {
    return this.base.teams as MemoryImportTeam[];
  }

  batches(): StoredBatch[] {
    return batchesOf(this.base.state as ImportsState);
  }

  transaction<T>(fn: (tx: ImportsTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const audit: AuditDraft[] = [];
      const undo: (() => void)[] = [];
      const matches = (
        this.base as unknown as { tx(state: Mutable, audit: AuditDraft[]): MatchesTransaction }
      ).tx(working, audit);
      const forfeits = (
        this.forfeits as unknown as {
          tx(state: Mutable, matches: MatchesTransaction): ForfeitsTransaction;
        }
      ).tx(working, matches);
      const qualification = (
        this.qualification as unknown as {
          tx(state: Mutable, m: MatchesTransaction, undo: (() => void)[]): QualificationTransaction;
        }
      ).tx(working, matches, undo);
      try {
        const result = await fn(
          this.tx(working as ImportsState, matches, forfeits, qualification, undo),
        );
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

  async findBatch(id: string): Promise<StoredBatch | null> {
    const batch = this.batches().find((b) => b.id === id);
    return batch ? structuredClone(batch) : null;
  }

  async expiredPreviews(now: Date, limit: number): Promise<{ id: string }[]> {
    return this.batches()
      .filter((b) => b.status === "preview" && b.expiresAt.getTime() <= now.getTime())
      .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
      .slice(0, limit)
      .map((b) => ({ id: b.id }));
  }

  /** Faux TournamentsRepository.create : le tournoi rejoint les faux des matchs et de l'import. */
  async createTournament(
    input: NewTournament,
    afterCreate: AfterCreate,
    db?: Prisma.TransactionClient,
  ): Promise<StoredTournament> {
    const id = `tournoi-importe-${++this.createdTournaments}`;
    const stored: StoredTournament = {
      ...input,
      id,
      game: { id: input.gameId, name: "Jeu fictif" },
      source: "internal",
      readOnly: false,
      stages: input.stages.map((stage, index) => ({
        ...stage,
        id: `${id}-phase-${index + 1}`,
        order: index + 1,
      })),
      createdAt: new Date("2026-12-18T10:00:00.000Z"),
    } as unknown as StoredTournament;
    this.base.tournaments.set(id, {
      id,
      gameId: input.gameId,
      source: "internal",
      readOnly: false,
    });
    for (const stage of stored.stages) {
      this.base.stages.set(stage.id, {
        id: stage.id,
        tournamentId: id,
        order: stage.order,
        format: stage.format,
        settings: stage.settings as Record<string, unknown>,
      });
    }
    this.info.set(id, { capacity: input.capacity, teamSize: input.teamSize.max });
    await afterCreate(stored, db!);
    return stored;
  }

  private tx(
    working: ImportsState,
    matches: MatchesTransaction,
    forfeits: ForfeitsTransaction,
    qualification: QualificationTransaction,
    undo: (() => void)[],
  ): ImportsTransaction {
    const base = this.base;
    const stageIds = (tournamentId: string) =>
      new Set(
        [...base.stages.values()].filter((s) => s.tournamentId === tournamentId).map((s) => s.id),
      );
    return {
      db: matches.db,
      matches: {
        ...matches,
        createResultEvent: async (event) => {
          const id = await matches.createResultEvent(event);
          if (this.failAfterEvents !== null && --this.failAfterEvents < 0) {
            throw new Error("Panne simulée pendant la validation de l'import.");
          }
          return id;
        },
      },
      forfeits,
      qualification,
      lockTournament: async (id) => {
        const t = base.tournaments.get(id);
        if (!t) return null;
        const info = this.info.get(id) ?? { capacity: 64, teamSize: 1 };
        return {
          id,
          source: t.source,
          readOnly: t.readOnly,
          gameId: t.gameId,
          capacity: info.capacity,
          teamSize: info.teamSize,
          hasCheckIn: t.hasCheckIn === true,
        };
      },
      teams: async (tournamentId) =>
        this.teams
          .filter((t) => t.tournamentId === tournamentId)
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .map((t): ImportTeam => ({
            id: t.id,
            name: t.name,
            seed: t.seed,
            externalId: t.externalId ?? null,
            checkedIn: t.checkedIn === true,
            origin: t.origin === "import" ? "import" : "registration",
            importBatchId: t.importBatchId ?? null,
          })),
      occupied: async (tournamentId) =>
        (this.info.get(tournamentId)?.accepted ?? 0) +
        this.teams.filter((t) => t.tournamentId === tournamentId && t.origin === "import").length,
      isGenerated: async (tournamentId) => {
        const ids = stageIds(tournamentId);
        return working.matches.some((m) => ids.has(m.stageId));
      },
      hasActivity: async (tournamentId) => {
        const ids = stageIds(tournamentId);
        return (
          (this.info.get(tournamentId)?.registrations ?? 0) > 0 ||
          bracketsOf(working).some((p) => ids.has(p.stageId))
        );
      },
      gameExists: async (gameId) => this.games.has(gameId),
      createTeams: async (tournamentId, batchId, teams) => {
        const ids: string[] = [];
        for (const team of teams) {
          const clash = this.teams.some(
            (t) =>
              t.tournamentId === tournamentId &&
              ((team.externalId !== null && t.externalId === team.externalId) ||
                (t.nameKey !== undefined && t.nameKey !== null && t.nameKey === team.nameKey)),
          );
          if (clash) throw new Error("Contrainte unique violée (faux de la base).");
          const id = base.id("equipe-importee");
          const row: MemoryImportTeam = {
            id,
            tournamentId,
            name: team.name,
            seed: team.seed,
            checkedIn: team.checkedIn,
            origin: "import",
            externalId: team.externalId,
            importBatchId: batchId,
            nameKey: team.nameKey,
          };
          this.teams.push(row);
          undo.push(() => {
            const index = this.teams.indexOf(row);
            if (index >= 0) this.teams.splice(index, 1);
          });
          ids.push(id);
        }
        return ids;
      },
      deleteBatchTeams: async (batchId) => {
        const before = [...this.teams];
        const kept = before.filter((t) => !(t.origin === "import" && t.importBatchId === batchId));
        this.teams.splice(0, this.teams.length, ...kept);
        undo.push(() => this.teams.splice(0, this.teams.length, ...before));
        return before.length - kept.length;
      },
      deleteTournament: async (id) => {
        const tournament = base.tournaments.get(id)!;
        const stages = [...base.stages.values()].filter((s) => s.tournamentId === id);
        const teams = [...this.teams];
        base.tournaments.delete(id);
        for (const s of stages) base.stages.delete(s.id);
        this.teams.splice(0, this.teams.length, ...teams.filter((t) => t.tournamentId !== id));
        undo.push(() => {
          base.tournaments.set(id, tournament);
          for (const s of stages) base.stages.set(s.id, s);
          this.teams.splice(0, this.teams.length, ...teams);
        });
      },
      countPredictions: async (matchIds) =>
        working.predictions.filter((p) => matchIds.includes(p.matchId)).length,
      countBracketPredictions: async (stageId) =>
        bracketsOf(working).filter((p) => p.stageId === stageId).length,
      createBatch: async (batch: NewBatch) => {
        const all = batchesOf(working);
        const active = all.some(
          (b) =>
            b.status === "preview" &&
            (b as StoredBatch & { activeKey?: string }).activeKey === batch.activeKey,
        );
        if (active) throw new ActiveBatchExistsError();
        const stored = {
          ...structuredClone(batch),
          id: base.id("lot"),
          status: "preview" as ImportStatus,
          createdAt: new Date(batch.expiresAt.getTime() - 30 * 60_000),
          committedAt: null,
          cancelledAt: null,
          revertedAt: null,
        };
        all.push(stored);
        return publicView(stored);
      },
      lockBatch: async (id) => {
        const batch = batchesOf(working).find((b) => b.id === id);
        if (!batch) return null;
        return publicView(batch);
      },
      activeBatch: async (activeKey) => {
        const batch = batchesOf(working).find(
          (b) =>
            b.status === "preview" &&
            (b as StoredBatch & { activeKey?: string }).activeKey === activeKey,
        );
        if (!batch) return null;
        return publicView(batch);
      },
      updateBatch: async (id, expected, patch: BatchPatch) => {
        const batch = batchesOf(working).find((b) => b.id === id) as
          (StoredBatch & { activeKey?: string | null }) | undefined;
        if (!batch || batch.status !== expected) return false;
        batch.status = patch.status;
        if (patch.status !== "preview") {
          batch.activeKey = null;
          batch.rows = null;
        }
        if (patch.summary) batch.summary = structuredClone(patch.summary);
        if (patch.committedAt) batch.committedAt = patch.committedAt;
        if (patch.cancelledAt) batch.cancelledAt = patch.cancelledAt;
        if (patch.revertedAt) batch.revertedAt = patch.revertedAt;
        if (patch.tournamentId !== undefined) batch.tournamentId = patch.tournamentId;
        return true;
      },
    };
  }
}
