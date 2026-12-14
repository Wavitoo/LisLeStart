/**
 * Accès à la base pour l'import, la purge et l'anonymisation d'un tournoi importé. Indépendant
 * de la source. Toutes les écritures passent par `transaction` : tout ou rien. Un faux en
 * mémoire le remplace dans les tests (test/connectors/memory-import.ts).
 */
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  PrismaMatchesTransaction,
  toStoredSlots,
  type MatchesTransaction,
  type MatchStatusName,
  type StageFormatName,
  type StoredSlot,
} from "../../matches/matches.repository";
import { PrismaService } from "../../prisma/prisma.service";
import type { ExternalSource } from "../connector.types";

/** Levée quand la contrainte d'unicité (source, identifiant externe) refuse un second import. */
export class DuplicateImportError extends Error {}

export interface NewImportedTournament {
  name: string;
  gameId: string;
  source: ExternalSource;
  externalId: string;
  sourceSlug: string | null;
  startsAt: Date;
  endsAt: Date;
  location: "ONLINE" | "ONSITE";
  teamSize: number;
  capacity: number;
  description: string;
}

export interface NewImportedStage {
  order: number;
  format: StageFormatName;
  externalId: string;
  settings: Prisma.InputJsonValue;
}

export interface NewImportedTeam {
  externalId: string;
  name: string;
  seed: number | null;
}

export interface NewImportedMatch {
  externalId: string;
  round: number;
  number: number;
  bestOf: number;
  status: MatchStatusName;
  scheduledAt: Date | null;
  startedAt: Date | null;
  slots: StoredSlot[];
}

export interface StatDefinitionDraft {
  key: string;
  label: string;
  choices: string[];
}

export interface LockedTournament {
  id: string;
  source: "INTERNAL" | ExternalSource;
  externalId: string | null;
}

/** Comptes de ce qu'une purge supprime (aucun nom). */
export interface PurgeCounts {
  stages: number;
  teams: number;
  matches: number;
  games: number;
  resultEvents: number;
  predictions: number;
  pickemQuestions: number;
}

/** État en base d'un tournoi importé, comparé par la synchronisation (#57) à la source. */
export interface SyncedTournamentState {
  tournament: {
    id: string;
    name: string;
    gameId: string;
    sourceSlug: string | null;
    startsAt: Date;
    endsAt: Date;
  };
  stages: {
    id: string;
    externalId: string | null;
    order: number;
    format: StageFormatName;
    settings: Record<string, unknown>;
  }[];
  teams: {
    id: string;
    externalId: string | null;
    name: string;
    seed: number | null;
    sourceRemovedAt: Date | null;
  }[];
  matches: {
    id: string;
    stageId: string;
    externalId: string | null;
    round: number;
    number: number;
    bestOf: number;
    status: MatchStatusName;
    scheduledAt: Date | null;
    startedAt: Date | null;
    slots: StoredSlot[];
    sourceRemovedAt: Date | null;
    /** Nombre de pronostics et d'événements de résultat (suppression jamais silencieuse). */
    predictions: number;
    events: number;
  }[];
}

/** Champs d'un match importé que la synchronisation peut mettre à jour. */
export interface ImportedMatchPatch {
  round?: number;
  number?: number;
  bestOf?: number;
  status?: MatchStatusName;
  scheduledAt?: Date | null;
  startedAt?: Date | null;
  slots?: StoredSlot[];
  sourceRemovedAt?: Date | null;
}

export interface ImportTransaction {
  /** Client de la transaction (journal d'audit). */
  readonly db: Prisma.TransactionClient;
  /** Opérations des matchs dans la MÊME transaction (événements, recalcul). */
  readonly matches: MatchesTransaction;
  findOrCreateGame(name: string): Promise<{ id: string; created: boolean }>;
  /**
   * Ajoute les statistiques CHOICE manquantes et les choix manquants (listes bornées à `max`).
   * Ne modifie jamais une statistique d'un autre type. Renvoie les clés ignorées.
   */
  ensureChoiceStatistics(
    gameId: string,
    drafts: StatDefinitionDraft[],
    max: number,
  ): Promise<string[]>;
  /** @throws DuplicateImportError (souvent au COMMIT, via `transaction`). */
  createTournament(data: NewImportedTournament): Promise<string>;
  createTeams(tournamentId: string, teams: NewImportedTeam[]): Promise<Map<string, string>>;
  createStage(tournamentId: string, stage: NewImportedStage): Promise<string>;
  createMatches(stageId: string, matches: NewImportedMatch[]): Promise<Map<string, string>>;
  /** Verrou exclusif sur le tournoi ; null s'il n'existe pas. */
  lockTournament(id: string): Promise<LockedTournament | null>;
  purgeCounts(id: string): Promise<PurgeCounts>;
  /** Supprime le tournoi et, en cascade, toutes ses données. */
  deleteTournament(id: string): Promise<void>;
  /** Équipes du tournoi, triées par tête de série puis identifiant. */
  teams(tournamentId: string): Promise<{ id: string; name: string; seed: number | null }[]>;
  renameTeam(teamId: string, name: string): Promise<void>;
  // --- Synchronisation (#57) : mêmes tables, même transaction ---
  /** État complet du tournoi importé, à comparer à la source. */
  syncState(tournamentId: string): Promise<SyncedTournamentState>;
  updateTournament(
    id: string,
    patch: { name?: string; sourceSlug?: string | null; startsAt?: Date; endsAt?: Date },
  ): Promise<void>;
  updateTeam(
    id: string,
    patch: { name?: string; seed?: number | null; sourceRemovedAt?: Date | null },
  ): Promise<void>;
  updateStageSettings(id: string, settings: Prisma.InputJsonValue): Promise<void>;
  updateImportedMatch(id: string, patch: ImportedMatchPatch): Promise<void>;
  /** Supprime un match SANS pronostic ni événement de résultat (vérifié par l'appelant). */
  deleteMatch(id: string): Promise<void>;
}

/** Lecture d'un tournoi importé (route de lecture, attribution). */
export interface ImportedTournamentRecord {
  id: string;
  name: string;
  source: "STARTGG" | "FILE_IMPORT";
  externalId: string | null;
  sourceSlug: string | null;
  readOnly: boolean;
  isPublic: boolean;
  startsAt: Date;
  endsAt: Date;
  location: "ONLINE" | "ONSITE" | "MIXED";
  teamSize: number;
  capacity: number;
  game: { id: string; name: string };
  stages: {
    id: string;
    order: number;
    format: StageFormatName;
    settings: Record<string, unknown>;
  }[];
  teams: { id: string; name: string; seed: number | null }[];
}

export abstract class ImportRepository {
  /** Tournoi déjà importé pour cette source et cet identifiant externe. */
  abstract findBySource(source: ExternalSource, externalId: string): Promise<string | null>;
  abstract findImported(id: string): Promise<ImportedTournamentRecord | null>;
  /** Exécute `fn` dans une transaction : tout ou rien. */
  abstract transaction<T>(fn: (tx: ImportTransaction) => Promise<T>): Promise<T>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Doublon (source, identifiant externe) sur Tournament, et pas sur une autre table. */
function isDuplicateTournament(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const meta = error.meta ?? {};
  const target = Array.isArray(meta.target) ? meta.target.join(",") : String(meta.target ?? "");
  return meta.modelName === "Tournament" || /Tournament_source_externalId/.test(target);
}

type Db = Prisma.TransactionClient;

export class PrismaImportTransaction implements ImportTransaction {
  readonly matches: MatchesTransaction;

  constructor(readonly db: Db) {
    this.matches = new PrismaMatchesTransaction(db);
  }

  async findOrCreateGame(name: string): Promise<{ id: string; created: boolean }> {
    const existing = await this.db.game.findFirst({
      where: { name: { equals: name, mode: "insensitive" } },
      select: { id: true },
      orderBy: { name: "asc" },
    });
    if (existing) return { id: existing.id, created: false };
    // ON CONFLICT DO NOTHING : un import concurrent qui crée le même jeu n'annule pas celui-ci
    const { count } = await this.db.game.createMany({ data: [{ name }], skipDuplicates: true });
    const game = await this.db.game.findFirstOrThrow({
      where: { name: { equals: name, mode: "insensitive" } },
      select: { id: true },
    });
    return { id: game.id, created: count === 1 };
  }

  async ensureChoiceStatistics(
    gameId: string,
    drafts: StatDefinitionDraft[],
    max: number,
  ): Promise<string[]> {
    const skipped: string[] = [];
    for (const draft of drafts) {
      await this.db.statDefinition.createMany({
        data: [{ gameId, key: draft.key, label: draft.label, kind: "CHOICE", choices: [] }],
        skipDuplicates: true,
      });
      const current = await this.db.statDefinition.findUniqueOrThrow({
        where: { gameId_key: { gameId, key: draft.key } },
        select: { id: true, kind: true, choices: true },
      });
      if (current.kind !== "CHOICE") {
        skipped.push(draft.key);
        continue;
      }
      const merged = [...current.choices];
      for (const choice of draft.choices) {
        if (merged.length >= max) break;
        if (!merged.includes(choice)) merged.push(choice);
      }
      if (merged.length !== current.choices.length) {
        await this.db.statDefinition.update({
          where: { id: current.id },
          data: { choices: merged },
        });
      }
    }
    return skipped;
  }

  async createTournament(data: NewImportedTournament): Promise<string> {
    const { id } = await this.db.tournament.create({
      data: {
        name: data.name,
        gameId: data.gameId,
        source: data.source,
        externalId: data.externalId,
        sourceSlug: data.sourceSlug,
        startsAt: data.startsAt,
        endsAt: data.endsAt,
        location: data.location,
        isPublic: true,
        teamSizeMin: data.teamSize,
        teamSize: data.teamSize,
        maxSubs: 0,
        capacity: data.capacity,
        description: data.description,
        readOnly: true,
      },
      select: { id: true },
    });
    return id;
  }

  async createTeams(tournamentId: string, teams: NewImportedTeam[]): Promise<Map<string, string>> {
    if (teams.length > 0) {
      await this.db.team.createMany({
        data: teams.map((t) => ({
          tournamentId,
          externalId: t.externalId,
          name: t.name,
          seed: t.seed,
        })),
      });
    }
    const rows = await this.db.team.findMany({
      where: { tournamentId },
      select: { id: true, externalId: true },
    });
    return new Map(rows.flatMap((r) => (r.externalId ? [[r.externalId, r.id] as const] : [])));
  }

  async createStage(tournamentId: string, stage: NewImportedStage): Promise<string> {
    const { id } = await this.db.stage.create({
      data: {
        tournamentId,
        order: stage.order,
        format: stage.format.toUpperCase() as Prisma.StageCreateInput["format"],
        externalId: stage.externalId,
        settings: stage.settings,
      },
      select: { id: true },
    });
    return id;
  }

  async createMatches(stageId: string, matches: NewImportedMatch[]): Promise<Map<string, string>> {
    if (matches.length > 0) {
      await this.db.match.createMany({
        data: matches.map((m) => ({
          stageId,
          externalId: m.externalId,
          round: m.round,
          number: m.number,
          bestOf: m.bestOf,
          status: m.status.toUpperCase() as Prisma.MatchCreateInput["status"],
          scheduledAt: m.scheduledAt,
          startedAt: m.startedAt,
          slots: m.slots as unknown as Prisma.InputJsonValue,
        })),
      });
    }
    const rows = await this.db.match.findMany({
      where: { stageId },
      select: { id: true, externalId: true },
    });
    return new Map(rows.flatMap((r) => (r.externalId ? [[r.externalId, r.id] as const] : [])));
  }

  async lockTournament(id: string): Promise<LockedTournament | null> {
    // Requête paramétrée : l'identifiant n'est jamais concaténé dans le SQL
    const rows = await this.db.$queryRaw<LockedTournament[]>`
      SELECT id, source::text AS source, "externalId"
      FROM "Tournament" WHERE id = ${id} FOR UPDATE`;
    return rows[0] ?? null;
  }

  async purgeCounts(id: string): Promise<PurgeCounts> {
    const match = { stage: { tournamentId: id } };
    const [stages, teams, matches, games, resultEvents, predictions, pickemQuestions] =
      await Promise.all([
        this.db.stage.count({ where: { tournamentId: id } }),
        this.db.team.count({ where: { tournamentId: id } }),
        this.db.match.count({ where: match }),
        this.db.matchGame.count({ where: { match } }),
        this.db.resultEvent.count({ where: { match } }),
        this.db.prediction.count({ where: { match } }),
        this.db.pickemQuestion.count({ where: { tournamentId: id } }),
      ]);
    return { stages, teams, matches, games, resultEvents, predictions, pickemQuestions };
  }

  async deleteTournament(id: string): Promise<void> {
    // Cascade du schéma : étapes → matchs → manches, événements, pronostics ; équipes ; Pick'em
    await this.db.tournament.delete({ where: { id } });
  }

  teams(tournamentId: string): Promise<{ id: string; name: string; seed: number | null }[]> {
    return this.db.team.findMany({
      where: { tournamentId },
      select: { id: true, name: true, seed: true },
      orderBy: [{ seed: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    });
  }

  async renameTeam(teamId: string, name: string): Promise<void> {
    await this.db.team.update({ where: { id: teamId }, data: { name } });
  }

  async syncState(tournamentId: string): Promise<SyncedTournamentState> {
    const t = await this.db.tournament.findUniqueOrThrow({
      where: { id: tournamentId },
      select: {
        id: true,
        name: true,
        gameId: true,
        sourceSlug: true,
        startsAt: true,
        endsAt: true,
        stages: {
          orderBy: { order: "asc" },
          select: { id: true, externalId: true, order: true, format: true, settings: true },
        },
        teams: {
          orderBy: [{ seed: { sort: "asc", nulls: "last" } }, { id: "asc" }],
          select: { id: true, externalId: true, name: true, seed: true, sourceRemovedAt: true },
        },
      },
    });
    const matches = await this.db.match.findMany({
      where: { stage: { tournamentId } },
      orderBy: [{ stageId: "asc" }, { round: "asc" }, { number: "asc" }],
      select: {
        id: true,
        stageId: true,
        externalId: true,
        round: true,
        number: true,
        bestOf: true,
        status: true,
        scheduledAt: true,
        startedAt: true,
        slots: true,
        sourceRemovedAt: true,
        _count: { select: { predictions: true, events: true } },
      },
    });
    return {
      tournament: {
        id: t.id,
        name: t.name,
        gameId: t.gameId,
        sourceSlug: t.sourceSlug,
        startsAt: t.startsAt,
        endsAt: t.endsAt,
      },
      stages: t.stages.map((st) => ({
        id: st.id,
        externalId: st.externalId,
        order: st.order,
        format: st.format.toLowerCase() as StageFormatName,
        settings: isRecord(st.settings) ? st.settings : {},
      })),
      teams: t.teams,
      matches: matches.map(({ _count, ...m }) => ({
        ...m,
        status: m.status.toLowerCase() as MatchStatusName,
        slots: toStoredSlots(m.slots),
        predictions: _count.predictions,
        events: _count.events,
      })),
    };
  }

  async updateTournament(
    id: string,
    patch: { name?: string; sourceSlug?: string | null; startsAt?: Date; endsAt?: Date },
  ): Promise<void> {
    await this.db.tournament.update({ where: { id }, data: patch });
  }

  async updateTeam(
    id: string,
    patch: { name?: string; seed?: number | null; sourceRemovedAt?: Date | null },
  ): Promise<void> {
    await this.db.team.update({ where: { id }, data: patch });
  }

  async updateStageSettings(id: string, settings: Prisma.InputJsonValue): Promise<void> {
    await this.db.stage.update({ where: { id }, data: { settings } });
  }

  async updateImportedMatch(id: string, patch: ImportedMatchPatch): Promise<void> {
    const { status, slots, ...rest } = patch;
    await this.db.match.update({
      where: { id },
      data: {
        ...rest,
        ...(status ? { status: status.toUpperCase() as Prisma.MatchUpdateInput["status"] } : {}),
        ...(slots ? { slots: slots as unknown as Prisma.InputJsonValue } : {}),
      },
    });
  }

  async deleteMatch(id: string): Promise<void> {
    // Garde-fou : jamais un match avec des pronostics ou des résultats
    const { count } = await this.db.match.deleteMany({
      where: { id, predictions: { none: {} }, events: { none: {} } },
    });
    if (count !== 1) throw new Error("Match importé non supprimable (pronostics ou résultats).");
  }
}

@Injectable()
export class PrismaImportRepository extends ImportRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findBySource(source: ExternalSource, externalId: string): Promise<string | null> {
    const row = await this.prisma.tournament.findUnique({
      where: { source_externalId: { source, externalId } },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async findImported(id: string): Promise<ImportedTournamentRecord | null> {
    const row = await this.prisma.tournament.findUnique({
      where: { id },
      include: {
        game: { select: { id: true, name: true } },
        stages: { orderBy: { order: "asc" } },
        teams: {
          select: { id: true, name: true, seed: true },
          orderBy: [{ seed: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        },
      },
    });
    if (!row || row.source === "INTERNAL") return null;
    return {
      id: row.id,
      name: row.name,
      source: row.source,
      externalId: row.externalId,
      sourceSlug: row.sourceSlug,
      readOnly: row.readOnly,
      isPublic: row.isPublic,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      location: row.location,
      teamSize: row.teamSize,
      capacity: row.capacity,
      game: row.game,
      stages: row.stages.map((s) => ({
        id: s.id,
        order: s.order,
        format: s.format.toLowerCase() as StageFormatName,
        settings: isRecord(s.settings) ? s.settings : {},
      })),
      teams: row.teams,
    };
  }

  async transaction<T>(fn: (tx: ImportTransaction) => Promise<T>): Promise<T> {
    try {
      // Un import écrit quelques milliers de lignes : délai plus long qu'une saisie
      return await this.prisma.$transaction((db) => fn(new PrismaImportTransaction(db)), {
        maxWait: 10_000,
        timeout: 60_000,
      });
    } catch (error) {
      if (isDuplicateTournament(error)) throw new DuplicateImportError();
      throw error;
    }
  }
}
