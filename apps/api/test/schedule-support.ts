/**
 * Support des tests de la planification et des notifications (#46) : application complète
 * (gardes, validation, Socket.IO) sur des dépôts en mémoire, horloge du serveur virtuelle,
 * planificateur virtuel (`tick`), faux transport push. Aucune base, aucun réseau, aucune attente
 * réelle. Comptes et équipes fictifs (example.test).
 */
import type { Role } from "@lislestart/shared";
import { expect } from "vitest";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { MatchStartRepository } from "../src/matches/match-start.repository";
import {
  MatchesRepository,
  type StageFormatName,
  type StoredMatch,
} from "../src/matches/matches.repository";
import {
  NOTIFICATIONS_CONFIG,
  type NotificationsConfig,
} from "../src/notifications/notifications.config";
import { NotificationsRepository } from "../src/notifications/notifications.repository";
import { NOTIFICATIONS_SCHEDULER } from "../src/notifications/notifications.service";
import { PushSender } from "../src/notifications/push";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { ScheduleRepository } from "../src/schedule/schedule.repository";
import { MemorySyncScheduler } from "../src/sync/sync.ports";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchStartRepository } from "./memory-match-start";
import { MemoryMatchesRepository } from "./memory-matches";
import { MemoryQualificationRepository } from "./memory-qualification";
import {
  FakePushSender,
  MemoryNotificationsRepository,
  MemoryScheduleRepository,
  type MemoryTournamentInfo,
} from "./memory-schedule";
import { createTestApp, type TestApp } from "./support";

/** Horloge du serveur fixée ; `advance` fait passer le temps sans attendre. */
export class TestClock extends Clock {
  time = new Date("2027-01-23T08:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
  set(iso: string): void {
    this.time = new Date(iso);
  }
  advance(ms: number): void {
    this.time = new Date(this.time.getTime() + ms);
  }
}

export interface ScheduleTestEnv {
  t: TestApp;
  repo: MemoryMatchesRepository;
  schedule: MemoryScheduleRepository;
  notifications: MemoryNotificationsRepository;
  push: FakePushSender;
  scheduler: MemorySyncScheduler;
  clock: TestClock;
  cookies: Record<string, string>;
  ids: Record<string, string>;
  /** Requête HTTP avec le cookie du compte nommé (null : anonyme). */
  request: (
    method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: object,
    as?: string | null,
  ) => ReturnType<TestApp["app"]["inject"]>;
  /** Tournoi fictif à une phase, matchs générés par l'API (#35). */
  tournament: (options?: TournamentOptions) => Promise<SeededTournament>;
  matchAt: (stageId: string, round: number, number: number) => StoredMatch;
  current: (m: StoredMatch) => StoredMatch;
  /** Ajoute un compte fictif membre d'une équipe. */
  member: (name: string, teamId: string) => Promise<string>;
  close: () => Promise<void>;
}

export interface TournamentOptions {
  teams?: number;
  format?: StageFormatName;
  info?: Partial<MemoryTournamentInfo>;
  isPublic?: boolean;
  source?: "internal" | "startgg";
}

export interface SeededTournament {
  tournamentId: string;
  stageId: string;
  /** Identifiants des équipes, t<n>-<suffixe>. */
  teamIds: string[];
}

export const ROLES: Role[] = ["admin", "player", "spectator"];

export async function createScheduleEnv(
  config: Partial<NotificationsConfig> = {},
): Promise<ScheduleTestEnv> {
  const repo = new MemoryMatchesRepository();
  const schedule = new MemoryScheduleRepository(repo);
  const notifications = new MemoryNotificationsRepository(repo);
  const push = new FakePushSender();
  const clock = new TestClock();
  const scheduler = new MemorySyncScheduler({ now: () => clock.now().getTime() });
  const t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [QualificationRepository, new MemoryQualificationRepository(repo)],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(repo)],
    [MatchStartRepository, new MemoryMatchStartRepository(repo)],
    [ScheduleRepository, schedule],
    [NotificationsRepository, notifications],
    [PushSender, push],
    [NOTIFICATIONS_SCHEDULER, scheduler],
    [
      NOTIFICATIONS_CONFIG,
      { pushEnabled: true, expoAccessToken: null, retentionDays: 90, ...config },
    ],
    [Clock, clock],
  ]);
  repo.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  for (const role of ROLES) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: `Compte ${role}`,
      passwordHash,
      role,
    });
    ids[role] = user.id;
    cookies[role] = await t.sessions.create(user.id);
  }

  const request: ScheduleTestEnv["request"] = (method, url, payload, as = "admin") =>
    t.app.inject({ method, url, payload, cookies: as ? { sid: cookies[as]! } : {} });

  let seq = 0;
  const tournament = async (options: TournamentOptions = {}): Promise<SeededTournament> => {
    const suffix = `${++seq}`;
    const tournamentId = repo.id("tournament");
    repo.tournaments.set(tournamentId, {
      id: tournamentId,
      gameId: "jeu",
      source: "internal",
      readOnly: false,
      isPublic: options.isPublic ?? true,
    });
    schedule.info.set(tournamentId, options.info ?? {});
    const stageId = repo.id("stage");
    repo.stages.set(stageId, {
      id: stageId,
      tournamentId,
      order: 1,
      format: options.format ?? "single_elimination",
      settings: { bestOf: 3 },
    });
    const teamIds: string[] = [];
    for (let i = 1; i <= (options.teams ?? 4); i++) {
      const id = `t${i}-${suffix}`;
      repo.teams.push({ id, tournamentId, name: `Équipe ${i}`, seed: i });
      teamIds.push(id);
    }
    const res = await request("POST", `/stages/${stageId}/matches/generate`);
    expect(res.statusCode, res.body).toBe(201);
    if (options.source === "startgg") {
      repo.tournaments.set(tournamentId, {
        ...repo.tournaments.get(tournamentId)!,
        source: "startgg",
        readOnly: true,
      });
    }
    return { tournamentId, stageId, teamIds };
  };

  const matchAt = (stageId: string, round: number, number: number) =>
    repo.state.matches.find(
      (m) => m.stageId === stageId && m.round === round && m.number === number,
    )!;

  const current = (m: StoredMatch) => repo.state.matches.find((x) => x.id === m.id)!;

  const member = async (name: string, teamId: string) => {
    const user = await t.users.create({
      email: `${name}@example.test`,
      displayName: `Joueur ${name}`,
      passwordHash,
      role: "player",
    });
    repo.members.push({ teamId, userId: user.id });
    ids[name] = user.id;
    cookies[name] = await t.sessions.create(user.id);
    return user.id;
  };

  return {
    t,
    repo,
    schedule,
    notifications,
    push,
    scheduler,
    clock,
    cookies,
    ids,
    request,
    tournament,
    matchAt,
    current,
    member,
    close: () => t.app.close(),
  };
}
