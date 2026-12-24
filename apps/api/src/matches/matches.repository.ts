import type { BracketPointsUpdate } from "./bracket-structure";
import { Injectable } from "@nestjs/common";
import type { ResultEventType, StatDefinitionInput, TeamEventType } from "@lislestart/engine";
import type { BracketPickInput, BracketPickPoints, PredictionMode } from "@lislestart/shared";
import { Prisma, type MatchStatus as DbMatchStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Équipes engagées par la génération d'une étape, et attendues par son seeding manuel : importées
 * (sans inscription) ou acceptées, et présentes au check-in s'il a une fermeture. La vue du
 * back-office (AdminService) s'en sert aussi pour proposer exactement la même liste.
 */
export const stageTeamsWhere = (
  tournamentId: string,
  checkInClosesAt: Date | null | undefined,
): Prisma.TeamWhereInput => ({
  tournamentId,
  OR: [{ registrations: { none: {} } }, { registrations: { some: { status: "ACCEPTED" } } }],
  ...(checkInClosesAt ? { checkedIn: true } : {}),
});

export const MATCH_STATUSES = [
  "scheduled",
  "called",
  "live",
  "disputed",
  "done",
  "forfeit",
] as const;
export type MatchStatusName = (typeof MATCH_STATUSES)[number];

export type StageFormatName =
  "single_elimination" | "double_elimination" | "round_robin" | "swiss" | "free_for_all";

export interface MatchRefJson {
  round: number;
  number: number;
}

/** Contenu d'un élément de `Match.slots` : emplacement du moteur, plus les manches gagnées. */
export interface StoredSlot {
  participantId: string | null;
  /** Seed effectif (rang de 1 à n) dans l'étape. */
  seed: number | null;
  isBye: boolean;
  from: MatchRefJson | null;
  /** Élimination double : l'emplacement reçoit le vainqueur ou le perdant de `from`. */
  fromResult: "winner" | "loser" | null;
  /** Manches gagnées ; null tant que le match n'est pas joué. */
  score: number | null;
}

/**
 * Emplacement décidé vide (#45) : le match source s'est terminé sans vainqueur (double forfait) ;
 * l'adversaire gagne d'office. Gardé dans le JSON de `Match.slots` (clé `isVoid: true`, absente
 * sinon) mais hors de `StoredSlot`, dont le jeu de clés est le contrat commun avec l'import.
 */
export const isVoidSlot = (slot: StoredSlot | Omit<StoredSlot, "score">): boolean =>
  (slot as { isVoid?: unknown }).isVoid === true;

/** Une manche (`MatchGame`) : `result` = scores et vainqueur, `stats` = clé → valeur. */
export interface StoredGame {
  number: number;
  scores: [number, number];
  winnerSlot: 0 | 1;
  stats: Record<string, string | number>;
  /**
   * Manche FFA (#42, #43) : participants du 1er au dernier (`MatchGame.result.ranking`). Absent
   * pour une manche en duel.
   */
  ranking?: string[];
}

export interface StoredMatch {
  id: string;
  stageId: string;
  round: number;
  number: number;
  bestOf: number;
  status: MatchStatusName;
  scheduledAt: Date | null;
  startedAt: Date | null;
  /**
   * Verrou figé des pronostics (#46), posé quand l'horaire change après le verrou. Absent tant
   * qu'il n'y en a pas : la forme des réponses ne change pas.
   */
  lockedAt?: Date | null;
  /** Origine de l'horaire (#46) ; absent tant que le match n'est pas planifié par #46. */
  scheduleSource?: "ROUND" | "MANUAL" | null;
  slots: StoredSlot[];
  games: StoredGame[];
  /**
   * Set supprimé à la source mais gardé (#57) : hors de l'arbre des pronostics d'arbre (#53).
   * Absent pour un match interne ou toujours présent à la source.
   */
  sourceRemovedAt?: Date;
}

/** Étape avec son tournoi, ses matchs et le dernier résultat enregistré de chaque match. */
export interface StageSnapshot {
  id: string;
  order: number;
  format: StageFormatName;
  settings: Record<string, unknown>;
  /** Mode de pronostic (#53) ; absent : MATCH. */
  predictionMode?: PredictionMode;
  tournament: {
    id: string;
    gameId: string;
    source: "internal" | "file_import" | "startgg";
    readOnly: boolean;
    /** Chemin public de l'événement à la source (tournoi importé), pour le lien d'origine. */
    sourceSlug?: string | null;
    /** Plage de check-in réglée (#32) ; absent sinon. */
    hasCheckIn?: boolean;
  };
  /** Triés par tour puis numéro. */
  matches: StoredMatch[];
  /** Tous les `ResultEvent` de l'étape, dans l'ordre chronologique : l'historique (ADR 0005). */
  events: StoredResultEvent[];
  /**
   * Événements d'équipe du tournoi (#45 : disqualifications, réintégrations, retards), dans
   * l'ordre chronologique. Absent quand il n'y en a aucun : la forme ne change pas sinon.
   */
  teamEvents?: StoredTeamEvent[];
}

/** Une ligne `CompetitionEvent` (#45) ; le payload est du JSON, vérifié par le moteur. */
export interface StoredTeamEvent {
  id: string;
  type: TeamEventType;
  teamId: string;
  /** null : portée tournoi. */
  stageId: string | null;
  matchId: string | null;
  actorId: string | null;
  createdAt: Date;
  payload: unknown;
}

export type ResultSourceName = "INTERNAL" | "FILE_IMPORT" | "STARTGG";

/** Une ligne `ResultEvent` ; le payload est du JSON, vérifié par `replayResultEvents`. */
export interface StoredResultEvent {
  id: string;
  matchId: string;
  type: ResultEventType;
  source: ResultSourceName;
  actorId: string | null;
  createdAt: Date;
  payload: unknown;
}

/** Événement avec son auteur, pour la lecture de l'historique. */
export interface ResultEventRecord extends Omit<StoredResultEvent, "actorId"> {
  actor: { id: string; displayName: string } | null;
}

export interface StageTeam {
  id: string;
  name: string;
  seed: number | null;
}

export interface NewMatch {
  round: number;
  number: number;
  bestOf: number;
  status: MatchStatusName;
  slots: StoredSlot[];
}

export interface MatchUpdate {
  status: MatchStatusName;
  slots: StoredSlot[];
  startedAt?: Date;
}

export interface NewResultEvent {
  matchId: string;
  /** null : action automatique (synchronisation d'une source, #57). */
  actorId: string | null;
  /**
   * IMPORTED : résultat lu à la source par un import (#56) ; SYNCED : résultat lu ou corrigé par
   * la synchronisation (#57) ; VOIDED : résultat retiré par la source (#57) ; CONFIRMED :
   * résultat déclaré et confirmé par tous les camps (#44). Toujours en ajout seul.
   */
  type: "ENTERED" | "CONFIRMED" | "CORRECTED" | "IMPORTED" | "SYNCED" | "VOIDED";
  source: "INTERNAL" | "STARTGG" | "FILE_IMPORT";
  /** Fixée par l'application sous le verrou d'étape : voir `nextEventDate`. */
  createdAt: Date;
  payload: Prisma.InputJsonValue;
}

/** Un pronostic match par match, tel que le recalcul en a besoin pour attribuer les points. */
export interface StoredMatchPrediction {
  id: string;
  matchId: string;
  winner: string;
  /** « A-B » dans l'ordre des emplacements. */
  score: string | null;
  points: number | null;
}

/** Un pronostic d'arbre complet (#53), tel que le recalcul en a besoin pour ses points. */
export interface StoredBracketPrediction {
  id: string;
  userId: string;
  picks: BracketPickInput[];
  points: number | null;
  /** Détail enregistré par le dernier recalcul ; null avant le premier. */
  pointsBreakdown: BracketPickPoints[] | null;
}

/** Levée quand une écriture concurrente a déjà créé les matchs ou modifié un match. */
export class ConcurrentWriteError extends Error {}

/** Équipe acceptée qui n'a pas assez de titulaires pour jouer (#31). */
export interface IncompleteTeam {
  id: string;
  name: string;
  starters: number;
  required: number;
}

/**
 * Opérations disponibles dans une transaction de saisie. Tout ce qui est écrit par la transaction
 * (manches, matchs, événement, journal d'audit via `db`) est annulé si une étape échoue.
 */
export interface MatchesTransaction {
  /** Client de la transaction, à passer à `AuditService.record`. */
  readonly db: Prisma.TransactionClient;
  /**
   * Action à exécuter APRÈS le COMMIT (diffusion temps réel) ; jamais lancée si la transaction
   * est annulée. Facultatif : les doubles de test en mémoire l'ignorent.
   */
  afterCommit?(action: () => void): void;
  /**
   * Verrou exclusif sur l'étape jusqu'à la fin de la transaction : les saisies d'une même étape
   * passent l'une après l'autre. Renvoie false si l'étape n'existe pas.
   */
  lockStage(stageId: string): Promise<boolean>;
  loadStage(stageId: string): Promise<StageSnapshot | null>;
  statDefinitions(gameId: string): Promise<StatDefinitionInput[]>;
  /** Identifiants des joueurs (titulaires et remplaçants) des équipes données. */
  playerIds(teamIds: string[]): Promise<string[]>;
  /**
   * Équipes qui participent : inscription acceptée (#30, #31), ou équipe sans inscription
   * (équipe importée ou du jeu de démonstration). Les équipes en attente n'y sont jamais.
   * Tournoi avec check-in (#32) : seulement les équipes qui ont fait leur check-in.
   */
  teams(tournamentId: string): Promise<StageTeam[]>;
  /** Équipes acceptées avec moins de `teamSizeMin` titulaires (#31) : la génération est refusée. */
  incompleteTeams(tournamentId: string): Promise<IncompleteTeam[]>;
  /** @throws ConcurrentWriteError si l'étape a déjà ces matchs. */
  createMatches(stageId: string, matches: NewMatch[]): Promise<void>;
  /** Remplace les manches du match (état dérivé, reconstruit depuis l'historique). */
  replaceGames(matchId: string, games: StoredGame[]): Promise<void>;
  /** Met à jour le match s'il a toujours le statut attendu ; renvoie false sinon. */
  updateMatch(id: string, expectedStatus: MatchStatusName, update: MatchUpdate): Promise<boolean>;
  /** Ajout seul : renvoie l'identifiant de l'événement créé. */
  createResultEvent(event: NewResultEvent): Promise<string>;
  /** Pronostics des matchs donnés (attribution des points par le recalcul). */
  predictionsOf(matchIds: string[]): Promise<StoredMatchPrediction[]>;
  /** Fixe les points de ces pronostics (null : match non résolu). */
  setPredictionPoints(ids: string[], points: number | null): Promise<void>;
  /** Pronostics d'arbre complet de l'étape (#53). */
  bracketPredictionsOf(stageId: string): Promise<StoredBracketPrediction[]>;
  /**
   * Recopie les horaires par tour de l'étape (#46) sur ses matchs non démarrés dont l'horaire
   * n'est pas fixé à la main (génération et regénération). Facultatif : sans planification,
   * rien ne change.
   */
  applyRoundSchedules?(stageId: string): Promise<void>;
  /** Fixe les points et leur détail de pronostics d'arbre (état dérivé du recalcul). */
  setBracketPredictionPoints(updates: readonly BracketPointsUpdate[]): Promise<void>;
}

/** Accès aux matchs ; remplacé par un faux en mémoire dans les tests de bout en bout. */
export abstract class MatchesRepository {
  abstract stageIdOfMatch(matchId: string): Promise<string | null>;
  abstract findStage(stageId: string): Promise<StageSnapshot | null>;
  /** Historique chronologique d'un match ou d'une étape, avec les auteurs. */
  abstract listEvents(
    filter: { matchId: string } | { stageId: string },
  ): Promise<ResultEventRecord[]>;
  /** Exécute `fn` dans une transaction : tout ou rien. */
  abstract transaction<T>(fn: (tx: MatchesTransaction) => Promise<T>): Promise<T>;
}

const isPrismaError = (error: unknown, code: string): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

const toDbStatus = (status: MatchStatusName) => status.toUpperCase() as DbMatchStatus;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toRef = (value: unknown): MatchRefJson | null =>
  isRecord(value) && typeof value.round === "number" && typeof value.number === "number"
    ? { round: value.round, number: value.number }
    : null;

/** `Match.slots` est du JSON : relu champ par champ, sans faire confiance à sa forme. */
export function toStoredSlots(value: unknown): StoredSlot[] {
  if (!Array.isArray(value)) return [];
  return value.map((slot: unknown) => {
    const s = isRecord(slot) ? slot : {};
    return {
      participantId: typeof s.participantId === "string" ? s.participantId : null,
      seed: typeof s.seed === "number" ? s.seed : null,
      isBye: s.isBye === true,
      from: toRef(s.from),
      fromResult: s.fromResult === "winner" || s.fromResult === "loser" ? s.fromResult : null,
      score: typeof s.score === "number" ? s.score : null,
      // Emplacement décidé vide (#45) : relu pour que le recalcul reste idempotent
      ...(s.isVoid === true ? { isVoid: true } : {}),
    } as StoredSlot;
  });
}

function toStoredGame(row: { number: number; result: unknown; stats: unknown }): StoredGame {
  const result = isRecord(row.result) ? row.result : {};
  const scores = Array.isArray(result.scores) ? result.scores : [];
  const stats = isRecord(row.stats) ? row.stats : {};
  const ranking =
    Array.isArray(result.ranking) && result.ranking.every((id) => typeof id === "string")
      ? { ranking: result.ranking as string[] }
      : {};
  return {
    ...ranking,
    number: row.number,
    scores: [Number(scores[0] ?? 0), Number(scores[1] ?? 0)],
    winnerSlot: result.winnerSlot === 1 ? 1 : 0,
    stats: Object.fromEntries(
      Object.entries(stats).filter(
        (entry): entry is [string, string | number] =>
          typeof entry[1] === "string" || typeof entry[1] === "number",
      ),
    ),
  };
}

const matchInclude = {
  games: { orderBy: { number: "asc" } },
} as const satisfies Prisma.MatchInclude;

/** Sans les champs de la source : la forme de l'API ne dépend pas de l'origine du match. */
type MatchRow = Omit<
  Prisma.MatchGetPayload<{ include: typeof matchInclude }>,
  | "externalId"
  | "sourceRemovedAt"
  | "lockedAt"
  | "scheduleSource"
  | "estimatedDurationMinutes"
  | "stationId"
  | "calledAt"
  | "callCount"
> & {
  sourceRemovedAt?: Date | null;
  lockedAt?: Date | null;
  scheduleSource?: "ROUND" | "MANUAL" | null;
};

/** Ligne Prisma → forme de l'API. Exportée pour les tests. */
export function toStoredMatch(row: MatchRow): StoredMatch {
  return {
    id: row.id,
    stageId: row.stageId,
    round: row.round,
    number: row.number,
    bestOf: row.bestOf,
    status: row.status.toLowerCase() as MatchStatusName,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    slots: toStoredSlots(row.slots),
    games: row.games.map(toStoredGame),
    ...(row.sourceRemovedAt ? { sourceRemovedAt: row.sourceRemovedAt } : {}),
    // Planification (#46) : présents seulement quand ils sont fixés
    ...(row.lockedAt ? { lockedAt: row.lockedAt } : {}),
    ...(row.scheduleSource ? { scheduleSource: row.scheduleSource } : {}),
  };
}

type Db = Prisma.TransactionClient;

async function loadStage(db: Db, stageId: string): Promise<StageSnapshot | null> {
  const stage = await db.stage.findUnique({
    where: { id: stageId },
    include: {
      tournament: {
        select: {
          id: true,
          gameId: true,
          source: true,
          readOnly: true,
          sourceSlug: true,
          checkInClosesAt: true,
        },
      },
      matches: { include: matchInclude, orderBy: [{ round: "asc" }, { number: "asc" }] },
    },
  });
  if (!stage) return null;
  const events = await db.resultEvent.findMany({
    where: { match: { stageId } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: eventSelect,
  });
  const teamEvents = await db.competitionEvent.findMany({
    where: { tournamentId: stage.tournament.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: teamEventSelect,
  });
  return {
    id: stage.id,
    order: stage.order,
    format: stage.format.toLowerCase() as StageFormatName,
    settings: isRecord(stage.settings) ? stage.settings : {},
    predictionMode: stage.predictionMode,
    tournament: {
      id: stage.tournament.id,
      gameId: stage.tournament.gameId,
      source: stage.tournament.source.toLowerCase() as StageSnapshot["tournament"]["source"],
      readOnly: stage.tournament.readOnly,
      sourceSlug: stage.tournament.sourceSlug,
      // Seulement quand une plage existe : la forme de l'instantané ne change pas sinon
      ...(stage.tournament.checkInClosesAt ? { hasCheckIn: true } : {}),
    },
    matches: stage.matches.map(toStoredMatch),
    events: events.map((e) => ({ ...e, payload: e.payload as unknown })),
    ...(teamEvents.length > 0
      ? { teamEvents: teamEvents.map((e) => ({ ...e, payload: e.payload as unknown })) }
      : {}),
  };
}

const teamEventSelect = {
  id: true,
  type: true,
  teamId: true,
  stageId: true,
  matchId: true,
  actorId: true,
  createdAt: true,
  payload: true,
} as const satisfies Prisma.CompetitionEventSelect;

const eventSelect = {
  id: true,
  matchId: true,
  type: true,
  source: true,
  actorId: true,
  createdAt: true,
  payload: true,
} as const satisfies Prisma.ResultEventSelect;

const slotsJson = (slots: StoredSlot[]) => slots as unknown as Prisma.InputJsonValue;

/** Pronostics mis à jour par requête lors de l'attribution des points. */
const POINTS_BATCH = 5_000;
const BRACKET_POINTS_BATCH = 1_000;

/** Transaction Prisma interactive. Exportée pour les tests du dépôt. */
export class PrismaMatchesTransaction implements MatchesTransaction {
  readonly commitActions: (() => void)[] = [];

  afterCommit(action: () => void): void {
    this.commitActions.push(action);
  }

  constructor(readonly db: Db) {}

  async lockStage(stageId: string): Promise<boolean> {
    // Requête paramétrée : stageId n'est jamais concaténé dans le SQL
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Stage" WHERE id = ${stageId} FOR UPDATE`;
    return rows.length > 0;
  }

  loadStage(stageId: string): Promise<StageSnapshot | null> {
    return loadStage(this.db, stageId);
  }

  async statDefinitions(gameId: string): Promise<StatDefinitionInput[]> {
    return this.db.statDefinition.findMany({
      where: { gameId },
      select: { key: true, label: true, kind: true, choices: true },
      orderBy: { key: "asc" },
    });
  }

  async playerIds(teamIds: string[]): Promise<string[]> {
    const members = await this.db.teamMember.findMany({
      where: { teamId: { in: teamIds } },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  async teams(tournamentId: string): Promise<StageTeam[]> {
    const tournament = await this.db.tournament.findUnique({
      where: { id: tournamentId },
      select: { checkInClosesAt: true },
    });
    return this.db.team.findMany({
      where: stageTeamsWhere(tournamentId, tournament?.checkInClosesAt),
      select: { id: true, name: true, seed: true },
      orderBy: { id: "asc" },
    });
  }

  async incompleteTeams(tournamentId: string): Promise<IncompleteTeam[]> {
    const tournament = await this.db.tournament.findUnique({
      where: { id: tournamentId },
      select: { teamSizeMin: true },
    });
    if (!tournament) return [];
    const rows = await this.db.team.findMany({
      where: { tournamentId, registrations: { some: { status: "ACCEPTED" } } },
      select: {
        id: true,
        name: true,
        _count: { select: { members: { where: { role: "STARTER" } } } },
      },
      orderBy: { id: "asc" },
    });
    return rows
      .filter((row) => row._count.members < tournament.teamSizeMin)
      .map((row) => ({
        id: row.id,
        name: row.name,
        starters: row._count.members,
        required: tournament.teamSizeMin,
      }));
  }

  async createMatches(stageId: string, matches: NewMatch[]): Promise<void> {
    try {
      await this.db.match.createMany({
        data: matches.map((m) => ({
          stageId,
          round: m.round,
          number: m.number,
          bestOf: m.bestOf,
          status: toDbStatus(m.status),
          slots: slotsJson(m.slots),
        })),
      });
    } catch (error) {
      if (isPrismaError(error, "P2002")) throw new ConcurrentWriteError();
      throw error;
    }
  }

  async replaceGames(matchId: string, games: StoredGame[]): Promise<void> {
    await this.db.matchGame.deleteMany({ where: { matchId } });
    if (games.length === 0) return;
    await this.db.matchGame.createMany({
      data: games.map((g) => ({
        matchId,
        number: g.number,
        result: { scores: g.scores, winnerSlot: g.winnerSlot },
        stats: g.stats,
      })),
    });
  }

  async updateMatch(
    id: string,
    expectedStatus: MatchStatusName,
    { status, slots, startedAt }: MatchUpdate,
  ): Promise<boolean> {
    const { count } = await this.db.match.updateMany({
      where: { id, status: toDbStatus(expectedStatus) },
      data: {
        status: toDbStatus(status),
        slots: slotsJson(slots),
        ...(startedAt ? { startedAt } : {}),
      },
    });
    return count === 1;
  }

  async createResultEvent(event: NewResultEvent): Promise<string> {
    const { id } = await this.db.resultEvent.create({ data: event, select: { id: true } });
    return id;
  }

  predictionsOf(matchIds: string[]): Promise<StoredMatchPrediction[]> {
    if (matchIds.length === 0) return Promise.resolve([]);
    return this.db.prediction.findMany({
      where: { matchId: { in: matchIds } },
      select: { id: true, matchId: true, winner: true, score: true, points: true },
    });
  }

  async setPredictionPoints(ids: string[], points: number | null): Promise<void> {
    // Par paquets : PostgreSQL limite le nombre de paramètres d'une requête
    for (let i = 0; i < ids.length; i += POINTS_BATCH) {
      await this.db.prediction.updateMany({
        where: { id: { in: ids.slice(i, i + POINTS_BATCH) } },
        data: { points },
      });
    }
  }

  async applyRoundSchedules(stageId: string): Promise<void> {
    const rounds = await this.db.roundSchedule.findMany({
      where: { stageId },
      select: { round: true, startsAt: true },
    });
    for (const r of rounds) {
      // Jamais un horaire MANUAL, jamais un match démarré, terminé ou exempt (statut DONE)
      await this.db.match.updateMany({
        where: {
          stageId,
          round: r.round,
          status: "SCHEDULED",
          startedAt: null,
          OR: [{ scheduleSource: null }, { scheduleSource: "ROUND" }],
        },
        data: { scheduledAt: r.startsAt, scheduleSource: "ROUND" },
      });
    }
  }

  async bracketPredictionsOf(stageId: string): Promise<StoredBracketPrediction[]> {
    const rows = await this.db.bracketPrediction.findMany({
      where: { stageId },
      select: { id: true, userId: true, picks: true, points: true, pointsBreakdown: true },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      picks: toBracketPicks(row.picks),
      points: row.points,
      pointsBreakdown: Array.isArray(row.pointsBreakdown)
        ? (row.pointsBreakdown as unknown as BracketPickPoints[])
        : null,
    }));
  }

  async setBracketPredictionPoints(updates: readonly BracketPointsUpdate[]): Promise<void> {
    // Une requête par paquet, pas une par spectateur : le recalcul tient dans la transaction (15 s)
    for (let i = 0; i < updates.length; i += BRACKET_POINTS_BATCH) {
      const rows = updates.slice(i, i + BRACKET_POINTS_BATCH).map((u) => ({
        id: u.id,
        points: u.points,
        breakdown: u.breakdown,
      }));
      await this.db.$executeRaw`
        UPDATE "BracketPrediction" AS b
        SET points = u.points, "pointsBreakdown" = u.breakdown, "updatedAt" = now()
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS u(id text, points int, breakdown jsonb)
        WHERE b.id = u.id`;
    }
  }
}

/** Choix enregistrés (JSON) → liste typée ; une forme inattendue donne une liste vide. */
export function toBracketPicks(value: unknown): BracketPickInput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((p) =>
    isRecord(p) && typeof p.matchId === "string" && typeof p.winnerTeamId === "string"
      ? [{ matchId: p.matchId, winnerTeamId: p.winnerTeamId }]
      : [],
  );
}

@Injectable()
export class PrismaMatchesRepository extends MatchesRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async stageIdOfMatch(matchId: string): Promise<string | null> {
    const row = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: { stageId: true },
    });
    return row?.stageId ?? null;
  }

  findStage(stageId: string): Promise<StageSnapshot | null> {
    return loadStage(this.prisma, stageId);
  }

  async listEvents(
    filter: { matchId: string } | { stageId: string },
  ): Promise<ResultEventRecord[]> {
    const rows = await this.prisma.resultEvent.findMany({
      where:
        "matchId" in filter ? { matchId: filter.matchId } : { match: { stageId: filter.stageId } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { ...eventSelect, actor: { select: { id: true, displayName: true } } },
    });
    return rows.map(({ actorId: _, ...row }) => ({ ...row, payload: row.payload as unknown }));
  }

  transaction<T>(fn: (tx: MatchesTransaction) => Promise<T>): Promise<T> {
    // Délai large : un arbre de 128 places se recalcule en un seul passage, mais avec le verrou
    // les saisies simultanées d'une étape attendent leur tour.
    let tx: PrismaMatchesTransaction | undefined;
    return this.prisma
      .$transaction(
        (db) => {
          tx = new PrismaMatchesTransaction(db);
          return fn(tx);
        },
        { maxWait: 10_000, timeout: 15_000 },
      )
      .then((value) => {
        for (const action of tx?.commitActions ?? []) {
          try {
            action();
          } catch {
            // Une diffusion ratée ne remet jamais en cause un résultat déjà enregistré
          }
        }
        return value;
      });
  }
}
