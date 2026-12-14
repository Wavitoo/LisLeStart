/**
 * Faux transport start.gg (issue #58) : rejoue les fixtures de `fixtures/` sans aucune connexion.
 *
 * - Correspondance exacte sur l'opération ET les variables, sinon erreur explicite en français.
 * - Déterministe : mêmes appels, mêmes réponses ; chaque réponse est une copie (aucun état partagé).
 * - Pannes programmables (`queue`) : limite de requêtes, jeton refusé, erreur GraphQL, réponse mal
 *   formée, lenteur. La lenteur fait avancer une horloge injectée : aucun minuteur, aucune attente.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  StartggRequest,
  StartggResponse,
  StartggTransport,
} from "../../src/connectors/startgg/startgg.transport";

/** Version du format des fixtures attendue. À incrémenter avec `manifest.json` (voir la doc). */
export const FIXTURES_FORMAT_VERSION = 1;

export const FIXTURES_DIR = join(__dirname, "fixtures");
export const MANIFEST_FILE = "manifest.json";

export type FixtureKind = "data" | "errors" | "http-error" | "malformed";

export interface ManifestEntry {
  file: string;
  operationName: string;
  variables: Record<string, unknown>;
  status: number;
  headers: Record<string, string>;
  kind: FixtureKind;
  recordedAt: string;
  source: string;
  anonymized: boolean;
  description: string;
}

export interface FixtureManifest {
  version: number;
  documentation: string;
  notice: string;
  fixtures: ManifestEntry[];
}

export function loadManifest(dir = FIXTURES_DIR): FixtureManifest {
  return JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8")) as FixtureManifest;
}

export function readFixture(file: string, dir = FIXTURES_DIR): unknown {
  return JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown;
}

/** Sérialisation canonique (clés triées) : l'ordre des clés n'influence pas la correspondance. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Horloge injectée : le temps n'avance que lorsqu'on le demande. */
export class FakeClock {
  constructor(private current = Date.parse("2026-12-01T00:00:00.000Z")) {}

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    if (ms < 0) throw new Error("L'horloge simulée ne recule pas.");
    this.current += ms;
  }
}

/** Ce qu'un appel doit produire à la place du rejeu normal. */
export type Simulation =
  | { type: "fixture" }
  | { type: "file"; file: string }
  | { type: "slow"; latencyMs: number }
  | { type: "rateLimited"; retryAfterSeconds: number }
  | { type: "unauthorized" }
  | { type: "graphqlError" }
  | { type: "malformed"; rawBody?: string };

export const simulate = {
  /** Rejeu normal de la fixture correspondante. */
  fixture: (): Simulation => ({ type: "fixture" }),
  /** Rejoue une fixture précise, quelle que soit l'opération. */
  file: (file: string): Simulation => ({ type: "file", file }),
  /** Fixture normale, mais la requête « dure » `latencyMs` sur l'horloge simulée. */
  slow: (latencyMs: number): Simulation => ({ type: "slow", latencyMs }),
  /** Statut 429 avec l'en-tête `retry-after`. */
  rateLimited: (retryAfterSeconds = 60): Simulation => ({ type: "rateLimited", retryAfterSeconds }),
  /** Statut 401 (jeton refusé). */
  unauthorized: (): Simulation => ({ type: "unauthorized" }),
  /** Statut 200 avec un tableau `errors`. */
  graphqlError: (): Simulation => ({ type: "graphqlError" }),
  /** Corps de forme inattendue ; avec `rawBody`, texte qui n'est même pas du JSON. */
  malformed: (rawBody?: string): Simulation =>
    rawBody === undefined ? { type: "malformed" } : { type: "malformed", rawBody },
};

export interface RecordedCall {
  operationName: string;
  variables: Record<string, unknown>;
  at: number;
  status: number;
}

export interface FakeTransportOptions {
  clock?: FakeClock;
  dir?: string;
  manifest?: FixtureManifest;
}

const ERROR_FILES = {
  rateLimited: "error-rate-limit.json",
  unauthorized: "error-unauthorized.json",
  graphqlError: "error-graphql.json",
  malformed: "error-malformed.json",
} as const;

export class FakeStartggTransport implements StartggTransport {
  readonly clock: FakeClock;
  readonly calls: RecordedCall[] = [];
  private readonly dir: string;
  private readonly entries: ManifestEntry[];
  private readonly bodies = new Map<string, string>();
  private readonly queues = new Map<string, Simulation[]>();

  constructor(options: FakeTransportOptions = {}) {
    this.clock = options.clock ?? new FakeClock();
    this.dir = options.dir ?? FIXTURES_DIR;
    const manifest = options.manifest ?? loadManifest(this.dir);
    if (manifest.version !== FIXTURES_FORMAT_VERSION) {
      throw new Error(
        `Version des fixtures start.gg incompatible : le manifeste est en version ${manifest.version}, ` +
          `le faux transport attend la version ${FIXTURES_FORMAT_VERSION}. ` +
          "Mettez à jour FIXTURES_FORMAT_VERSION et la doc des connecteurs.",
      );
    }
    this.entries = manifest.fixtures;
  }

  /** Programme les prochains appels d'une opération, consommés dans l'ordre. */
  queue(operationName: string, ...simulations: Simulation[]): this {
    const pending = this.queues.get(operationName) ?? [];
    pending.push(...simulations);
    this.queues.set(operationName, pending);
    return this;
  }

  /** Nombre de simulations encore en attente (toutes opérations confondues). */
  pendingSimulations(): number {
    let total = 0;
    for (const q of this.queues.values()) total += q.length;
    return total;
  }

  async execute(request: StartggRequest): Promise<StartggResponse> {
    const simulation = this.queues.get(request.operationName)?.shift() ?? simulate.fixture();
    const response = this.respond(request, simulation);
    this.clock.advance(response.latencyMs);
    this.calls.push({
      operationName: request.operationName,
      variables: JSON.parse(canonicalJson(request.variables)) as Record<string, unknown>,
      at: this.clock.now(),
      status: response.status,
    });
    return response;
  }

  /** Retrouve l'entrée du manifeste ; erreur en français si rien ne correspond. */
  find(operationName: string, variables: Record<string, unknown>): ManifestEntry {
    const sameOperation = this.entries.filter((e) => e.operationName === operationName);
    if (sameOperation.length === 0) {
      const known = [...new Set(this.entries.map((e) => e.operationName))].sort().join(", ");
      throw new Error(
        `Opération start.gg inconnue « ${operationName} » : aucune fixture enregistrée. ` +
          `Opérations connues : ${known}.`,
      );
    }
    const wanted = canonicalJson(variables);
    const match = sameOperation.find((e) => canonicalJson(e.variables) === wanted);
    if (!match) {
      const known = sameOperation.map((e) => canonicalJson(e.variables)).join(" ; ");
      throw new Error(
        `Aucune fixture start.gg pour l'opération « ${operationName} » avec les variables ${wanted}. ` +
          `Variables connues pour cette opération : ${known}.`,
      );
    }
    return match;
  }

  private respond(request: StartggRequest, simulation: Simulation): StartggResponse {
    switch (simulation.type) {
      case "fixture":
        return this.fromEntry(this.find(request.operationName, { ...request.variables }));
      case "slow":
        return {
          ...this.fromEntry(this.find(request.operationName, { ...request.variables })),
          latencyMs: simulation.latencyMs,
        };
      case "file":
        return this.fromEntry(this.byFile(simulation.file));
      case "rateLimited": {
        const response = this.fromEntry(this.byFile(ERROR_FILES.rateLimited));
        return {
          ...response,
          headers: { ...response.headers, "retry-after": String(simulation.retryAfterSeconds) },
        };
      }
      case "unauthorized":
        return this.fromEntry(this.byFile(ERROR_FILES.unauthorized));
      case "graphqlError":
        return this.fromEntry(this.byFile(ERROR_FILES.graphqlError));
      case "malformed":
        if (simulation.rawBody !== undefined) {
          return { status: 200, headers: {}, body: simulation.rawBody, latencyMs: 0 };
        }
        return this.fromEntry(this.byFile(ERROR_FILES.malformed));
    }
  }

  private byFile(file: string): ManifestEntry {
    const entry = this.entries.find((e) => e.file === file);
    if (!entry) throw new Error(`Fixture start.gg absente du manifeste : « ${file} ».`);
    return entry;
  }

  private fromEntry(entry: ManifestEntry): StartggResponse {
    let raw = this.bodies.get(entry.file);
    if (raw === undefined) {
      raw = readFileSync(join(this.dir, entry.file), "utf8");
      this.bodies.set(entry.file, raw);
    }
    return {
      status: entry.status,
      headers: { ...entry.headers },
      body: JSON.parse(raw) as unknown,
      latencyMs: 0,
    };
  }
}
