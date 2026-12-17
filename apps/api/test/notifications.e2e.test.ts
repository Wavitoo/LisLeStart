/**
 * Issue #46 : verrou des pronostics face aux changements d'horaire, appel des matchs et
 * notifications (outbox, livraison, push, boîte de réception, appareils). Horloge et
 * planificateur virtuels, faux transport push : aucun réseau externe, aucune attente réelle.
 * Jetons d'appareil et comptes fictifs et évidents.
 */
import type { NotificationNewEvent } from "@lislestart/shared";
import { Logger } from "@nestjs/common";
import { io, type Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_LIMITS } from "../src/notifications/notifications.config";
import { NotificationsService as NotificationsServiceToken } from "../src/notifications/notifications.service";
import { RealtimeService } from "../src/realtime/realtime.service";
import { notificationsOf } from "./memory-schedule";
import { createScheduleEnv, type ScheduleTestEnv } from "./schedule-support";

let env: ScheduleTestEnv;

beforeEach(async () => {
  env = await createScheduleEnv();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await env.close();
});

const at = (hhmm: string) => `2027-01-23T${hhmm}:00.000Z`;
const MIN = 60_000;

const FAKE_TOKEN = (n: number) => `ExponentPushToken[faux-jeton-de-test-${n}]`;

const patchMatch = (matchId: string, body: object) =>
  env.request("PATCH", `/matches/${matchId}/schedule`, body);

/** Match 1.1 avec deux joueurs fictifs (titulaire et remplaçant) d'un côté, un de l'autre. */
async function setup() {
  const seeded = await env.tournament();
  const m11 = env.matchAt(seeded.stageId, 1, 1);
  const [a, b] = m11.slots.map((s) => s.participantId!) as [string, string];
  await env.member("alice", a);
  await env.member("remi", a); // remplaçant : membre de l'équipe lui aussi
  await env.member("bruno", b);
  return { ...seeded, m11, teams: [a, b] as const };
}

const predict = (matchId: string, winnerId: string, as = "spectator") =>
  env.request("PUT", `/matches/${matchId}/prediction`, { winnerId }, as);

describe("invariant : un changement d'horaire ne rouvre jamais un pronostic verrouillé", () => {
  it("horaire reculé après l'heure prévue : le verrou reste à l'heure prévue", async () => {
    const { m11, teams } = await setup();
    env.clock.set(at("13:00"));
    await patchMatch(m11.id, { scheduledAt: at("14:00") });
    expect((await predict(m11.id, teams[0])).statusCode).toBe(200);

    // 14:00 passée : verrouillé par l'heure prévue
    env.clock.set(at("14:00"));
    let res = await predict(m11.id, teams[1]);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "HEURE_PREVUE_ATTEINTE", lockAt: at("14:00") });

    // L'admin recule le match à 16:00 : le verrou est figé à 14:00 (lockedAt), rien ne rouvre
    env.clock.set(at("14:10"));
    res = await patchMatch(m11.id, { scheduledAt: at("16:00") });
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m11).lockedAt).toEqual(new Date(at("14:00")));
    res = await predict(m11.id, teams[1]);
    expect(res.statusCode).toBe(409);
    expect(res.json().lockAt).toBe(at("14:00"));
    const lock = (
      await env.request("GET", `/matches/${m11.id}/prediction`, undefined, "spectator")
    ).json().lock;
    expect(lock).toMatchObject({ open: false, lockAt: at("14:00") });

    // Même par décalage groupé et par horaire de tour
    await env.request("POST", `/stages/${m11.stageId}/schedule/shift`, { minutes: 60 });
    await env.request("PUT", `/stages/${m11.stageId}/schedule/rounds`, {
      tours: [{ round: 1, startsAt: at("18:00") }],
    });
    expect((await predict(m11.id, teams[1])).statusCode).toBe(409);
    // Le pronostic posé avant le verrou est intact
    expect(env.repo.state.predictions.filter((p) => p.matchId === m11.id)).toEqual([
      expect.objectContaining({ winner: teams[0] }),
    ]);
  });

  it("horaire reculé AVANT le verrou : le pronostic reste ouvert jusqu'au nouvel horaire", async () => {
    const { m11, teams } = await setup();
    env.clock.set(at("13:00"));
    await patchMatch(m11.id, { scheduledAt: at("14:00") });
    await patchMatch(m11.id, { scheduledAt: at("16:00") });
    expect(env.current(m11).lockedAt ?? null).toBeNull();
    env.clock.set(at("15:59"));
    expect((await predict(m11.id, teams[1])).statusCode).toBe(200);
    env.clock.set(at("16:00"));
    expect((await predict(m11.id, teams[0])).statusCode).toBe(409);
  });

  it("horaire avancé : le verrou avance aussi", async () => {
    const { m11, teams } = await setup();
    env.clock.set(at("13:00"));
    await patchMatch(m11.id, { scheduledAt: at("16:00") });
    await patchMatch(m11.id, { scheduledAt: at("13:30") });
    env.clock.set(at("13:30"));
    expect((await predict(m11.id, teams[0])).statusCode).toBe(409);
  });

  it("horaire retiré après l'heure prévue : reste verrouillé", async () => {
    const { m11, teams } = await setup();
    env.clock.set(at("13:00"));
    await patchMatch(m11.id, { scheduledAt: at("14:00") });
    env.clock.set(at("14:05"));
    expect((await patchMatch(m11.id, { scheduledAt: null })).statusCode).toBe(200);
    expect(env.current(m11).scheduledAt).toBeNull();
    expect((await predict(m11.id, teams[0])).statusCode).toBe(409);
  });

  it("pronostic d'arbre : la phase reste verrouillée après un recul de son premier match", async () => {
    const { stageId, m11 } = await setup();
    expect(
      (await env.request("PUT", `/stages/${stageId}/prediction-mode`, { mode: "BRACKET" }))
        .statusCode,
    ).toBe(200);
    env.clock.set(at("13:00"));
    await env.request("PUT", `/stages/${stageId}/schedule/rounds`, {
      tours: [{ round: 1, startsAt: at("14:00") }],
    });
    env.clock.set(at("14:01"));
    await env.request("PUT", `/stages/${stageId}/schedule/rounds`, {
      tours: [{ round: 1, startsAt: at("17:00") }],
    });
    expect(env.current(m11).lockedAt).toEqual(new Date(at("14:00")));
    const res = await env.request(
      "GET",
      `/stages/${stageId}/prediction-lock`,
      undefined,
      "spectator",
    );
    expect(res.json()).toMatchObject({ open: false });
  });
});

describe("appel d'un match (critère 3)", () => {
  it("notifie titulaires et remplaçants des deux équipes, statut CALLED, audit", async () => {
    const { tournamentId, m11 } = await setup();
    const station = (
      await env.request("POST", `/tournaments/${tournamentId}/stations`, {
        name: "Table 3",
        kind: "TABLE",
      })
    ).json();
    await patchMatch(m11.id, { scheduledAt: at("10:00") });
    const res = await env.request("POST", `/matches/${m11.id}/call`, { stationId: station.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      reminder: false,
      notified: 3,
      match: {
        matchId: m11.id,
        status: "called",
        called: true,
        calledAt: env.clock.now().toISOString(),
        callCount: 1,
        station: { id: station.id, name: "Table 3" },
      },
    });
    for (const name of ["alice", "remi", "bruno"]) {
      const [n] = notificationsOf(env.notifications, env.ids[name]!, "MATCH_CALLED");
      expect(n, name).toBeDefined();
      expect(n!.payload).toMatchObject({
        matchId: m11.id,
        tournamentId,
        stationName: "Table 3",
        reminder: false,
        callCount: 1,
      });
    }
    expect(notificationsOf(env.notifications, env.ids.spectator!)).toEqual([]);
    expect(env.current(m11).status).toBe("called");
    const audit = env.t.prisma.auditRows.find((r) => r.action === "match.called")!;
    expect(audit).toMatchObject({
      target: `match:${m11.id}`,
      before: { status: "scheduled", callCount: 0 },
      after: { status: "called", callCount: 1, reminder: false, stationId: station.id },
    });
  });

  it("rappel après 5 minutes seulement (heure du serveur), annulation", async () => {
    const { m11 } = await setup();
    expect((await env.request("POST", `/matches/${m11.id}/call`, {})).statusCode).toBe(200);
    env.clock.advance(5 * MIN - 1);
    let res = await env.request("POST", `/matches/${m11.id}/call`, {});
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe("recall_too_soon");
    env.clock.advance(1);
    res = await env.request("POST", `/matches/${m11.id}/call`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ reminder: true, match: { callCount: 2 } });
    const calls = notificationsOf(env.notifications, env.ids.alice!, "MATCH_CALLED");
    expect(calls.map((n) => (n.payload as { reminder: boolean }).reminder)).toEqual([false, true]);

    res = await env.request("DELETE", `/matches/${m11.id}/call`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().match).toMatchObject({ status: "scheduled", called: false });
    expect(notificationsOf(env.notifications, env.ids.bruno!, "MATCH_CALL_CANCELLED")).toHaveLength(
      1,
    );
    expect((await env.request("DELETE", `/matches/${m11.id}/call`)).json().code).toBe("not_called");
  });

  it("refuse un camp inconnu, un match démarré ou terminé ; le lancement reste possible", async () => {
    const { stageId, m11 } = await setup();
    let res = await env.request("POST", `/matches/${env.matchAt(stageId, 2, 1).id}/call`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("participants_unknown");

    await env.request("POST", `/matches/${m11.id}/call`, {});
    // Appelé puis lancé : #54 accepte un match appelé
    expect((await env.request("POST", `/matches/${m11.id}/start`)).statusCode).toBe(200);
    res = await env.request("POST", `/matches/${m11.id}/call`, {});
    expect(res.json().code).toBe("match_started");
    expect((await env.request("POST", `/matches/${m11.id}/call`, {}, "player")).statusCode).toBe(
      403,
    );
  });
});

describe("changement d'horaire (critère 3)", () => {
  it("première planification silencieuse ; changement ≥ 1 min notifié ; < 1 min silencieux", async () => {
    const { m11 } = await setup();
    await patchMatch(m11.id, { scheduledAt: at("10:00") });
    expect(env.notifications.rows).toEqual([]);
    await patchMatch(m11.id, { scheduledAt: "2027-01-23T10:00:30.000Z" });
    expect(env.notifications.rows).toEqual([]);
    const res = await patchMatch(m11.id, { scheduledAt: at("10:45") });
    expect(res.json().notified).toBe(3);
    const [n] = notificationsOf(env.notifications, env.ids.alice!, "MATCH_RESCHEDULED");
    expect(n!.payload).toMatchObject({
      previousScheduledAt: "2027-01-23T10:00:30.000Z",
      scheduledAt: at("10:45"),
      scheduledLabel: "sam. 23 janv. à 11:45",
    });
  });

  it("décalage groupé : un seul résumé par personne", async () => {
    const { stageId } = await setup();
    const m12 = env.matchAt(stageId, 1, 2);
    // alice joue aussi le match 1.2 (cas d'un joueur dans deux équipes fictives)
    env.repo.members.push({ teamId: m12.slots[0]!.participantId!, userId: env.ids.alice! });
    await env.request("PUT", `/stages/${stageId}/schedule/rounds`, {
      tours: [{ round: 1, startsAt: at("10:00") }],
    });
    const res = await env.request("POST", `/stages/${stageId}/schedule/shift`, { minutes: 15 });
    expect(res.statusCode, res.body).toBe(200);
    const digests = notificationsOf(env.notifications, env.ids.alice!, "MATCH_RESCHEDULED_DIGEST");
    expect(digests).toHaveLength(1);
    expect((digests[0]!.payload as { matches: unknown[] }).matches).toHaveLength(2);
    expect(notificationsOf(env.notifications, env.ids.alice!, "MATCH_RESCHEDULED")).toEqual([]);
  });

  it("changement de poste notifié ; aucun envoi pour un tournoi sans membre", async () => {
    const { tournamentId, m11 } = await setup();
    const p1 = (
      await env.request("POST", `/tournaments/${tournamentId}/stations`, { name: "Table 1" })
    ).json().id;
    const p2 = (
      await env.request("POST", `/tournaments/${tournamentId}/stations`, { name: "Table 2" })
    ).json().id;
    await patchMatch(m11.id, { stationId: p1 });
    expect(env.notifications.rows).toEqual([]);
    await patchMatch(m11.id, { stationId: p2 });
    expect(
      notificationsOf(env.notifications, env.ids.bruno!, "MATCH_RESCHEDULED")[0]!.payload,
    ).toMatchObject({
      previousStationName: "Table 1",
      stationName: "Table 2",
    });
  });
});

describe("livraison (outbox)", () => {
  it("socket au premier essai, push, réessais avec backoff, idempotente", async () => {
    const { m11 } = await setup();
    await env.request("POST", "/devices", { token: FAKE_TOKEN(1), platform: "android" }, "alice");
    const emitted = vi.spyOn(env.t.app.get(RealtimeService), "notification");
    env.push.failures = 1;

    await env.request("POST", `/matches/${m11.id}/call`, {});
    await env.scheduler.tick();
    // 3 notifications : socket pour chacune, push pour alice seulement (seul appareil)
    expect(emitted).toHaveBeenCalledTimes(3);
    expect(env.push.sent).toHaveLength(1);
    expect(env.push.sent[0]![0]).toMatchObject({
      token: FAKE_TOKEN(1),
      title: "Ton match est appelé",
    });
    const alice = () => notificationsOf(env.notifications, env.ids.alice!)[0]!;
    expect(alice()).toMatchObject({ deliveredAt: null, attempts: 1 });
    expect(alice().nextAttemptAt).toEqual(new Date(env.clock.now().getTime() + 30_000));

    // Avant le backoff : rien ; après : réessai push sans nouvel événement socket
    await env.t.app.get(NotificationsServiceToken).deliverPending();
    expect(env.push.sent).toHaveLength(1);
    env.clock.advance(30_000);
    await env.t.app.get(NotificationsServiceToken).deliverPending();
    expect(env.push.sent).toHaveLength(2);
    expect(emitted).toHaveBeenCalledTimes(3);
    expect(alice()).toMatchObject({ attempts: 2, deliveredAt: env.clock.now() });
    expect(await env.t.app.get(NotificationsServiceToken).deliverPending()).toBe(0);
  });

  it("abandon du push après le nombre maximal d'essais ; la notification reste lisible", async () => {
    const { m11 } = await setup();
    await env.request("POST", "/devices", { token: FAKE_TOKEN(2), platform: "android" }, "bruno");
    env.push.failures = 1_000;
    await env.request("POST", `/matches/${m11.id}/call`, {});
    const service = env.t.app.get(NotificationsServiceToken);
    for (let i = 0; i < NOTIFICATION_LIMITS.maxAttempts; i++) {
      await service.deliverPending();
      env.clock.advance(NOTIFICATION_LIMITS.backoffMaxMs);
    }
    const n = notificationsOf(env.notifications, env.ids.bruno!)[0]!;
    expect(n.attempts).toBe(NOTIFICATION_LIMITS.maxAttempts);
    expect(n.deliveredAt).not.toBeNull();
    expect(env.push.sent).toHaveLength(NOTIFICATION_LIMITS.maxAttempts);
  });

  it("jeton désinscrit : appareil supprimé ; push désactivé : aucun envoi", async () => {
    const { m11 } = await setup();
    await env.request("POST", "/devices", { token: FAKE_TOKEN(3), platform: "android" }, "alice");
    env.push.unregistered.add(FAKE_TOKEN(3));
    await env.request("POST", `/matches/${m11.id}/call`, {});
    await env.scheduler.tick();
    expect(env.notifications.devices).toEqual([]);

    await env.request("POST", "/devices", { token: FAKE_TOKEN(4), platform: "android" }, "alice");
    env.push.enabled = false;
    env.clock.advance(5 * MIN);
    await env.request("POST", `/matches/${m11.id}/call`, {});
    await env.scheduler.tick();
    expect(env.push.sent).toHaveLength(1);
  });

  it("conservation : purge des notifications de plus de 90 jours", async () => {
    const { m11 } = await setup();
    await env.request("POST", `/matches/${m11.id}/call`, {});
    const service = env.t.app.get(NotificationsServiceToken);
    env.clock.advance(90 * 86_400_000);
    expect(await service.purgeExpired()).toBe(0);
    env.clock.advance(1);
    expect(await service.purgeExpired()).toBe(3);
  });

  it("aucun jeton dans les journaux, l'audit ni les réponses", async () => {
    const { m11 } = await setup();
    // Journaux de Nest (Logger), quel que soit leur affichage
    const logs: string[] = [];
    for (const level of ["log", "warn", "error", "debug", "verbose"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logs.push(JSON.stringify(args));
      });
    }
    const res = await env.request(
      "POST",
      "/devices",
      { token: FAKE_TOKEN(5), platform: "android" },
      "alice",
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain("faux-jeton");
    env.push.unregistered.add(FAKE_TOKEN(5));
    await env.request("POST", `/matches/${m11.id}/call`, {});
    await env.scheduler.tick();
    expect(logs.join("\n")).toContain("devices.removed_invalid"); // journaux bien observés
    expect(logs.join("\n")).not.toContain("faux-jeton");
    expect(JSON.stringify(env.t.prisma.auditRows)).not.toContain("faux-jeton");
  });
});

describe("boîte de réception et appareils", () => {
  it("pagination par curseur, isolation entre utilisateurs, lu / non lu", async () => {
    const { m11 } = await setup();
    for (let i = 0; i < 3; i++) {
      await env.request("POST", `/matches/${m11.id}/call`, {});
      env.clock.advance(5 * MIN);
    }
    let res = await env.request("GET", "/notifications?limit=2", undefined, "alice");
    expect(res.statusCode, res.body).toBe(200);
    const first = res.json();
    expect(first.items).toHaveLength(2);
    expect(first.unreadCount).toBe(3);
    expect(first.items[0].title).toBe("Rappel : ton match est appelé");
    res = await env.request(
      "GET",
      `/notifications?limit=2&cursor=${first.nextCursor}`,
      undefined,
      "alice",
    );
    expect(res.json().items).toHaveLength(1);
    expect(res.json().nextCursor).toBeNull();

    // Le curseur d'alice ne révèle rien à bruno
    res = await env.request("GET", `/notifications?cursor=${first.nextCursor}`, undefined, "bruno");
    expect(res.json().items).toEqual([]);
    // bruno ne peut pas marquer les notifications d'alice
    res = await env.request("POST", "/notifications/read", { ids: [first.items[0].id] }, "bruno");
    expect(res.json()).toEqual({ updated: 0, unreadCount: 3 });

    res = await env.request("POST", "/notifications/read", { ids: [first.items[0].id] }, "alice");
    expect(res.json()).toEqual({ updated: 1, unreadCount: 2 });
    res = await env.request("POST", "/notifications/read", { all: true }, "alice");
    expect(res.json()).toEqual({ updated: 2, unreadCount: 0 });
    expect(
      (await env.request("GET", "/notifications/unread-count", undefined, "alice")).json(),
    ).toEqual({ unreadCount: 0 });
    expect((await env.request("POST", "/notifications/read", {}, "alice")).statusCode).toBe(400);
    expect((await env.request("GET", "/notifications", undefined, null)).statusCode).toBe(401);
  });

  it("appareils : 5 au plus (le plus ancien remplacé), suppression des seuls siens", async () => {
    await setup();
    for (let i = 1; i <= 6; i++) {
      await env.request(
        "POST",
        "/devices",
        { token: FAKE_TOKEN(10 + i), platform: "android" },
        "alice",
      );
      env.clock.advance(MIN);
    }
    const mine = env.notifications.devices.filter((d) => d.userId === env.ids.alice);
    expect(mine.map((d) => d.token)).not.toContain(FAKE_TOKEN(11));
    expect(mine).toHaveLength(5);
    const id = mine[0]!.id;
    expect((await env.request("DELETE", `/devices/${id}`, undefined, "bruno")).statusCode).toBe(
      404,
    );
    expect((await env.request("DELETE", `/devices/${id}`, undefined, "alice")).statusCode).toBe(
      204,
    );
    expect(
      (await env.request("POST", "/devices", { token: "court", platform: "android" }, "alice"))
        .statusCode,
    ).toBe(400);
    expect(
      (await env.request("POST", "/devices", { token: FAKE_TOKEN(1), platform: "ios" }, "alice"))
        .statusCode,
    ).toBe(400);
  });
});

describe("temps réel : salle privée de l'utilisateur", () => {
  const sockets: Socket[] = [];
  afterEach(() => {
    for (const s of sockets.splice(0)) s.disconnect();
  });

  async function connect(sessionId: string): Promise<Socket> {
    const client = io(await env.t.app.getUrl(), {
      transports: ["websocket"],
      extraHeaders: { cookie: `sid=${sessionId}` },
    });
    sockets.push(client);
    await new Promise<void>((resolve, reject) => {
      client.once("connect", resolve);
      client.once("connect_error", reject);
    });
    return client;
  }

  it("seul le destinataire reçoit notification:new", async () => {
    await env.t.app.listen(0, "127.0.0.1");
    const { m11 } = await setup();
    const alice = await connect(env.cookies.alice!);
    const spectator = await connect(env.cookies.spectator!);
    const received: NotificationNewEvent[] = [];
    const leaked: unknown[] = [];
    const got = new Promise<void>((resolve) =>
      alice.on("notification:new", (e) => {
        received.push(e);
        resolve();
      }),
    );
    spectator.on("notification:new", (e) => leaked.push(e));
    await env.request("POST", `/matches/${m11.id}/call`, {});
    await env.scheduler.tick();
    await got;
    // Un aller-retour garantit que tout événement destiné au spectateur serait arrivé
    await spectator.emitWithAck("subscribe", { kind: "match", matchId: m11.id }).catch(() => null);
    expect(received[0]).toMatchObject({ notification: { type: "MATCH_CALLED" }, unreadCount: 1 });
    expect(leaked).toEqual([]);
  });
});
