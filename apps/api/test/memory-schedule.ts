/**
 * Planification et notifications (#46) en mémoire, sur les données de `MemoryMatchesRepository` :
 * même copie de travail (tout ou rien, notifications comprises : patron outbox), même file
 * d'attente, journal d'audit versé au COMMIT. Données fictives uniquement.
 */
import type { NotificationType } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import type { MatchesTransaction } from "../src/matches/matches.repository";
import {
  NotificationsRepository,
  type InboxQuery,
  type NewNotification,
  type StoredDevice,
  type StoredNotification,
} from "../src/notifications/notifications.repository";
import { PushSender, type PushMessage, type PushResult } from "../src/notifications/push";
import {
  ScheduleRepository,
  StationNameTakenError,
  type MatchSchedulePatch,
  type RoundScheduleRow,
  type ScheduleMatchRow,
  type ScheduleTournament,
  type ScheduleTransaction,
  type StationRow,
} from "../src/schedule/schedule.repository";
import type { MemoryMatchesRepository, Mutable } from "./memory-matches";
import type { MemoryPrisma } from "./support";

type AuditDraft = Parameters<MemoryPrisma["auditLog"]["create"]>[0];

export interface MemoryNotificationRow extends StoredNotification {
  dedupeKey: string | null;
  nextAttemptAt: Date | null;
}

/** Ce que #46 ajoute à l'état transactionnel de `MemoryMatchesRepository`. */
export interface MemoryScheduleState {
  /** Champs de match propres à #46 (hors de StoredMatch, pour ne pas changer ses vues). */
  extras: Record<
    string,
    {
      estimatedDurationMinutes: number | null;
      stationId: string | null;
      calledAt: Date | null;
      callCount: number;
    }
  >;
  rounds: RoundScheduleRow[];
  stations: StationRow[];
  notifications: MemoryNotificationRow[];
}

export const scheduleOf = (state: Mutable): MemoryScheduleState =>
  (state.schedule ??= { extras: {}, rounds: [], stations: [], notifications: [] });

/** Réglages de tournoi absents de `MemoryMatchesRepository` (valeurs par défaut sinon). */
export interface MemoryTournamentInfo {
  location: ScheduleTournament["location"];
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  gameMinutes: number | null;
}

const DEFAULT_INFO: MemoryTournamentInfo = {
  location: "onsite",
  startsAt: new Date("2026-12-01T00:00:00.000Z"),
  endsAt: new Date("2027-12-31T00:00:00.000Z"),
  timezone: "Europe/Paris",
  gameMinutes: null,
};

export class MemoryScheduleRepository extends ScheduleRepository {
  readonly info = new Map<string, Partial<MemoryTournamentInfo>>();
  /** Panne simulée juste après l'écriture des notifications (test d'atomicité). */
  failAfterNotifications = false;
  /** Nombre d'appels à lockTournament (le verrou est bien pris). */
  locks = 0;

  constructor(readonly base: MemoryMatchesRepository) {
    super();
  }

  transaction<T>(fn: (tx: ScheduleTransaction) => Promise<T>): Promise<T> {
    return this.base.serialize(async (working) => {
      const audit: AuditDraft[] = [];
      const matches = (
        this.base as unknown as { tx(state: Mutable, audit: AuditDraft[]): MatchesTransaction }
      ).tx(working, audit);
      const result = await fn(this.tx(working, matches.db));
      const flush = (
        this.base as unknown as { flushAudit(audit: AuditDraft[]): Promise<void> }
      ).flushAudit.bind(this.base);
      return { result, commit: () => flush(audit) };
    });
  }

  read<T>(fn: (tx: ScheduleTransaction) => Promise<T>): Promise<T> {
    // Lecture sur une copie : jamais d'écriture visible
    const copy = structuredClone(this.base.state);
    return fn(this.tx(copy, {} as Prisma.TransactionClient));
  }

  private tournamentOf(id: string): ScheduleTournament | null {
    const t = this.base.tournaments.get(id);
    if (!t) return null;
    const info = { ...DEFAULT_INFO, ...this.info.get(id) };
    return {
      id: t.id,
      isPublic: t.isPublic ?? true,
      readOnly: t.readOnly,
      source: t.source,
      location: info.location,
      startsAt: new Date(info.startsAt),
      endsAt: new Date(info.endsAt),
      timezone: info.timezone,
      gameMinutes: info.gameMinutes,
    };
  }

  private tx(working: Mutable, db: Prisma.TransactionClient): ScheduleTransaction {
    const base = this.base;
    const schedule = () => scheduleOf(working);
    const stagesOf = (tournamentId: string) =>
      [...base.stages.values()]
        .filter((s) => s.tournamentId === tournamentId)
        .sort((a, b) => a.order - b.order)
        .map((s) =>
          structuredClone({
            id: s.id,
            tournamentId: s.tournamentId,
            order: s.order,
            format: s.format,
            settings: s.settings,
          }),
        );
    const toRow = (m: Mutable["matches"][number]): ScheduleMatchRow => {
      const extra = schedule().extras[m.id];
      return structuredClone({
        id: m.id,
        stageId: m.stageId,
        round: m.round,
        number: m.number,
        bestOf: m.bestOf,
        status: m.status,
        scheduledAt: m.scheduledAt,
        startedAt: m.startedAt,
        lockedAt: m.lockedAt ?? null,
        scheduleSource: m.scheduleSource ?? null,
        estimatedDurationMinutes: extra?.estimatedDurationMinutes ?? null,
        stationId: extra?.stationId ?? null,
        calledAt: extra?.calledAt ?? null,
        callCount: extra?.callCount ?? 0,
        slots: m.slots,
      });
    };
    const fail = () => {
      if (this.failAfterNotifications) throw new Error("Panne simulée après les notifications.");
    };
    return {
      db,
      outbox: {
        insert: async (rows: NewNotification[]) => {
          const list = schedule().notifications;
          let created = 0;
          for (const r of rows) {
            if (
              r.dedupeKey &&
              list.some((n) => n.userId === r.userId && n.dedupeKey === r.dedupeKey)
            )
              continue;
            list.push({
              id: base.id("notification"),
              userId: r.userId,
              type: r.type,
              payload: structuredClone(r.payload),
              dedupeKey: r.dedupeKey,
              createdAt: new Date(r.createdAt),
              readAt: null,
              deliveredAt: null,
              attempts: 0,
              nextAttemptAt: null,
            });
            created += 1;
          }
          fail();
          return created;
        },
      },
      lockTournament: async (id) => {
        this.locks += 1;
        return this.tournamentOf(id);
      },
      lockStages: async () => undefined,
      tournament: async (id) => this.tournamentOf(id),
      stage: async (id) => {
        const s = base.stages.get(id);
        return s ? stagesOf(s.tournamentId).find((x) => x.id === id)! : null;
      },
      stagesOf: async (tournamentId) => stagesOf(tournamentId),
      tournamentIdOfMatch: async (matchId) => {
        const m = working.matches.find((x) => x.id === matchId);
        return m ? (base.stages.get(m.stageId)?.tournamentId ?? null) : null;
      },
      matchesOf: async (tournamentId) => {
        const order = new Map(stagesOf(tournamentId).map((s) => [s.id, s.order]));
        return working.matches
          .filter((m) => order.has(m.stageId))
          .sort(
            (a, b) =>
              order.get(a.stageId)! - order.get(b.stageId)! ||
              a.round - b.round ||
              a.number - b.number,
          )
          .map(toRow);
      },
      updateMatch: async (id, expected, patch: MatchSchedulePatch) => {
        const m = working.matches.find((x) => x.id === id);
        if (!m || m.status !== expected) return false;
        const extra = (schedule().extras[id] ??= {
          estimatedDurationMinutes: null,
          stationId: null,
          calledAt: null,
          callCount: 0,
        });
        if (patch.status !== undefined) m.status = patch.status;
        if (patch.scheduledAt !== undefined)
          m.scheduledAt = patch.scheduledAt && new Date(patch.scheduledAt);
        if (patch.lockedAt !== undefined) m.lockedAt = patch.lockedAt && new Date(patch.lockedAt);
        if (patch.scheduleSource !== undefined) m.scheduleSource = patch.scheduleSource;
        if (patch.estimatedDurationMinutes !== undefined)
          extra.estimatedDurationMinutes = patch.estimatedDurationMinutes;
        if (patch.stationId !== undefined) extra.stationId = patch.stationId;
        if (patch.calledAt !== undefined)
          extra.calledAt = patch.calledAt && new Date(patch.calledAt);
        if (patch.callCount !== undefined) extra.callCount = patch.callCount;
        return true;
      },
      roundSchedulesOf: async (tournamentId) => {
        const ids = new Set(stagesOf(tournamentId).map((s) => s.id));
        return structuredClone(schedule().rounds.filter((r) => ids.has(r.stageId)));
      },
      upsertRoundSchedules: async (rows) => {
        for (const r of rows) {
          const list = schedule().rounds;
          const i = list.findIndex((x) => x.stageId === r.stageId && x.round === r.round);
          if (i >= 0) list[i] = structuredClone(r);
          else list.push(structuredClone(r));
        }
      },
      deleteRoundSchedules: async (stageId, rounds) => {
        const before = schedule().rounds.length;
        schedule().rounds = schedule().rounds.filter(
          (r) => r.stageId !== stageId || (rounds !== null && !rounds.includes(r.round)),
        );
        return before - schedule().rounds.length;
      },
      stationsOf: async (tournamentId) =>
        structuredClone(
          schedule()
            .stations.filter((s) => s.tournamentId === tournamentId)
            .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
        ),
      createStation: async (station) => {
        const list = schedule().stations;
        if (
          list.some((s) => s.tournamentId === station.tournamentId && s.nameKey === station.nameKey)
        ) {
          throw new StationNameTakenError();
        }
        const row: StationRow = {
          ...station,
          id: base.id("station"),
          createdAt: new Date("2026-12-14T12:00:00.000Z"),
        };
        list.push(row);
        return structuredClone(row);
      },
      updateStation: async (id, patch) => {
        const list = schedule().stations;
        const row = list.find((s) => s.id === id)!;
        if (
          patch.nameKey &&
          list.some(
            (s) =>
              s.id !== id && s.tournamentId === row.tournamentId && s.nameKey === patch.nameKey,
          )
        ) {
          throw new StationNameTakenError();
        }
        Object.assign(row, patch);
        return structuredClone(row);
      },
      deleteStation: async (id) => {
        schedule().stations = schedule().stations.filter((s) => s.id !== id);
        for (const extra of Object.values(schedule().extras)) {
          if (extra.stationId === id) extra.stationId = null; // ON DELETE SET NULL
        }
      },
      membersOf: async (teamIds) =>
        base.members
          .filter((m) => teamIds.includes(m.teamId))
          .map(({ teamId, userId }) => ({ teamId, userId })),
      teamNames: async (teamIds) =>
        new Map(base.teams.filter((t) => teamIds.includes(t.id)).map((t) => [t.id, t.name])),
      teamsOfUser: async (tournamentId, userId) => {
        const teams = new Set(
          base.teams.filter((t) => t.tournamentId === tournamentId).map((t) => t.id),
        );
        return base.members
          .filter((m) => m.userId === userId && teams.has(m.teamId))
          .map((m) => m.teamId);
      },
    };
  }
}

/** Boîte de réception et appareils en mémoire, sur l'état committé de `MemoryMatchesRepository`. */
export class MemoryNotificationsRepository extends NotificationsRepository {
  readonly devices: StoredDevice[] = [];
  private nextDevice = 0;

  constructor(readonly base: MemoryMatchesRepository) {
    super();
  }

  /** Notifications committées (lecture des tests). */
  get rows(): MemoryNotificationRow[] {
    return this.base.state.schedule?.notifications ?? [];
  }

  private write<T>(fn: (rows: MemoryNotificationRow[]) => T): Promise<T> {
    return this.base.serialize(async (working) => ({
      result: fn(scheduleOf(working).notifications),
    }));
  }

  private static stored(n: MemoryNotificationRow): StoredNotification {
    return structuredClone({
      id: n.id,
      userId: n.userId,
      type: n.type,
      payload: n.payload,
      createdAt: n.createdAt,
      readAt: n.readAt,
      deliveredAt: n.deliveredAt,
      attempts: n.attempts,
    });
  }

  async pending(now: Date, limit: number): Promise<StoredNotification[]> {
    return this.rows
      .filter((n) => n.deliveredAt === null && (n.nextAttemptAt === null || n.nextAttemptAt <= now))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(MemoryNotificationsRepository.stored);
  }

  claim(id: string, now: Date, leaseUntil: Date): Promise<boolean> {
    return this.write((rows) => {
      const n = rows.find((x) => x.id === id);
      if (!n || n.deliveredAt !== null || (n.nextAttemptAt !== null && n.nextAttemptAt > now))
        return false;
      n.nextAttemptAt = new Date(leaseUntil);
      return true;
    });
  }

  async markDelivered(id: string, at: Date, attempts: number): Promise<void> {
    await this.write((rows) => {
      const n = rows.find((x) => x.id === id);
      if (!n || n.deliveredAt !== null) return;
      n.deliveredAt = new Date(at);
      n.attempts = attempts;
      n.nextAttemptAt = null;
    });
  }

  async scheduleRetry(id: string, attempts: number, nextAttemptAt: Date): Promise<void> {
    await this.write((rows) => {
      const n = rows.find((x) => x.id === id);
      if (!n || n.deliveredAt !== null) return;
      n.attempts = attempts;
      n.nextAttemptAt = new Date(nextAttemptAt);
    });
  }

  purgeBefore(before: Date): Promise<number> {
    return this.base.serialize(async (working) => {
      const s = scheduleOf(working);
      const count = s.notifications.length;
      s.notifications = s.notifications.filter((n) => n.createdAt >= before);
      return { result: count - s.notifications.length };
    });
  }

  async list({ userId, unreadOnly, cursor, limit }: InboxQuery): Promise<StoredNotification[]> {
    const mine = this.rows
      .filter((n) => n.userId === userId && (!unreadOnly || n.readAt === null))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    let start = 0;
    if (cursor) {
      const after = this.rows.find((n) => n.id === cursor && n.userId === userId);
      if (!after) return [];
      start = mine.findIndex(
        (n) =>
          n.createdAt < after.createdAt ||
          (n.createdAt.getTime() === after.createdAt.getTime() && n.id < after.id),
      );
      if (start < 0) return [];
    }
    return mine.slice(start, start + limit).map(MemoryNotificationsRepository.stored);
  }

  async unreadCount(userId: string): Promise<number> {
    return this.rows.filter((n) => n.userId === userId && n.readAt === null).length;
  }

  markRead(userId: string, ids: string[] | "all", at: Date): Promise<number> {
    return this.write((rows) => {
      let count = 0;
      for (const n of rows) {
        if (n.userId !== userId || n.readAt !== null) continue;
        if (ids !== "all" && !ids.includes(n.id)) continue;
        n.readAt = new Date(at);
        count += 1;
      }
      return count;
    });
  }

  async devicesOf(userId: string): Promise<StoredDevice[]> {
    return structuredClone(
      this.devices
        .filter((d) => d.userId === userId)
        .sort(
          (a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime() || a.id.localeCompare(b.id),
        ),
    );
  }

  async upsertDevice(
    userId: string,
    token: string,
    platform: "ANDROID",
    now: Date,
    max: number,
  ): Promise<StoredDevice> {
    let device = this.devices.find((d) => d.token === token);
    if (device) {
      Object.assign(device, { userId, platform, lastSeenAt: new Date(now) });
    } else {
      device = {
        id: `device-${++this.nextDevice}`,
        userId,
        token,
        platform,
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
      };
      this.devices.push(device);
    }
    const mine = await this.devicesOf(userId);
    const extra = new Set(mine.slice(max).map((d) => d.id));
    for (let i = this.devices.length - 1; i >= 0; i--) {
      if (extra.has(this.devices[i]!.id)) this.devices.splice(i, 1);
    }
    return structuredClone(device);
  }

  async deleteDevice(userId: string, id: string): Promise<boolean> {
    const i = this.devices.findIndex((d) => d.id === id && d.userId === userId);
    if (i < 0) return false;
    this.devices.splice(i, 1);
    return true;
  }

  async deleteTokens(tokens: string[]): Promise<number> {
    const before = this.devices.length;
    for (let i = this.devices.length - 1; i >= 0; i--) {
      if (tokens.includes(this.devices[i]!.token)) this.devices.splice(i, 1);
    }
    return before - this.devices.length;
  }
}

/** Faux transport push : enregistre les envois, jetons refusés et pannes programmables. */
export class FakePushSender extends PushSender {
  enabled = true;
  readonly sent: PushMessage[][] = [];
  /** Jetons désinscrits : renvoyés comme invalides. */
  readonly unregistered = new Set<string>();
  /** Nombre de prochains envois en échec temporaire. */
  failures = 0;

  async send(messages: PushMessage[]): Promise<PushResult> {
    this.sent.push(structuredClone(messages));
    if (this.failures > 0) {
      this.failures -= 1;
      return { invalidTokens: [], retryable: true };
    }
    return {
      invalidTokens: messages.map((m) => m.token).filter((t) => this.unregistered.has(t)),
      retryable: false,
    };
  }
}

/** Notifications d'un type pour un utilisateur (lecture des tests). */
export const notificationsOf = (
  repo: MemoryNotificationsRepository,
  userId: string,
  type?: NotificationType,
): MemoryNotificationRow[] =>
  repo.rows.filter((n) => n.userId === userId && (!type || n.type === type));
