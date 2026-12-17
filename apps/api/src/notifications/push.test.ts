/**
 * Transport push d'Expo (#46), hors ligne : `fetch` injecté, et le `fetch` global remplacé par
 * une fonction qui échoue (aucun appel réseau réel possible). Jetons fictifs.
 */
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecretToken } from "../config";
import { loadNotificationsConfig } from "./notifications.config";
import {
  DisabledPushSender,
  EXPO_PUSH_URL,
  ExpoPushSender,
  type PushMessage,
  type PushSender,
} from "./push";

const message = (n: number): PushMessage => ({
  token: `ExponentPushToken[faux-jeton-${n}]`,
  title: "Ton match est appelé",
  body: "Match contre Équipe Exemple.",
  data: { notificationId: `n${n}`, type: "MATCH_CALLED" },
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Réseau interdit dans les tests.");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ExpoPushSender", () => {
  it("envoie par lots de 100, avec le jeton d'accès en en-tête", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const sender = new ExpoPushSender(new SecretToken("jeton-acces-fictif"), async (url, init) => {
      calls.push({ url, init });
      const body = JSON.parse(String(init.body)) as unknown[];
      return json(200, { data: body.map(() => ({ status: "ok" })) });
    });
    const result = await sender.send(Array.from({ length: 150 }, (_, i) => message(i)));
    expect(result).toEqual({ invalidTokens: [], retryable: false });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(EXPO_PUSH_URL);
    expect((JSON.parse(String(calls[0]!.init.body)) as unknown[]).length).toBe(100);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      "Bearer jeton-acces-fictif",
    );
    expect(JSON.parse(String(calls[1]!.init.body))[0]).toMatchObject({
      to: message(100).token,
      title: "Ton match est appelé",
      data: { notificationId: "n100" },
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("sans jeton d'accès : aucun en-tête Authorization", async () => {
    let headers: Record<string, string> = {};
    const sender = new ExpoPushSender(null, async (_url, init) => {
      headers = init.headers as Record<string, string>;
      return json(200, { data: [{ status: "ok" }] });
    });
    await sender.send([message(1)]);
    expect(headers).not.toHaveProperty("authorization");
  });

  it("DeviceNotRegistered : jeton invalide ; MessageRateExceeded : à réessayer", async () => {
    const sender = new ExpoPushSender(null, async () =>
      json(200, {
        data: [
          { status: "ok" },
          { status: "error", details: { error: "DeviceNotRegistered" } },
          { status: "error", details: { error: "MessageRateExceeded" } },
        ],
      }),
    );
    expect(await sender.send([message(1), message(2), message(3)])).toEqual({
      invalidTokens: [message(2).token],
      retryable: true,
    });
  });

  it.each([
    [429, true],
    [500, true],
    [503, true],
    [400, false],
    [401, false],
  ])("réponse %i : retryable %s", async (status, retryable) => {
    const sender = new ExpoPushSender(null, async () => json(status, { errors: [] }));
    expect(await sender.send([message(1)])).toEqual({ invalidTokens: [], retryable });
  });

  it("coupure réseau ou réponse illisible : à réessayer, jamais d'exception", async () => {
    const down = new ExpoPushSender(null, async () => {
      throw new TypeError("fetch failed");
    });
    expect(await down.send([message(1)])).toEqual({ invalidTokens: [], retryable: true });
    const garbled = new ExpoPushSender(null, async () => new Response("<html>", { status: 200 }));
    expect(await garbled.send([message(1)])).toEqual({ invalidTokens: [], retryable: true });
  });

  it("ne journalise jamais un jeton d'appareil ni le jeton d'accès", async () => {
    const lines: string[] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    const sender = new ExpoPushSender(new SecretToken("jeton-acces-fictif"), async () =>
      json(200, { data: [{ status: "error", details: { error: "DeviceNotRegistered" } }] }),
    );
    await sender.send([message(1)]);
    await new ExpoPushSender(null, async () => json(503, {})).send([message(2)]);
    expect(lines.length).toBeGreaterThan(0); // le test observe bien les journaux
    const all = lines.join("\n");
    expect(all).not.toContain("faux-jeton");
    expect(all).not.toContain("jeton-acces-fictif");
  });
});

describe("configuration", () => {
  it("push désactivé par défaut ; le transport désactivé n'envoie rien", async () => {
    expect(loadNotificationsConfig({})).toMatchObject({ pushEnabled: false, retentionDays: 90 });
    const sender: PushSender = new DisabledPushSender();
    expect(sender.enabled).toBe(false);
    expect(await sender.send([message(1)])).toEqual({ invalidTokens: [], retryable: false });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("PUSH_ENABLED=true, jeton masqué, conservation bornée", () => {
    const config = loadNotificationsConfig({
      PUSH_ENABLED: "true",
      EXPO_ACCESS_TOKEN: "jeton-acces-fictif",
      NOTIFICATION_RETENTION_DAYS: "30",
    });
    expect(config.pushEnabled).toBe(true);
    expect(String(config.expoAccessToken)).toBe("[jeton masqué]");
    expect(config.retentionDays).toBe(30);
    expect(() => loadNotificationsConfig({ NOTIFICATION_RETENTION_DAYS: "0" })).toThrow();
  });
});
