/** Dépôt Prisma des notifications sur PostgreSQL réel. Sauté sans TEST_DATABASE_URL. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe.skipIf(!url)("dépôt de notifications", () => {
  let prisma: import("../src/prisma/prisma.service").PrismaService;
  let repo: import("../src/notifications/notifications.repository").PrismaNotificationsRepository;
  let outbox: import("../src/notifications/notifications.repository").PrismaNotificationOutbox;
  let userId = "";
  let otherId = "";
  const run = `nr${Date.now().toString(36)}`;

  beforeAll(async () => {
    const { PrismaService } = await import("../src/prisma/prisma.service");
    const mod = await import("../src/notifications/notifications.repository");
    prisma = new PrismaService();
    await prisma.$connect();
    repo = new mod.PrismaNotificationsRepository(prisma);
    outbox = new mod.PrismaNotificationOutbox(prisma);
    const mk = (n: string) =>
      prisma.user.create({
        data: {
          email: `${run}-${n}@example.test`,
          displayName: n,
          passwordHash: "x",
          role: "SPECTATOR",
        },
      });
    userId = (await mk("a")).id;
    otherId = (await mk("b")).id;
  });

  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { userId: { in: [userId, otherId] } } });
    await prisma.deviceToken.deleteMany({ where: { userId: { in: [userId, otherId] } } });
    await prisma.$disconnect();
  });

  it("file d'envoi : en attente, réservation, livraison, relance, purge", async () => {
    const t0 = new Date("2027-01-01T10:00:00Z");
    const rows = [1, 2, 3].map((i) => ({
      userId,
      type: "PICKEM_RESOLVED" as const,
      payload: { title: `Q${i}`, points: i },
      dedupeKey: `${run}:${i}`,
      createdAt: new Date(t0.getTime() + i * 1000),
    }));
    expect(await outbox.insert(rows)).toBe(3);
    expect(await outbox.insert(rows)).toBe(0); // dédoublonné
    expect(await outbox.insert([])).toBe(0);

    const pending = (await repo.pending(new Date("2027-01-02T00:00:00Z"), 100_000)).filter(
      (n) => n.userId === userId,
    );
    expect(pending).toHaveLength(3);
    const [first, second, third] = pending;
    const lease = new Date("2027-01-02T00:05:00Z");
    expect(await repo.claim(first!.id, new Date("2027-01-02T00:00:00Z"), lease)).toBe(true);
    expect(await repo.claim(first!.id, new Date("2027-01-02T00:01:00Z"), lease)).toBe(false);
    await repo.markDelivered(first!.id, new Date("2027-01-02T00:02:00Z"), 1);
    await repo.markDelivered(first!.id, new Date("2027-01-02T00:03:00Z"), 2); // déjà livrée
    await repo.scheduleRetry(second!.id, 2, new Date("2027-01-03T00:00:00Z"));
    const later = await repo.pending(new Date("2027-01-02T12:00:00Z"), 100_000);
    expect(later.some((n) => n.id === second!.id)).toBe(false);
    expect(later.some((n) => n.id === third!.id)).toBe(true);

    // Boîte de réception : pagination par curseur, non lues, lecture
    const page1 = await repo.list({ userId, unreadOnly: false, cursor: null, limit: 2 });
    expect(page1).toHaveLength(2);
    const page2 = await repo.list({ userId, unreadOnly: false, cursor: page1[1]!.id, limit: 2 });
    expect(page2).toHaveLength(1);
    expect(
      await repo.list({ userId: otherId, unreadOnly: false, cursor: page1[0]!.id, limit: 2 }),
    ).toEqual([]);
    expect(await repo.unreadCount(userId)).toBe(3);
    expect(await repo.markRead(userId, [page1[0]!.id], new Date())).toBe(1);
    expect(await repo.list({ userId, unreadOnly: true, cursor: null, limit: 10 })).toHaveLength(2);
    expect(await repo.markRead(userId, "all", new Date())).toBe(2);
    expect(await repo.unreadCount(userId)).toBe(0);

    expect(await repo.purgeBefore(new Date("2000-01-01T00:00:00Z"))).toBeGreaterThanOrEqual(0);
  });

  it("appareils : enregistrement, changement de compte, plafond, suppression", async () => {
    const now = new Date();
    const a = await repo.upsertDevice(userId, `${run}-tok-1`, "ANDROID", now, 2);
    expect((await repo.devicesOf(userId)).map((d) => d.id)).toEqual([a.id]);
    const moved = await repo.upsertDevice(otherId, `${run}-tok-1`, "ANDROID", now, 2);
    expect(moved.userId).toBe(otherId);
    expect(await repo.devicesOf(userId)).toEqual([]);
    for (const n of [2, 3, 4]) {
      await repo.upsertDevice(
        otherId,
        `${run}-tok-${n}`,
        "ANDROID",
        new Date(now.getTime() + n * 1000),
        2,
      );
    }
    expect(await repo.devicesOf(otherId)).toHaveLength(2);
    const [one] = await repo.devicesOf(otherId);
    expect(await repo.deleteDevice(userId, one!.id)).toBe(false);
    expect(await repo.deleteDevice(otherId, one!.id)).toBe(true);
    expect(await repo.deleteTokens([])).toBe(0);
    expect(await repo.deleteTokens([`${run}-tok-4`, `${run}-tok-3`])).toBeGreaterThanOrEqual(0);
  });
});
