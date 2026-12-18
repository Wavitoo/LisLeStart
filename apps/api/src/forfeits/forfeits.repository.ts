import { Injectable } from "@nestjs/common";
import type { TeamEventType } from "@lislestart/engine";
import { Prisma } from "@prisma/client";
import {
  PrismaMatchesTransaction,
  type MatchesTransaction,
  type StoredTeamEvent,
} from "../matches/matches.repository";
import type { StageInfo } from "../qualification/qualification.repository";
import { PrismaService } from "../prisma/prisma.service";

/** Événement d'équipe à écrire (#45), en ajout seul. */
export interface NewTeamEvent {
  tournamentId: string;
  /** null : portée tournoi. */
  stageId: string | null;
  teamId: string;
  matchId: string | null;
  type: TeamEventType;
  actorId: string;
  /** Fixée par l'application sous le verrou (horloge du serveur). */
  createdAt: Date;
  payload: Prisma.InputJsonValue;
}

export interface ForfeitTournament {
  id: string;
  source: "internal" | "file_import" | "startgg";
  readOnly: boolean;
}

/**
 * Transaction des forfaits et disqualifications : celle des matchs (même verrou d'étape, même
 * recalcul, même journal d'audit), plus ce qui est propre à #45. Tout ou rien.
 */
export interface ForfeitsTransaction {
  readonly matches: MatchesTransaction;
  readonly db: Prisma.TransactionClient;
  /** Étape d'un match ; null si le match n'existe pas. */
  stageIdOfMatch(matchId: string): Promise<string | null>;
  tournament(id: string): Promise<ForfeitTournament | null>;
  /** Phases du tournoi, par ordre croissant. */
  stagesOf(tournamentId: string): Promise<StageInfo[]>;
  /** Équipe et son tournoi ; null si elle n'existe pas. */
  team(teamId: string): Promise<{ id: string; tournamentId: string } | null>;
  createTeamEvent(event: NewTeamEvent): Promise<StoredTeamEvent>;
}

/** Accès aux données de #45 ; remplacé par un faux en mémoire dans les tests. */
export abstract class ForfeitsRepository {
  abstract transaction<T>(fn: (tx: ForfeitsTransaction) => Promise<T>): Promise<T>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Exportée pour l'import de fichier (#47), qui compose ses transactions sur le même client. */
export class PrismaForfeitsTransaction implements ForfeitsTransaction {
  readonly matches: PrismaMatchesTransaction;

  constructor(readonly db: Prisma.TransactionClient) {
    this.matches = new PrismaMatchesTransaction(db);
  }

  async stageIdOfMatch(matchId: string): Promise<string | null> {
    const row = await this.db.match.findUnique({
      where: { id: matchId },
      select: { stageId: true },
    });
    return row?.stageId ?? null;
  }

  async tournament(id: string): Promise<ForfeitTournament | null> {
    const row = await this.db.tournament.findUnique({
      where: { id },
      select: { id: true, source: true, readOnly: true },
    });
    return row
      ? {
          id: row.id,
          source: row.source.toLowerCase() as ForfeitTournament["source"],
          readOnly: row.readOnly,
        }
      : null;
  }

  async stagesOf(tournamentId: string): Promise<StageInfo[]> {
    const rows = await this.db.stage.findMany({
      where: { tournamentId },
      select: { id: true, order: true, format: true, settings: true },
      orderBy: { order: "asc" },
    });
    return rows.map((r) => ({
      id: r.id,
      order: r.order,
      format: r.format.toLowerCase() as StageInfo["format"],
      settings: isRecord(r.settings) ? r.settings : {},
    }));
  }

  team(teamId: string): Promise<{ id: string; tournamentId: string } | null> {
    return this.db.team.findUnique({
      where: { id: teamId },
      select: { id: true, tournamentId: true },
    });
  }

  async createTeamEvent(event: NewTeamEvent): Promise<StoredTeamEvent> {
    const row = await this.db.competitionEvent.create({
      data: event,
      select: {
        id: true,
        type: true,
        teamId: true,
        stageId: true,
        matchId: true,
        actorId: true,
        createdAt: true,
        payload: true,
      },
    });
    return { ...row, payload: row.payload as unknown };
  }
}

@Injectable()
export class PrismaForfeitsRepository extends ForfeitsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  transaction<T>(fn: (tx: ForfeitsTransaction) => Promise<T>): Promise<T> {
    // Même délai que les saisies : une disqualification de tournoi recalcule plusieurs phases
    return this.prisma.$transaction((db) => fn(new PrismaForfeitsTransaction(db)), {
      maxWait: 10_000,
      timeout: 15_000,
    });
  }
}
