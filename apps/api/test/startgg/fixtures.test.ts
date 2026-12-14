/**
 * Issue #58 : fixtures start.gg versionnées, synthétiques et cohérentes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FIXTURES_DIR,
  FIXTURES_FORMAT_VERSION,
  loadManifest,
  MANIFEST_FILE,
  readFixture,
} from "./fake-transport";
import { useNoNetwork } from "./no-network";
import { declaredVariables, isStartggOperation } from "./queries";

const network = useNoNetwork();
const manifest = loadManifest();
const files = readdirSync(FIXTURES_DIR).filter((f) => f !== MANIFEST_FILE);

/* --------------------------- Types minimaux des fixtures --------------------------- */

interface Entrant {
  id: number;
  name: string;
}
interface Slot {
  prereqType: string;
  prereqId: string;
  prereqPlacement: number | null;
  entrant: Entrant;
  standing: { stats: { score: { value: number } } };
}
interface Game {
  winnerId: number;
  selections: { entrant: { id: number }; character: { id: number; name: string } }[];
  stage: { id: number; name: string };
}
interface StartggSet {
  id: number;
  round: number;
  state: number;
  winnerId: number;
  totalGames: number;
  phaseGroup: { id: number };
  slots: Slot[];
  games: Game[];
}
interface Page<T> {
  pageInfo: { total: number; totalPages: number; page: number; perPage: number };
  nodes: T[];
}

const event = <T>(file: string, field: string): T =>
  (readFixture(file) as { data: { event: Record<string, T> } }).data.event[field] as T;

/* --------------------------------- Manifeste --------------------------------- */

describe("manifeste des fixtures start.gg", () => {
  it("porte une version entière égale à celle du faux transport", () => {
    expect(Number.isInteger(manifest.version)).toBe(true);
    expect(manifest.version).toBe(FIXTURES_FORMAT_VERSION);
  });

  it("cite la documentation publique et annonce des données fictives", () => {
    expect(manifest.documentation).toMatch(/^https:\/\/developer\.start\.gg\//);
    expect(manifest.notice).toMatch(/fictives/);
  });

  it("liste exactement les fichiers présents, sans manquant ni orphelin ni doublon", () => {
    const listed = manifest.fixtures.map((f) => f.file);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...files].sort());
  });

  it("chaque fichier est du JSON valide", () => {
    for (const file of [...files, MANIFEST_FILE]) {
      expect(() => JSON.parse(readFileSync(join(FIXTURES_DIR, file), "utf8")), file).not.toThrow();
    }
  });

  it("chaque entrée est complète : opération connue, variables déclarées, date fixe, anonymisée", () => {
    for (const entry of manifest.fixtures) {
      expect(isStartggOperation(entry.operationName), entry.file).toBe(true);
      if (!isStartggOperation(entry.operationName)) continue;
      expect(Object.keys(entry.variables).sort(), entry.file).toEqual(
        declaredVariables(entry.operationName),
      );
      expect(entry.recordedAt, entry.file).toBe("2026-12-01T00:00:00.000Z");
      expect(entry.source, entry.file).toBe("synthétique");
      expect(entry.anonymized, entry.file).toBe(true);
      expect(entry.description.length, entry.file).toBeGreaterThan(0);
      expect(Number.isInteger(entry.status), entry.file).toBe(true);
    }
  });

  it("aucune paire opération + variables n'est ambiguë", () => {
    const keys = manifest.fixtures.map((e) => `${e.operationName} ${JSON.stringify(e.variables)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

/* ------------------------------- Formes de réponse ------------------------------- */

describe("formes de réponse", () => {
  it.each(manifest.fixtures.map((e) => [e.file, e] as const))("%s", (_file, entry) => {
    const body = readFixture(entry.file) as Record<string, unknown>;
    switch (entry.kind) {
      case "data":
        expect(entry.status).toBe(200);
        expect(body).toHaveProperty("data");
        expect(body).not.toHaveProperty("errors");
        expect(typeof body["data"]).toBe("object");
        break;
      case "errors": {
        expect(entry.status).toBe(200);
        const errors = body["errors"] as { message: unknown }[];
        expect(Array.isArray(errors) && errors.length > 0).toBe(true);
        for (const e of errors) expect(typeof e.message).toBe("string");
        break;
      }
      case "http-error":
        expect(entry.status).toBeGreaterThanOrEqual(400);
        expect(body).not.toHaveProperty("data");
        break;
      case "malformed":
        expect(entry.status).toBe(200);
        break;
    }
  });

  it("la limite de requêtes annonce un délai de reprise", () => {
    const entry = manifest.fixtures.find((e) => e.file === "error-rate-limit.json");
    expect(entry?.status).toBe(429);
    expect(Number(entry?.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("le tournoi introuvable renvoie data.tournament à null", () => {
    expect(readFixture("tournament-not-found.json")).toEqual({ data: { tournament: null } });
  });

  it("couvre chaque cas limite demandé", () => {
    const set = (file: string) =>
      (readFixture(file) as { data: { set: Record<string, unknown> } }).data.set;
    expect(set("set-unplayed.json")).toMatchObject({ state: 1, winnerId: null, games: null });
    expect(set("set-dq.json")).toMatchObject({ displayScore: "DQ" });
    expect(set("set-no-games.json")).toMatchObject({ state: 3, games: null });
    expect(event<Page<unknown>>("event-standings-unavailable.json", "standings").nodes).toEqual([]);
    const phase = (
      readFixture("phase-empty.json") as { data: { phase: { phaseGroups: Page<unknown> } } }
    ).data.phase;
    expect(phase.phaseGroups.nodes).toEqual([]);
  });
});

/* ----------------------- Cohérence du tournoi à 8 (double élimination) ----------------------- */

describe("tournoi complet en double élimination à 8", () => {
  const page1 = event<Page<StartggSet>>("event-sets-page-1.json", "sets");
  const page2 = event<Page<StartggSet>>("event-sets-page-2.json", "sets");
  const sets = [...page1.nodes, ...page2.nodes];
  const byId = new Map(sets.map((s) => [s.id, s]));
  const entrants = event<Page<Entrant & { seeds: { id: number; seedNum: number }[] }>>(
    "event-entrants.json",
    "entrants",
  ).nodes;
  const standings = event<Page<{ placement: number; entrant: Entrant }>>(
    "event-standings.json",
    "standings",
  ).nodes;
  const loserOf = (s: StartggSet) => s.slots.find((sl) => sl.entrant.id !== s.winnerId)!.entrant;

  it("la pagination couvre 14 sets (2n − 2) sur 2 pages, sans doublon", () => {
    expect(page1.pageInfo).toMatchObject({ total: 14, totalPages: 2, page: 1 });
    expect(page2.pageInfo).toMatchObject({ total: 14, totalPages: 2, page: 2 });
    expect(sets).toHaveLength(14);
    expect(byId.size).toBe(14);
  });

  it("8 inscrits, seeds 1 à 8, cohérents avec l'événement et la phase", () => {
    expect(entrants).toHaveLength(8);
    expect(entrants.map((e) => e.seeds[0]?.seedNum).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const tournament = (
      readFixture("tournament-by-slug.json") as {
        data: { tournament: { events: { id: number; numEntrants: number }[] } };
      }
    ).data.tournament;
    expect(tournament.events.find((e) => e.id === 10)?.numEntrants).toBe(8);
    const phases = event<{ id: number; numSeeds: number; bracketType: string }[]>(
      "event-phases.json",
      "phases",
    );
    expect(phases[0]).toMatchObject({ numSeeds: 8, bracketType: "DOUBLE_ELIMINATION" });
  });

  it("chaque set est cohérent : vainqueur dans le set, scores et manches concordants", () => {
    const groups = (
      readFixture("phase-groups.json") as {
        data: { phase: { phaseGroups: Page<{ id: number }> } };
      }
    ).data.phase.phaseGroups.nodes.map((g) => g.id);
    for (const set of sets) {
      const ids = set.slots.map((s) => s.entrant.id);
      expect(ids, `set ${set.id}`).toContain(set.winnerId);
      expect(groups).toContain(set.phaseGroup.id);
      const score = (id: number) =>
        set.slots.find((s) => s.entrant.id === id)!.standing.stats.score.value;
      const winsOf = (id: number) => set.games.filter((g) => g.winnerId === id).length;
      expect(score(set.winnerId)).toBe(Math.ceil(set.totalGames / 2));
      for (const id of ids) expect(winsOf(id), `set ${set.id}`).toBe(score(id));
      expect(set.games.at(-1)?.winnerId).toBe(set.winnerId);
      for (const game of set.games) {
        expect(game.selections.map((s) => s.entrant.id).sort()).toEqual([...ids].sort());
        expect(game.stage.name).toMatch(/^Carte /);
      }
    }
  });

  it("les slots suivent les seeds et les vainqueurs ou perdants des sets précédents", () => {
    const seedIdOf = new Map(entrants.map((e) => [e.id, e.seeds[0]?.id]));
    for (const set of sets) {
      for (const slot of set.slots) {
        if (slot.prereqType === "seed") {
          expect(String(seedIdOf.get(slot.entrant.id))).toBe(slot.prereqId);
          continue;
        }
        const previous = byId.get(Number(slot.prereqId));
        expect(previous, `set ${set.id}`).toBeDefined();
        const expected = slot.prereqPlacement === 1 ? previous!.winnerId : loserOf(previous!).id;
        expect(slot.entrant.id, `set ${set.id}`).toBe(expected);
      }
    }
  });

  it("en double élimination, chacun perd deux fois sauf le champion", () => {
    const losses = new Map<number, number>();
    for (const set of sets) losses.set(loserOf(set).id, (losses.get(loserOf(set).id) ?? 0) + 1);
    const champion = standings.find((s) => s.placement === 1)!.entrant.id;
    for (const e of entrants) expect(losses.get(e.id) ?? 0, e.name).toBe(e.id === champion ? 0 : 2);
  });

  it("le classement concorde avec la grande finale et liste chaque inscrit une fois", () => {
    const final = sets.find((s) => s.round === Math.max(...sets.map((x) => x.round)))!;
    expect(standings.find((s) => s.placement === 1)?.entrant.id).toBe(final.winnerId);
    expect(standings.find((s) => s.placement === 2)?.entrant.id).toBe(loserOf(final).id);
    expect(standings.map((s) => s.entrant.id).sort()).toEqual(entrants.map((e) => e.id).sort());
  });

  it("les noms d'inscrits sont identiques partout", () => {
    const names = new Map(entrants.map((e) => [e.id, e.name]));
    for (const set of sets) {
      for (const slot of set.slots) expect(slot.entrant.name).toBe(names.get(slot.entrant.id));
    }
    for (const s of standings) expect(s.entrant.name).toBe(names.get(s.entrant.id));
  });
});

describe("sans connexion", () => {
  it("fetch, http et https sont bloqués pendant la suite", async () => {
    const http = await import("node:http");
    const https = await import("node:https");
    expect(() => fetch("https://example.test")).toThrow(/Appel réseau interdit/);
    expect(() => http.request("http://example.test")).toThrow(/Appel réseau interdit/);
    expect(() => http.default.get("http://example.test")).toThrow(/Appel réseau interdit/);
    expect(() => https.get("https://example.test")).toThrow(/Appel réseau interdit/);
    // On vide les tentatives volontaires : seules les autres feraient échouer la suite.
    network.attempts.length = 0;
  });
});
