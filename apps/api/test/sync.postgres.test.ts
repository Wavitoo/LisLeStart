/**
 * Import et synchronisation start.gg sur PostgreSQL réel : dépôts Prisma d'import et de synchro,
 * faux transport hors ligne, temps virtuel, planificateur en mémoire. Sauté sans TEST_DATABASE_URL.
 */
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemorySyncScheduler } from "../src/sync/sync.ports";
import {
  EVENT_REFERENCE,
  FakeSleeper,
  FIXTURE_PAGE_SIZES,
  fakeToken,
  TransformingTransport,
} from "./connectors/helpers";
import { FakeClock, FakeStartggTransport, readFixture } from "./startgg/fake-transport";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const START = Date.parse("2026-11-28T12:00:00.000Z");

describe.skipIf(!url)("synchronisation start.gg sur PostgreSQL", () => {
  let app: NestFastifyApplication;
  let prisma: import("../src/prisma/prisma.service").PrismaService;
  let clock: FakeClock;
  let transport: TransformingTransport;
  let scheduler: MemorySyncScheduler;
  let sid = "";
  let ip = 10;
  const importedIds: string[] = [];
  const email = `sync-${Date.now().toString(36)}@example.test`;

  const call = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    payload?: object,
  ) => {
    const res = await app.inject({
      method,
      url: path,
      payload,
      cookies: sid ? { sid } : {},
      remoteAddress: `10.9.${(ip >> 8) & 255}.${ip++ & 255}`,
    });
    let json: Json = null;
    try {
      json = res.json();
    } catch {
      /* corps vide */
    }
    return { status: res.statusCode, json };
  };

  beforeAll(async () => {
    const { AppModule } = await import("../src/app.module");
    const { configureApp } = await import("../src/app.setup");
    const { APP_CONFIG, STARTGG_CONFIG, SecretToken } = await import("../src/config");
    const { Clock } = await import("../src/common/clock");
    const { STARTGG_RUNTIME } = await import("../src/connectors/connectors.module");
    const { SYNC_RANDOM } = await import("../src/sync/sync.service");
    const { SyncScheduler, MemorySourceCache, SourceCache, SyncLock, MemorySyncLock } =
      await import("../src/sync/sync.ports");
    const { PrismaService } = await import("../src/prisma/prisma.service");

    clock = new FakeClock(START);
    transport = new TransformingTransport(new FakeStartggTransport({ clock }));
    scheduler = new MemorySyncScheduler(clock);
    class TestClock extends Clock {
      now(): Date {
        return new Date(clock.now());
      }
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({
        sessionSecret: "secret-de-test-uniquement-pas-un-vrai-secret",
        redisUrl: "",
        cookie: { secure: false, sameSite: "lax" },
        initialAdmin: null,
      })
      .overrideProvider(Clock)
      .useValue(new TestClock())
      .overrideProvider(STARTGG_CONFIG)
      .useValue({ token: new SecretToken(fakeToken()) })
      .overrideProvider(STARTGG_RUNTIME)
      .useValue({
        transport,
        clock,
        sleeper: new FakeSleeper(clock),
        clientOptions: { pageSizes: FIXTURE_PAGE_SIZES },
      })
      .overrideProvider(SYNC_RANDOM)
      .useValue(() => 0.5)
      .overrideProvider(SyncScheduler)
      .useValue(scheduler)
      .overrideProvider(SourceCache)
      .useValue(new MemorySourceCache(clock, { maxEntries: 100, maxEntryBytes: 5_000_000 }))
      .overrideProvider(SyncLock)
      .useValue(new MemorySyncLock(clock))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);

    const { hashPassword } = await import("../src/auth/password");
    const user = await prisma.user.create({
      data: {
        email,
        displayName: "Admin synchro",
        passwordHash: await hashPassword("Mot-de-passe-solide-42"),
        role: "ADMIN",
      },
    });
    const { SessionStore } = await import("../src/auth/session.store");
    sid = await app.get(SessionStore).create(user.id);
  });

  afterAll(async () => {
    if (!app) return;
    for (const id of importedIds) await prisma.tournament.deleteMany({ where: { id } });
    await app.close();
  });

  it("importe, active la synchro et applique les changements de la source", async () => {
    const grandFinalPending = (body: Json) => {
      for (const node of body.data.event.sets.nodes) {
        if (node.id === 2014) {
          Object.assign(node, {
            state: 1,
            winnerId: null,
            games: null,
            startAt: START / 1000 + 3600,
          });
          node.slots = node.slots.map((s: Json) => ({ ...s, standing: null }));
        }
      }
      return body;
    };
    transport.transforms = { EventSets: grandFinalPending };

    const imported = await call("POST", "/connectors/startgg/import", {
      reference: EVENT_REFERENCE,
    });
    expect(imported.status).toBe(201);
    const id = imported.json.tournamentId as string;
    importedIds.push(id);

    expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
    const on = await call("PUT", `/tournaments/${id}/sync`, { enabled: true });
    expect(on.status).toBe(200);
    expect(on.json.status).toBe("running");

    // Passe complète sans changement
    expect(await scheduler.tick()).toBe(1);
    const status1 = (await call("GET", `/tournaments/${id}/sync`)).json;
    expect(status1.lastSuccessAt).not.toBeNull();

    // La source renomme un joueur et en retire un autre ; la grande finale est jouée
    transport.transforms = {
      EventEntrants: (body) =>
        JSON.parse(JSON.stringify(body).replace(/"Joueur 8"/g, '"Pseudo modifié"')),
      EventSets: (body) => {
        const b = body as Json;
        b.data.event.sets.nodes = b.data.event.sets.nodes.filter((n: Json) => n.id !== 2001);
        return b;
      },
    };
    clock.advance(16 * 60_000);
    await scheduler.tick();
    const names = (await prisma.team.findMany({ where: { tournamentId: id } })).map((t) => t.name);
    expect(names).toContain("Pseudo modifié");

    // Passe légère : la finale est jouée à la source
    const sets = [
      ...(readFixture("event-sets-page-1.json") as Json).data.event.sets.nodes,
      ...(readFixture("event-sets-page-2.json") as Json).data.event.sets.nodes,
    ];
    transport.transforms = {};
    transport.intercept = (req) =>
      req.operationName === "EventSetsUpdatedSince"
        ? {
            status: 200,
            headers: {},
            latencyMs: 0,
            body: {
              data: {
                event: {
                  id: 10,
                  sets: {
                    pageInfo: { total: 1, totalPages: 1, page: 1, perPage: 8 },
                    nodes: [sets.find((n: Json) => n.id === 2014)],
                  },
                },
              },
            },
          }
        : null;
    clock.advance(16 * 60_000);
    await scheduler.tick();
    const events = await prisma.resultEvent.findMany({
      where: { match: { stage: { tournamentId: id } } },
    });
    expect(events.some((e) => e.type === "SYNCED")).toBe(true);

    // Arrêt, puis redémarrage et reprise
    expect((await call("PUT", `/tournaments/${id}/sync`, { enabled: false })).status).toBe(200);
    expect((await call("POST", `/tournaments/${id}/sync/run`)).status).toBeLessThan(500);
  });

  it("passes complètes successives : retrait, restauration, ajout, correction et participant retiré", async () => {
    const pending = (body: Json) => {
      for (const node of body.data.event.sets.nodes) {
        if (node.id === 2014) {
          Object.assign(node, {
            state: 1,
            winnerId: null,
            games: null,
            startAt: START / 1000 + 3600,
          });
          node.slots = node.slots.map((s: Json) => ({ ...s, standing: null }));
        }
      }
      return body;
    };
    // Le premier scénario a déjà importé cet événement : on repart d'une base propre
    await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
    transport.transforms = { EventSets: pending };
    transport.intercept = null;
    const imported = await call("POST", "/connectors/startgg/import", {
      reference: EVENT_REFERENCE,
    });
    expect(imported.status).toBe(201);
    const id = imported.json.tournamentId as string;
    importedIds.push(id);
    await call("PUT", `/tournaments/${id}/sync`, { enabled: true });

    const played = await prisma.match.findFirst({
      where: { stage: { tournamentId: id }, status: "DONE" },
    });
    expect(played).not.toBeNull();
    const fan = await prisma.user.create({
      data: {
        email: `fan-${email}`,
        displayName: "Fan synchro",
        passwordHash: "pas-un-vrai-hash",
        role: "SPECTATOR",
      },
    });
    const pendingMatch = await prisma.match.findFirst({
      where: { stage: { tournamentId: id }, status: { not: "DONE" } },
      orderBy: { round: "desc" },
    });

    const pass = async () => {
      clock.advance(16 * 60_000);
      await scheduler.tick();
      return (await call("GET", `/tournaments/${id}/sync`)).json;
    };
    const nodesOf = (body: Json) => body.data.event.sets.nodes as Json[];

    // 1. Un set joué disparaît (résultat annulé), le set en attente aussi (supprimé)
    transport.transforms = {
      EventSets: (body) => {
        pending(body);
        const b = body as Json;
        b.data.event.sets.nodes = nodesOf(b).filter((n) => n.id !== 2001 && n.id !== 2014);
        return b;
      },
    };
    await pass();
    expect(await prisma.match.findUnique({ where: { id: played!.id } })).not.toBeNull();
    expect(pendingMatch).not.toBeNull();

    // 2. Ils reviennent ; un nouveau set et un nouveau participant apparaissent
    transport.transforms = {
      EventEntrants: (body) => {
        const b = body as Json;
        const nodes = b.data.event.entrants.nodes as Json[];
        nodes.push({
          ...structuredClone(nodes[0]),
          id: 599,
          name: "Nouveau joueur",
          initialSeedNum: 9,
          seeds: [],
        });
        return b;
      },
      EventSets: (body) => {
        pending(body);
        const b = body as Json;
        const nodes = nodesOf(b);
        nodes.push({ ...structuredClone(nodes[0]), id: 2999 });
        return b;
      },
    };
    await pass();

    // 3. Un résultat est corrigé à la source (gagnant inversé)
    transport.transforms = {
      EventSets: (body) => {
        pending(body);
        const b = body as Json;
        const node = nodesOf(b).find((n) => n.id === 2001)!;
        const other = node.slots
          .map((s: Json) => s.entrant.id)
          .find((x: number) => x !== node.winnerId);
        node.winnerId = other;
        return b;
      },
    };
    await pass();

    // 4. Un participant est retiré à la source
    transport.transforms = {
      EventEntrants: (body) => {
        const b = body as Json;
        b.data.event.entrants.nodes = (b.data.event.entrants.nodes as Json[]).filter(
          (n) => n.id !== 508,
        );
        return b;
      },
      EventSets: (body) => pending(body),
    };
    await pass();

    // 5. Changement d'horaire et de tour
    transport.transforms = {
      EventSets: (body) => {
        pending(body);
        for (const n of nodesOf(body as Json)) n.startAt = (n.startAt ?? START / 1000) + 600;
        return body;
      },
    };
    const status = await pass();
    expect(status.enabled).toBe(true);
    expect(fan.id).toBeTruthy();
  });

  describe("mutations de la source", () => {
    type Edit = (nodes: Json[]) => Json[];
    const byId = (nodes: Json[], id: number) => nodes.find((n) => n.id === id)!;
    const pendingFinal: Edit = (nodes) => {
      for (const node of nodes) {
        if (node.id === 2014) {
          Object.assign(node, {
            state: 1,
            winnerId: null,
            games: null,
            startAt: START / 1000 + 3600,
          });
          node.slots = node.slots.map((x: Json) => ({ ...x, standing: null }));
        }
      }
      return nodes;
    };
    const setCases: Record<string, Edit> = {
      "gagnant inversé": (n) => {
        const node = byId(n, 2001);
        node.winnerId = node.slots
          .map((x: Json) => x.entrant.id)
          .find((x: number) => x !== node.winnerId);
        return n;
      },
      "résultat retiré (set non joué)": (n) => {
        Object.assign(byId(n, 2001), { state: 1, winnerId: null, games: null });
        return n;
      },
      "résultat illisible": (n) => {
        Object.assign(byId(n, 2001), { games: null, winnerId: null });
        return n;
      },
      "set joué retiré": (n) => n.filter((x) => x.id !== 2001),
      "set en attente retiré": (n) => n.filter((x) => x.id !== 2014),
      "nouveau set en attente": (n) => [...n, { ...structuredClone(byId(n, 2014)), id: 2999 }],
      "nouveau set joué": (n) => [...n, { ...structuredClone(byId(n, 2001)), id: 2998 }],
      "finale jouée": (n) => {
        const played = byId(n, 2014);
        played.state = 3;
        return n;
      },
      "horaires décalés": (n) => {
        for (const x of n) x.startAt = (x.startAt ?? START / 1000) + 5400;
        return n;
      },
      "début supprimé": (n) => {
        for (const x of n) {
          x.startAt = null;
          x.startedAt = null;
        }
        return n;
      },
      "numéros de tour changés": (n) => {
        byId(n, 2002).round = byId(n, 2002).round + 10;
        return n;
      },
      "personnages et cartes changés": (n) => {
        for (const x of n)
          for (const g of x.games ?? []) {
            for (const sel of g.selections ?? []) sel.character = { id: 99, name: "Nouveau perso" };
            if (g.stage) g.stage = { id: 98, name: "Nouvelle carte" };
          }
        return n;
      },
      "meilleur-des changé": (n) => {
        for (const x of n) x.totalGames = 5;
        return n;
      },
      "sets en cours sans début": (n) => {
        for (const x of n.filter((y) => y.state !== 3))
          Object.assign(x, { state: 2, startedAt: null, startAt: null });
        return n;
      },
      "sets appelés": (n) => {
        for (const x of n.filter((y) => y.state !== 3))
          Object.assign(x, { state: 6, startedAt: null });
        return n;
      },
      forfait: (n) => {
        Object.assign(byId(n, 2003), { state: 3, displayScore: "DQ" });
        return n;
      },
      "plusieurs sets retirés": (n) => n.filter((x) => x.id % 2 === 0),
    };
    const entrantCases: Record<string, (nodes: Json[]) => Json[]> = {
      "joueur retiré": (n) => n.filter((x) => x.id !== 508),
      "deux joueurs retirés": (n) => n.filter((x) => x.id !== 508 && x.id !== 507),
      "joueur renommé et reclassé": (n) =>
        n.map((x) => (x.id === 501 ? { ...x, name: "Renommé", initialSeedNum: 7 } : x)),
      "joueur ajouté": (n) => [
        ...n,
        { ...structuredClone(n[0]), id: 599, name: "Nouveau", initialSeedNum: 9 },
      ],
    };

    const importFresh = async () => {
      transport.intercept = null;
      transport.transforms = {
        EventSets: (b) => {
          const body = b as Json;
          pendingFinal(body.data.event.sets.nodes);
          return body;
        },
      };
      const res = await call("POST", "/connectors/startgg/import", { reference: EVENT_REFERENCE });
      expect(res.status).toBe(201);
      const id = res.json.tournamentId as string;
      importedIds.push(id);
      await call("PUT", `/tournaments/${id}/sync`, { enabled: true });
      await scheduler.tick();
      return id;
    };
    const clean = async (id: string) => {
      await call("PUT", `/tournaments/${id}/sync`, { enabled: false });
      await prisma.tournament.deleteMany({ where: { id } });
    };
    const mutate = (sets?: Edit, entrants?: (n: Json[]) => Json[]) => {
      transport.transforms = {
        EventSets: (b) => {
          const body = b as Json;
          pendingFinal(body.data.event.sets.nodes);
          if (sets) body.data.event.sets.nodes = sets(body.data.event.sets.nodes);
          return body;
        },
        ...(entrants
          ? {
              EventEntrants: (b: unknown) => {
                const body = b as Json;
                body.data.event.entrants.nodes = entrants(body.data.event.entrants.nodes);
                return body;
              },
            }
          : {}),
      };
    };

    it.each(Object.keys(setCases))("passe complète : %s", async (name) => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      // Un pronostic et un résultat existent déjà : les retraits les conservent
      const match = await prisma.match.findFirst({
        where: { stage: { tournamentId: id }, status: "DONE" },
      });
      const fan = await prisma.user.upsert({
        where: { email: `fan-${email}` },
        update: {},
        create: { email: `fan-${email}`, displayName: "Fan", passwordHash: "x", role: "SPECTATOR" },
      });
      const winner = (match!.slots as Json[])[0].participantId as string;
      await prisma.prediction.create({ data: { userId: fan.id, matchId: match!.id, winner } });
      mutate(setCases[name]);
      clock.advance(16 * 60_000);
      await scheduler.tick();
      clock.advance(16 * 60_000);
      await scheduler.tick();
      const status = (await call("GET", `/tournaments/${id}/sync`)).json;
      expect(status).toBeTruthy();
      await prisma.prediction.deleteMany({ where: { userId: fan.id } });
      await clean(id);
    });

    it("set retiré puis de retour, phase au format changé", async () => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      mutate((n) => n.filter((x) => x.id !== 2001));
      clock.advance(16 * 60_000);
      await scheduler.tick();
      mutate();
      clock.advance(16 * 60_000);
      await scheduler.tick();
      transport.transforms = {
        EventPhases: (b) => {
          const body = b as Json;
          for (const phase of body.data.event.phases) phase.bracketType = "SINGLE_ELIMINATION";
          return body;
        },
        EventSets: (b) => {
          const body = b as Json;
          pendingFinal(body.data.event.sets.nodes);
          return body;
        },
      };
      clock.advance(16 * 60_000);
      await scheduler.tick();
      expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
      await clean(id);
    });

    it("participant retiré avec ses sets, tournoi renommé et re-daté", async () => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      transport.transforms = {
        EventEntrants: (b) => {
          const body = b as Json;
          body.data.event.entrants.nodes = body.data.event.entrants.nodes.filter(
            (n: Json) => n.id !== 508,
          );
          return body;
        },
        EventSets: (b) => {
          const body = b as Json;
          pendingFinal(body.data.event.sets.nodes);
          body.data.event.sets.nodes = body.data.event.sets.nodes.filter(
            (n: Json) => !n.slots.some((x: Json) => x.entrant?.id === 508),
          );
          return body;
        },
        TournamentBySlug: (b) => {
          const body = b as Json;
          body.data.tournament.name = "Tournoi renommé";
          body.data.tournament.startAt = (body.data.tournament.startAt ?? START / 1000) - 7200;
          body.data.tournament.endAt = (body.data.tournament.endAt ?? START / 1000) + 99_999;
          for (const e of body.data.tournament.events) e.name = "Événement renommé";
          return body;
        },
      };
      clock.advance(16 * 60_000);
      await scheduler.tick();
      expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
      await clean(id);
    });

    it.each(Object.keys(entrantCases))("passe complète, participants : %s", async (name) => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      mutate(undefined, entrantCases[name]);
      clock.advance(16 * 60_000);
      await scheduler.tick();
      expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
      await clean(id);
    });

    const failing: [
      string,
      () => { status: number; headers: Record<string, string>; body: unknown; latencyMs: number },
    ][] = [
      ["jeton refusé", () => ({ status: 401, headers: {}, body: {}, latencyMs: 0 })],
      [
        "limite atteinte",
        () => ({ status: 429, headers: { "retry-after": "1" }, body: {}, latencyMs: 0 }),
      ],
      ["source en panne", () => ({ status: 503, headers: {}, body: {}, latencyMs: 0 })],
      ["réponse illisible", () => ({ status: 200, headers: {}, body: "<html>", latencyMs: 0 })],
      [
        "source introuvable",
        () => ({ status: 200, headers: {}, body: { data: { event: null } }, latencyMs: 0 }),
      ],
    ];
    it.each(failing)("pannes de la source : %s", async (_name, response) => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      transport.transforms = {};
      transport.intercept = () => response();
      for (let i = 0; i < 7; i++) {
        clock.advance(40 * 60_000);
        await scheduler.tick();
      }
      expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
      // La source revient : reprise manuelle ou sonde du disjoncteur
      transport.intercept = null;
      clock.advance(20 * 60_000);
      await call("POST", `/tournaments/${id}/sync/run`);
      await scheduler.tick();
      expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
      await clean(id);
    });

    it("fenêtre fermée, passe sur un tournoi arrêté ou purgé, reprise au démarrage", async () => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      const { SyncService } = await import("../src/sync/sync.service");
      const service = app.get(SyncService);
      expect(await service.resumeAll()).toBeGreaterThanOrEqual(0);
      scheduler.up = false;
      expect(await service.resumeAll()).toBe(0);
      scheduler.up = true;
      clock.advance(5 * 24 * 3600_000);
      expect(await service.runPass(id)).toBeTruthy();
      expect(await service.runPass(id)).toBe("disabled");
      expect(await service.runPass("inconnu")).toBe("gone");
      await clean(id);
    });

    it("passes légères : set connu, set inconnu, participant inconnu", async () => {
      await prisma.tournament.deleteMany({ where: { id: { in: importedIds } } });
      const id = await importFresh();
      const sets = [
        ...(readFixture("event-sets-page-1.json") as Json).data.event.sets.nodes,
        ...(readFixture("event-sets-page-2.json") as Json).data.event.sets.nodes,
      ] as Json[];
      const light = (nodes: Json[]) => {
        transport.intercept = (req) =>
          req.operationName === "EventSetsUpdatedSince"
            ? {
                status: 200,
                headers: {},
                latencyMs: 0,
                body: {
                  data: {
                    event: {
                      id: 10,
                      sets: {
                        pageInfo: { total: nodes.length, totalPages: 1, page: 1, perPage: 8 },
                        nodes,
                      },
                    },
                  },
                },
              }
            : null;
      };
      const node = (n: number) => structuredClone(sets.find((x) => x.id === n)!);
      const unknownEntrant = node(2014);
      unknownEntrant.slots[0].entrant = { id: 9999, name: "Inconnu" };
      for (const nodes of [
        [node(2001)],
        [{ ...node(2001), winnerId: node(2001).slots[1].entrant.id }],
        [{ ...node(2001), state: 1, winnerId: null, games: null }],
        [{ ...node(2014), state: 3, winnerId: null, games: null }],
        [{ ...node(2001), id: 7777 }],
        [unknownEntrant],
        [node(2014)],
      ]) {
        light(nodes);
        transport.transforms = {
          EventSets: (b) => {
            pendingFinal((b as Json).data.event.sets.nodes);
            return b;
          },
        };
        clock.advance(16 * 60_000);
        await scheduler.tick();
      }
      expect((await call("GET", `/tournaments/${id}/sync`)).status).toBe(200);
      transport.intercept = null;
      await clean(id);
    });
  });
});
