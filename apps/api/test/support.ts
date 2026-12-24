import type { Type } from "@nestjs/common";
import type { FriendGroup } from "@lislestart/shared";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { newSessionId, SessionStore } from "../src/auth/session.store";
import { BadgesRepository, type RecentPredictionRow } from "../src/badges/badges.repository";
import type { BadgeHistory } from "../src/badges/badges.rules";
import {
  EmailTakenError,
  UsersRepository,
  type NewUser,
  type StoredUser,
} from "../src/auth/users.repository";
import { APP_CONFIG, type AppConfig } from "../src/config";
import {
  PredictionsRepository,
  type PredictionCount,
  type StoredFriendPrediction,
  type StoredMatch,
} from "../src/predictions/predictions.repository";
import { GroupsRepository, type MemberPoints } from "../src/groups/groups.repository";
import { PrismaService } from "../src/prisma/prisma.service";
import { RealtimeAccess, type TournamentVisibility } from "../src/realtime/realtime.access";

export class MemorySessionStore extends SessionStore {
  readonly sessions = new Map<string, string>();

  async create(userId: string): Promise<string> {
    const id = newSessionId();
    this.sessions.set(id, userId);
    return id;
  }

  async touch(sessionId: string): Promise<string | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async destroy(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId);
  }
}

export class MemoryUsersRepository extends UsersRepository {
  readonly users: StoredUser[] = [];

  async findByEmail(email: string): Promise<StoredUser | null> {
    return this.users.find((u) => u.email === email) ?? null;
  }

  async findById(id: string): Promise<StoredUser | null> {
    return this.users.find((u) => u.id === id) ?? null;
  }

  async create(user: NewUser): Promise<StoredUser> {
    if (this.users.some((u) => u.email === user.email)) throw new EmailTakenError();
    const stored = { ...user, id: `user-${this.users.length + 1}` };
    this.users.push(stored);
    return stored;
  }
}

interface AuditRow {
  id: string;
  actorId: string;
  action: string;
  target: string;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

/** Sous-ensemble de Prisma utilisé par le journal d'audit : uniquement create et findMany. */
export class MemoryPrisma {
  readonly auditRows: AuditRow[] = [];

  readonly auditLog = {
    create: async ({ data }: { data: Omit<AuditRow, "id" | "createdAt"> }) => {
      const row = { ...data, id: `audit-${this.auditRows.length + 1}`, createdAt: new Date() };
      this.auditRows.push(row);
      return row;
    },
    findMany: async ({
      where,
      take,
    }: {
      where: { target?: string; action?: string };
      take: number;
    }) =>
      this.auditRows
        .filter(
          (r) =>
            (!where.target || r.target === where.target) &&
            (!where.action || r.action === where.action),
        )
        .reverse()
        .slice(0, take),
  };
}

/** Tournois connus du temps réel : identifiant → public ou non ; un match pointe vers son tournoi. */
export class MemoryRealtimeAccess extends RealtimeAccess {
  readonly tournaments = new Map<string, TournamentVisibility>();
  readonly matches = new Map<string, string>();

  async tournament(id: string): Promise<TournamentVisibility | null> {
    return this.tournaments.get(id) ?? null;
  }

  async tournamentOfMatch(matchId: string): Promise<TournamentVisibility | null> {
    const tournamentId = this.matches.get(matchId);
    return tournamentId ? this.tournament(tournamentId) : null;
  }
}

/** Historique résolu par utilisateur (vide par défaut) et titres choisis. */
export class MemoryBadgesRepository extends BadgesRepository {
  readonly histories = new Map<string, BadgeHistory>();
  readonly titles = new Map<string, string | null>();
  readonly recent = new Map<string, RecentPredictionRow[]>();

  async history(userId: string): Promise<BadgeHistory> {
    return this.histories.get(userId) ?? { predictions: [], pickems: [], wins: [] };
  }

  async titleOf(userId: string): Promise<string | null> {
    return this.titles.get(userId) ?? null;
  }

  async setTitle(userId: string, badgeId: string | null): Promise<void> {
    this.titles.set(userId, badgeId);
  }

  async recentPredictions(userId: string, limit: number): Promise<RecentPredictionRow[]> {
    return (this.recent.get(userId) ?? []).slice(0, limit);
  }
}

interface PredictionRow {
  matchId: string;
  userId: string;
  winner: string;
  score: string | null;
}

/** Tournois, matchs, pronostics et groupes d'amis en mémoire, agrégés comme le ferait PostgreSQL. */
export class MemoryPredictionsRepository extends PredictionsRepository {
  readonly tournaments = new Map<string, { isPublic: boolean; matches: StoredMatch[] }>();
  readonly predictions: PredictionRow[] = [];
  readonly groups: { name: string; members: string[] }[] = [];
  readonly names = new Map<string, string>();

  async tournament(id: string) {
    const t = this.tournaments.get(id);
    return t ? { isPublic: t.isPublic } : null;
  }

  async matches(tournamentId: string) {
    return this.tournaments.get(tournamentId)?.matches ?? [];
  }

  private count(matchIds: string[], key: (p: PredictionRow) => string | null): PredictionCount[] {
    const counts = new Map<string, PredictionCount>();
    for (const p of this.predictions) {
      const value = key(p);
      if (!matchIds.includes(p.matchId) || value === null) continue;
      const id = `${p.matchId}|${value}`;
      const entry = counts.get(id) ?? { matchId: p.matchId, value, count: 0 };
      entry.count += 1;
      counts.set(id, entry);
    }
    return [...counts.values()];
  }

  async winnerCounts(matchIds: string[]) {
    return this.count(matchIds, (p) => p.winner);
  }

  async scoreCounts(matchIds: string[]) {
    return this.count(matchIds, (p) => p.score);
  }

  async groupNames(userId: string) {
    return this.groups
      .filter((g) => g.members.includes(userId))
      .map((g) => g.name)
      .sort();
  }

  async friendPredictions(userId: string, matchIds: string[]): Promise<StoredFriendPrediction[]> {
    const mine = this.groups.filter((g) => g.members.includes(userId));
    const visible = new Set([userId, ...mine.flatMap((g) => g.members)]);
    return this.predictions
      .filter((p) => matchIds.includes(p.matchId) && visible.has(p.userId))
      .map((p) => ({ ...p, displayName: this.names.get(p.userId) ?? p.userId }));
  }
}

/** Groupes d'amis en mémoire ; les points de chaque utilisateur se fixent dans `points`. */
export class MemoryGroupsRepository extends GroupsRepository {
  readonly groups: { id: string; name: string; inviteCode: string; members: string[] }[] = [];
  readonly names = new Map<string, string>();
  readonly points = new Map<string, number>();

  private view(g: MemoryGroupsRepository["groups"][number]): FriendGroup {
    return { id: g.id, name: g.name, inviteCode: g.inviteCode, memberCount: g.members.length };
  }

  async create(ownerId: string, name: string, inviteCode: string) {
    const group = { id: `group-${this.groups.length + 1}`, name, inviteCode, members: [ownerId] };
    this.groups.push(group);
    return this.view(group);
  }

  async findByCode(inviteCode: string) {
    const g = this.groups.find((g) => g.inviteCode === inviteCode);
    return g ? this.view(g) : null;
  }

  async findById(id: string) {
    const g = this.groups.find((g) => g.id === id);
    return g ? this.view(g) : null;
  }

  async addMember(groupId: string, userId: string) {
    const g = this.groups.find((g) => g.id === groupId);
    if (g && !g.members.includes(userId)) g.members.push(userId);
  }

  async isMember(groupId: string, userId: string) {
    return this.groups.some((g) => g.id === groupId && g.members.includes(userId));
  }

  async groupsOf(userId: string) {
    return this.groups
      .filter((g) => g.members.includes(userId))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((g) => this.view(g));
  }

  async memberPoints(groupId: string): Promise<MemberPoints[]> {
    const members = this.groups.find((g) => g.id === groupId)?.members ?? [];
    return members.map((userId) => ({
      userId,
      displayName: this.names.get(userId) ?? userId,
      points: this.points.get(userId) ?? 0,
    }));
  }

  /** Tournois publics du faux (id → nom) et leurs points par utilisateur. */
  readonly tournaments = new Map<string, { name: string; points: Map<string, number> }>();
  /** Points par saison (année). */
  readonly seasons = new Map<number, Map<string, number>>();

  async rankingPoints(filter: { tournamentId?: string; year?: number }): Promise<MemberPoints[]> {
    const source = filter.tournamentId
      ? this.tournaments.get(filter.tournamentId)?.points
      : filter.year
        ? this.seasons.get(filter.year)
        : this.points;
    return [...(source ?? new Map<string, number>())].map(([userId, points]) => ({
      userId,
      displayName: this.names.get(userId) ?? userId,
      points,
    }));
  }

  async publicTournamentName(tournamentId: string) {
    return this.tournaments.get(tournamentId)?.name ?? null;
  }
}

export const testConfig: AppConfig = {
  sessionSecret: "secret-de-test-uniquement-pas-un-vrai-secret",
  redisUrl: "redis://test.invalid:6379",
  cookie: { secure: false, sameSite: "lax" },
  initialAdmin: null,
  webProxySecret: null,
};

export interface TestApp {
  app: NestFastifyApplication;
  users: MemoryUsersRepository;
  sessions: MemorySessionStore;
  prisma: MemoryPrisma;
  realtime: MemoryRealtimeAccess;
  badges: MemoryBadgesRepository;
  predictions: MemoryPredictionsRepository;
  groups: MemoryGroupsRepository;
}

/** API complète (gardes, validation, cookies, Socket.IO) sans Redis ni PostgreSQL. */
export async function createTestApp(
  controllers: Type[] = [],
  config: Partial<AppConfig> = {},
  /** Autres fournisseurs à remplacer, par exemple un dépôt en mémoire. */
  overrides: Array<[token: unknown, value: unknown]> = [],
): Promise<TestApp> {
  const users = new MemoryUsersRepository();
  const sessions = new MemorySessionStore();
  const prisma = new MemoryPrisma();
  const realtime = new MemoryRealtimeAccess();
  const badges = new MemoryBadgesRepository();
  const predictions = new MemoryPredictionsRepository();
  const groups = new MemoryGroupsRepository();
  const builder = Test.createTestingModule({ imports: [AppModule], controllers })
    .overrideProvider(APP_CONFIG)
    .useValue({ ...testConfig, ...config })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(UsersRepository)
    .useValue(users)
    .overrideProvider(SessionStore)
    .useValue(sessions)
    .overrideProvider(RealtimeAccess)
    .useValue(realtime)
    .overrideProvider(BadgesRepository)
    .useValue(badges)
    .overrideProvider(PredictionsRepository)
    .useValue(predictions)
    .overrideProvider(GroupsRepository)
    .useValue(groups);
  for (const [token, value] of overrides) builder.overrideProvider(token).useValue(value);
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await configureApp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return { app, users, sessions, prisma, realtime, badges, predictions, groups };
}

/** Valeur du cookie de session posé par une réponse. */
export function sessionCookie(setCookie: string | string[] | undefined): string {
  const header = [setCookie ?? []].flat().find((c) => c.startsWith("sid="));
  if (!header) throw new Error("Aucun cookie de session dans la réponse");
  return header.split(";")[0]!.slice("sid=".length);
}
