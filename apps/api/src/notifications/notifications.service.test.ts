import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { NOTIFICATION_LIMITS } from "./notifications.config";
import { NotificationsService } from "./notifications.service";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const user = { id: "u1" } as never;

function make(available: boolean) {
  const repo = {
    list: vi.fn(async ({ limit }: { limit: number }) =>
      Array.from({ length: limit }, (_, i) => ({
        id: `n${i}`,
        type: "MATCH_RESULT",
        payload: {},
        createdAt: NOW,
        readAt: null,
      })),
    ),
    unreadCount: vi.fn(async () => 3),
    markRead: vi.fn(async () => 2),
  };
  const scheduler = {
    available: () => available,
    trigger: vi.fn(async () => {
      throw new Error("redis");
    }),
    start: vi.fn(async () => undefined),
    whenAvailable: (listener: () => void) => listener(),
    schedule: vi.fn(async () => undefined),
  };
  const service = new NotificationsService(
    repo as never,
    {} as never,
    {} as never,
    { now: () => NOW } as never,
    scheduler as never,
    {} as never,
  );
  return { service, repo, scheduler };
}

describe("NotificationsService : bornes et pannes", () => {
  it("trop de destinataires : refusé ; doublons fusionnés", async () => {
    const { service } = make(true);
    const outbox = { insert: vi.fn(async (rows: unknown[]) => rows.length) };
    const many = Array.from(
      { length: NOTIFICATION_LIMITS.maxRecipientsPerCall + 1 },
      (_, i) => `u${i}`,
    );
    await expect(service.notify(outbox, many, "MATCH_RESULT" as never, {}, null)).rejects.toThrow(
      /Trop de destinataires/,
    );
    await expect(
      service.notifyEach(
        outbox,
        many.map((userId) => ({ userId, payload: {} })),
        "MATCH_RESULT" as never,
        null,
      ),
    ).rejects.toThrow(/Trop de destinataires/);
    expect(
      await service.notifyEach(
        outbox,
        [
          { userId: "a", payload: {} },
          { userId: "a", payload: {} },
        ],
        "MATCH_RESULT" as never,
        null,
      ),
    ).toBe(1);
  });

  it("livraison immédiate : sans planificateur rien, planificateur en panne sans erreur", async () => {
    const off = make(false);
    await off.service.kick();
    await off.service.onApplicationBootstrap();
    expect(off.scheduler.trigger).not.toHaveBeenCalled();
    expect(off.scheduler.schedule).not.toHaveBeenCalled();
    const on = make(true);
    await expect(on.service.kick()).resolves.toBeUndefined();
  });

  it("boîte paginée ; marquage lu sans cible refusé", async () => {
    const { service } = make(true);
    const page = await service.inbox(user, { unread: false, cursor: null, limit: 2 });
    expect(page).toMatchObject({ nextCursor: "n1", unreadCount: 3 });
    await expect(service.markRead(user, {})).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.markRead(user, { all: true })).toEqual({ updated: 2, unreadCount: 3 });
  });
});
