/**
 * Issue #58 : le script d'enregistrement n'écrit jamais le jeton. Faux jeton généré à l'exécution
 * (jamais commité), faux fetch, système de fichiers en mémoire : aucun réseau, aucun disque.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURES_DIR, MANIFEST_FILE, type FixtureManifest } from "./fake-transport";
import { useNoNetwork } from "./no-network";
import {
  RAW_DIR,
  recordFixture,
  RecordingRefusedError,
  STARTGG_GRAPHQL_URL,
  type FetchLike,
  type RecordFixtureOptions,
} from "./record";

useNoNetwork();

const at = String.fromCharCode(64);
let token: string;
let files: Map<string, string>;
let logs: string[];
let fetchCalls: Parameters<FetchLike>[];

const manifestPath = join(FIXTURES_DIR, MANIFEST_FILE);

/** Une réponse « réelle » synthétique qui renvoie le jeton partout où elle le peut. */
function echoingFetch(status = 200): FetchLike {
  return async (url, init) => {
    fetchCalls.push([url, init]);
    const body = {
      data: {
        event: {
          id: 812_345,
          entrants: {
            nodes: [
              {
                id: 912_345,
                name: "Pseudo Inventé",
                participants: [
                  { id: 1_912_345, gamerTag: "Pseudo Inventé", email: `p${at}exemple.test` },
                ],
              },
            ],
          },
          debug: init.headers["authorization"],
          echo: token,
        },
      },
    };
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "x-echo": token,
    };
    return {
      status,
      headers: { forEach: (cb) => Object.entries(headers).forEach(([n, v]) => cb(v, n)) },
      text: async () => JSON.stringify(body),
    };
  };
}

function options(overrides: Partial<RecordFixtureOptions> = {}): RecordFixtureOptions {
  return {
    token,
    operationName: "EventEntrants",
    variables: { eventId: 812_345, page: 1, perPage: 16 },
    file: "enregistrement-test.json",
    description: "Test d'enregistrement.",
    recordedAt: "2026-12-01T00:00:00.000Z",
    fetch: echoingFetch(),
    readFile: (path) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`fichier absent : ${path}`);
      return content;
    },
    writeFile: (path, content) => {
      files.set(path, content);
    },
    log: (message) => {
      logs.push(message);
    },
    ...overrides,
  };
}

beforeEach(() => {
  token = randomBytes(20).toString("hex");
  files = new Map([[manifestPath, readFileSync(manifestPath, "utf8")]]);
  logs = [];
  fetchCalls = [];
});

const everythingWritten = () => [...files.values(), ...logs].join("\n");

describe("script d'enregistrement", () => {
  it("envoie le jeton uniquement dans l'en-tête de la requête vers start.gg", async () => {
    await recordFixture(options());
    expect(fetchCalls).toHaveLength(1);
    const [url, init] = fetchCalls[0]!;
    expect(url).toBe(STARTGG_GRAPHQL_URL);
    expect(init.headers["authorization"]).toBe(`Bearer ${token}`);
    expect(init.body).not.toContain(token);
    expect(JSON.parse(init.body)).toMatchObject({ operationName: "EventEntrants" });
  });

  it("n'écrit jamais le jeton : fixture, manifeste, fichier brut et journal", async () => {
    const result = await recordFixture(options());
    expect([...files.keys()].sort()).toEqual(
      [manifestPath, result.fixturePath, result.rawPath].sort(),
    );
    expect(result.rawPath).toBe(join(RAW_DIR, "enregistrement-test.json"));
    expect(everythingWritten()).not.toContain(token);
    expect(logs).toEqual([expect.stringMatching(/^Fixture écrite : enregistrement-test\.json/)]);
  });

  it("écrit une fixture nettoyée et met le manifeste à jour", async () => {
    const { entry, fixturePath } = await recordFixture(options());
    const fixture = files.get(fixturePath)!;
    expect(fixture).not.toMatch(/Pseudo Inventé|exemple\.test|authorization|bearer/i);
    expect(JSON.parse(fixture)).toMatchObject({
      data: {
        event: { id: 1, entrants: { nodes: [{ id: 2, name: "Joueur 1" }] } },
      },
    });
    expect(entry).toEqual({
      file: "enregistrement-test.json",
      operationName: "EventEntrants",
      variables: { eventId: 1, page: 1, perPage: 16 },
      status: 200,
      headers: { "content-type": "application/json" },
      kind: "data",
      recordedAt: "2026-12-01T00:00:00.000Z",
      source: "enregistré puis nettoyé",
      anonymized: true,
      description: "Test d'enregistrement.",
    });
    const manifest = JSON.parse(files.get(manifestPath)!) as FixtureManifest;
    expect(manifest.fixtures.find((e) => e.file === entry.file)).toEqual(entry);
    const files_ = manifest.fixtures.map((e) => e.file);
    expect(files_).toEqual([...files_].sort((a, b) => a.localeCompare(b)));
  });

  it("refuse sans jeton, sans appeler start.gg ni écrire", async () => {
    await expect(recordFixture(options({ token: undefined }))).rejects.toThrow(
      /Variable d'environnement STARTGG_API_TOKEN absente/,
    );
    await expect(recordFixture(options({ token: "" }))).rejects.toThrow(/absente/);
    expect(fetchCalls).toEqual([]);
    expect([...files.keys()]).toEqual([manifestPath]);
  });

  it("refuse d'écrire la fixture si le nettoyage laisse un motif sensible", async () => {
    const error = await recordFixture(options({ sanitizeImpl: (input) => input })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RecordingRefusedError);
    const message = (error as Error).message;
    expect(message).toMatch(/^Écriture refusée : le nettoyage laisse \d+ motif\(s\) sensible\(s\)/);
    expect(message).toMatch(/jeton-present/);
    expect(message).not.toContain(token);
    expect(JSON.stringify((error as RecordingRefusedError).findings)).not.toContain(token);
    // Seul le brut (ignoré par Git, sans le jeton) a été écrit ; ni fixture ni manifeste modifiés.
    expect([...files.keys()].sort()).toEqual(
      [manifestPath, join(RAW_DIR, "enregistrement-test.json")].sort(),
    );
    expect(files.get(manifestPath)).toBe(readFileSync(manifestPath, "utf8"));
    expect(everythingWritten()).not.toContain(token);
  });

  it("efface le jeton d'une erreur réseau", async () => {
    const failing: FetchLike = async () => {
      throw new Error(`connexion refusée pour ${token}`);
    };
    await expect(recordFixture(options({ fetch: failing }))).rejects.toThrow(
      "Appel à start.gg impossible : connexion refusée pour [retiré]",
    );
  });

  it("classe une réponse 401 en erreur HTTP sans jeton", async () => {
    const { entry, fixturePath } = await recordFixture(options({ fetch: echoingFetch(401) }));
    expect(entry.kind).toBe("http-error");
    expect(files.get(fixturePath)).not.toContain(token);
  });

  it("refuse un nom de fichier dangereux ou une collision avec une fixture existante", async () => {
    await expect(recordFixture(options({ file: "../evasion.json" }))).rejects.toThrow(
      /Nom de fixture invalide/,
    );
    await expect(recordFixture(options({ file: MANIFEST_FILE }))).rejects.toThrow(
      /Nom de fixture invalide/,
    );
    await recordFixture(options());
    await expect(recordFixture(options({ file: "doublon.json" }))).rejects.toThrow(
      /Une autre fixture \(« enregistrement-test\.json »\) répond déjà à EventEntrants/,
    );
  });

  it("n'utilise ni le vrai fetch ni l'horloge système", async () => {
    const now = vi.spyOn(Date, "now");
    await recordFixture(options());
    expect(now).not.toHaveBeenCalled();
    now.mockRestore();
  });
});
