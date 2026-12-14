/**
 * Issue #58 : faux transport start.gg — rejeu exact, refus explicites, pannes simulées, sans réseau.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StartggTransport } from "../../src/connectors/startgg/startgg.transport";
import {
  FakeClock,
  FakeStartggTransport,
  FIXTURES_FORMAT_VERSION,
  loadManifest,
  readFixture,
  simulate,
} from "./fake-transport";
import { useNoNetwork } from "./no-network";
import { STARTGG_QUERIES, type StartggOperationName } from "./queries";

useNoNetwork();

const manifest = loadManifest();
const request = (operationName: StartggOperationName, variables: Record<string, unknown>) => ({
  operationName,
  query: STARTGG_QUERIES[operationName],
  variables,
});
const tournament = (slug = "tournament/tournoi-exemple") => request("TournamentBySlug", { slug });

let clock: FakeClock;
let transport: FakeStartggTransport;
let setTimeoutSpy: ReturnType<typeof vi.spyOn>;
let dateNowSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clock = new FakeClock();
  transport = new FakeStartggTransport({ clock });
  // Aucune attente réelle ni lecture de l'horloge système pendant les tests.
  setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
  dateNowSpy = vi.spyOn(Date, "now");
});

afterEach(() => {
  expect(setTimeoutSpy).not.toHaveBeenCalled();
  expect(dateNowSpy).not.toHaveBeenCalled();
  setTimeoutSpy.mockRestore();
  dateNowSpy.mockRestore();
});

describe("rejeu", () => {
  it.each(manifest.fixtures.map((e) => [e.file, e] as const))(
    "rejoue %s avec son statut et ses en-têtes",
    async (_file, entry) => {
      const response = await transport.execute(
        request(entry.operationName as StartggOperationName, entry.variables),
      );
      expect(response.status).toBe(entry.status);
      expect(response.headers).toEqual(entry.headers);
      expect(response.body).toEqual(readFixture(entry.file));
      expect(response.latencyMs).toBe(0);
    },
  );

  it("ignore l'ordre des clés des variables", async () => {
    const response = await transport.execute(
      request("EventSets", { perPage: 8, page: 2, eventId: 10 }),
    );
    expect(response.body).toEqual(readFixture("event-sets-page-2.json"));
  });

  it("est déterministe et renvoie des copies indépendantes", async () => {
    const a = await transport.execute(tournament());
    (a.body as { data: { tournament: { name: string } } }).data.tournament.name = "modifié";
    const b = await new FakeStartggTransport({ clock: new FakeClock() }).execute(tournament());
    const c = await transport.execute(tournament());
    expect(c).toEqual(b);
    expect((c.body as { data: { tournament: { name: string } } }).data.tournament.name).toBe(
      "Tournoi Exemple",
    );
  });

  it("garde la trace des appels sur l'horloge simulée", async () => {
    await transport.execute(request("EventPhases", { eventId: 10 }));
    expect(transport.calls).toEqual([
      { operationName: "EventPhases", variables: { eventId: 10 }, at: clock.now(), status: 200 },
    ]);
  });

  it("est utilisable à travers l'interface proposée pour #56", async () => {
    const generic: StartggTransport = transport;
    expect((await generic.execute(request("EventPhases", { eventId: 10 }))).status).toBe(200);
  });
});

describe("refus explicites en français", () => {
  it("refuse une opération inconnue et liste les opérations connues", async () => {
    await expect(
      transport.execute({ operationName: "Inconnue", query: "", variables: {} }),
    ).rejects.toThrow(
      /Opération start\.gg inconnue « Inconnue » : aucune fixture enregistrée\. Opérations connues : .*EventSets/,
    );
  });

  it("refuse des variables sans correspondance exacte et montre les variables connues", async () => {
    await expect(
      transport.execute(request("EventSets", { eventId: 10, page: 3, perPage: 8 })),
    ).rejects.toThrow(
      'Aucune fixture start.gg pour l\'opération « EventSets » avec les variables {"eventId":10,"page":3,"perPage":8}',
    );
    await expect(transport.execute(request("EventPhases", { eventId: "10" }))).rejects.toThrow(
      /Variables connues pour cette opération : \{"eventId":10\}/,
    );
    await expect(
      transport.execute(request("EventPhases", { eventId: 10, extra: true })),
    ).rejects.toThrow(/Aucune fixture/);
  });

  it("refuse un manifeste d'une autre version", () => {
    expect(
      () =>
        new FakeStartggTransport({
          manifest: { ...manifest, version: FIXTURES_FORMAT_VERSION + 1 },
        }),
    ).toThrow(/Version des fixtures start\.gg incompatible/);
  });

  it("refuse une fixture absente du manifeste", async () => {
    transport.queue("TournamentBySlug", simulate.file("absente.json"));
    await expect(transport.execute(tournament())).rejects.toThrow(
      "Fixture start.gg absente du manifeste : « absente.json ».",
    );
  });
});

describe("pannes simulées", () => {
  it("limite de requêtes puis succès : la reprise après le délai annoncé fonctionne", async () => {
    transport.queue("TournamentBySlug", simulate.rateLimited(30));
    const first = await transport.execute(tournament());
    expect(first.status).toBe(429);
    expect(first.headers["retry-after"]).toBe("30");
    clock.advance(Number(first.headers["retry-after"]) * 1000);
    const second = await transport.execute(tournament());
    expect(second.status).toBe(200);
    expect(transport.calls.map((c) => [c.status, c.at - transport.calls[0]!.at])).toEqual([
      [429, 0],
      [200, 30_000],
    ]);
  });

  it("alternance succès / erreur", async () => {
    transport.queue(
      "EventPhases",
      simulate.fixture(),
      simulate.graphqlError(),
      simulate.fixture(),
      simulate.rateLimited(),
    );
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      const r = await transport.execute(request("EventPhases", { eventId: 10 }));
      statuses.push([r.status, "errors" in (r.body as object) ? "errors" : "data"]);
    }
    expect(statuses).toEqual([
      [200, "data"],
      [200, "errors"],
      [200, "data"],
      [429, "data"],
      [200, "data"],
    ]);
    expect(transport.pendingSimulations()).toBe(0);
  });

  it("jeton refusé : statut 401, sans aucun jeton dans la réponse", async () => {
    transport.queue("EventSets", simulate.unauthorized());
    const r = await transport.execute(request("EventSets", { eventId: 10, page: 1, perPage: 8 }));
    expect(r.status).toBe(401);
    expect(JSON.stringify(r)).not.toMatch(/bearer|authorization/i);
  });

  it("erreur GraphQL : tableau errors", async () => {
    transport.queue("EventEntrants", simulate.graphqlError());
    const r = await transport.execute(
      request("EventEntrants", { eventId: 10, page: 1, perPage: 16 }),
    );
    expect(r.body).toMatchObject({ errors: [{ message: expect.any(String) }] });
  });

  it("réponse mal formée : types inattendus ou texte non JSON", async () => {
    transport.queue(
      "TournamentBySlug",
      simulate.malformed(),
      simulate.malformed("<html>502</html>"),
    );
    const typed = await transport.execute(tournament());
    expect(typed.body).toMatchObject({ data: { tournament: { events: "pas un tableau" } } });
    const text = await transport.execute(tournament());
    expect(text.body).toBe("<html>502</html>");
  });

  it("réponse lente : l'horloge simulée avance, sans attente réelle", async () => {
    transport.queue("TournamentBySlug", simulate.slow(12_000));
    const before = clock.now();
    const r = await transport.execute(tournament());
    expect(r.latencyMs).toBe(12_000);
    expect(r.body).toEqual(readFixture("tournament-by-slug.json"));
    expect(clock.now() - before).toBe(12_000);
  });

  it("les pannes ne concernent que l'opération visée", async () => {
    transport.queue("EventSets", simulate.unauthorized());
    expect((await transport.execute(tournament())).status).toBe(200);
    expect(transport.pendingSimulations()).toBe(1);
  });

  it("l'horloge simulée ne recule pas", () => {
    expect(() => clock.advance(-1)).toThrow("L'horloge simulée ne recule pas.");
  });
});

describe("pagination complète", () => {
  /** Démonstration de ce que fera #56 : suivre pageInfo jusqu'à la dernière page. */
  async function fetchAllSets(t: StartggTransport, eventId: number, perPage: number) {
    const nodes: { id: number }[] = [];
    for (let page = 1; ; page++) {
      const r = await t.execute(request("EventSets", { eventId, page, perPage }));
      const sets = (
        r.body as {
          data: { event: { sets: { pageInfo: { totalPages: number }; nodes: { id: number }[] } } };
        }
      ).data.event.sets;
      nodes.push(...sets.nodes);
      if (page >= sets.pageInfo.totalPages) return nodes;
    }
  }

  it("parcourt les deux pages et récupère les 14 sets une seule fois", async () => {
    const sets = await fetchAllSets(transport, 10, 8);
    expect(sets).toHaveLength(14);
    expect(new Set(sets.map((s) => s.id)).size).toBe(14);
    expect(transport.calls.map((c) => c.variables["page"])).toEqual([1, 2]);
  });

  it("une limite de requêtes en cours de pagination est visible par l'appelant", async () => {
    transport.queue("EventSets", simulate.fixture(), simulate.rateLimited(5));
    await expect(fetchAllSets(transport, 10, 8)).rejects.toThrow();
    expect(transport.calls.map((c) => c.status)).toEqual([200, 429]);
  });
});
