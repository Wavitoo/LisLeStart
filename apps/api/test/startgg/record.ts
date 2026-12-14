/**
 * Enregistrement d'une vraie réponse start.gg en fixture nettoyée (issue #58). Facultatif.
 *
 * Toutes les dépendances sont injectées (fetch, système de fichiers, journal, date) : le cœur est
 * testé sans réseau. Le point d'entrée en ligne de commande est `record-cli.ts`.
 *
 * Garanties :
 * - le jeton n'est jamais écrit : ni dans la fixture, ni dans le manifeste, ni dans le fichier brut,
 *   ni dans le journal, ni dans les messages d'erreur ;
 * - la fixture n'est écrite que si le nettoyage ne laisse aucun motif sensible (sinon : refus) ;
 * - le fichier brut (non nettoyé, mais sans le jeton) va dans `raw/`, ignoré par Git.
 */
import { join } from "node:path";
import {
  canonicalJson,
  FIXTURES_DIR,
  MANIFEST_FILE,
  type FixtureKind,
  type FixtureManifest,
  type ManifestEntry,
} from "./fake-transport";
import { STARTGG_QUERIES, type StartggOperationName } from "./queries";
import { REMOVED, sanitize, sanitizeHeaders } from "./sanitize";
import { scanFileContent, type Finding } from "./secret-scan";

export const STARTGG_GRAPHQL_URL = "https://api.start.gg/gql/alpha";
export const RAW_DIR = join(__dirname, "raw");
export const TOKEN_ENV = "STARTGG_API_TOKEN";

export interface FetchLike {
  (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ): Promise<{
    status: number;
    headers: { forEach(callback: (value: string, name: string) => void): void };
    text(): Promise<string>;
  }>;
}

export interface RecordFixtureOptions {
  /** Jeton personnel, lu par l'appelant dans STARTGG_API_TOKEN uniquement. */
  token: string | undefined;
  operationName: StartggOperationName;
  variables: Record<string, unknown>;
  /** Nom du fichier de fixture, par exemple `event-sets-page-1.json`. */
  file: string;
  description: string;
  /** Date d'enregistrement, fournie par l'appelant (jamais lue ici). */
  recordedAt: string;
  fetch: FetchLike;
  readFile(path: string): string;
  writeFile(path: string, content: string): void;
  log(message: string): void;
  fixturesDir?: string;
  rawDir?: string;
  /** Module de nettoyage ; remplaçable uniquement pour tester le refus d'écriture. */
  sanitizeImpl?: typeof sanitize;
}

export interface RecordResult {
  entry: ManifestEntry;
  fixturePath: string;
  rawPath: string;
}

export class RecordingRefusedError extends Error {
  constructor(readonly findings: Finding[]) {
    const rules = [...new Set(findings.map((f) => f.rule))].sort().join(", ");
    super(
      `Écriture refusée : le nettoyage laisse ${findings.length} motif(s) sensible(s) (${rules}). ` +
        "Complétez le module de nettoyage avant d'enregistrer.",
    );
    this.name = "RecordingRefusedError";
  }
}

/** Efface le jeton d'un texte quelconque (fichier brut, message d'erreur). */
function redact(text: string, token: string): string {
  return text.split(token).join(REMOVED);
}

function kindOf(status: number, body: unknown): FixtureKind {
  if (status >= 400) return "http-error";
  if (body === null || typeof body !== "object") return "malformed";
  if ("errors" in body && Array.isArray((body as { errors: unknown }).errors)) return "errors";
  return "data" in body ? "data" : "malformed";
}

export async function recordFixture(options: RecordFixtureOptions): Promise<RecordResult> {
  const { token } = options;
  if (!token) {
    throw new Error(
      `Variable d'environnement ${TOKEN_ENV} absente : exportez votre jeton personnel start.gg ` +
        "dans le terminal (jamais dans un fichier commité).",
    );
  }
  if (!/^[\w.-]+\.json$/.test(options.file) || options.file === MANIFEST_FILE) {
    throw new Error(`Nom de fixture invalide : « ${options.file} ».`);
  }
  const fixturesDir = options.fixturesDir ?? FIXTURES_DIR;
  const rawDir = options.rawDir ?? RAW_DIR;

  let response: Awaited<ReturnType<FetchLike>>;
  let text: string;
  try {
    response = await options.fetch(STARTGG_GRAPHQL_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        operationName: options.operationName,
        query: STARTGG_QUERIES[options.operationName],
        variables: options.variables,
      }),
    });
    text = await response.text();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Appel à start.gg impossible : ${redact(message, token)}`);
  }

  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name.toLowerCase()] = value;
  });

  // Fichier brut pour le débogage local : jamais commité, et sans le jeton.
  const rawPath = join(rawDir, options.file);
  options.writeFile(
    rawPath,
    redact(
      JSON.stringify(
        { variables: options.variables, status: response.status, headers, body: text },
        null,
        2,
      ),
      token,
    ) + "\n",
  );

  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    body = text;
  }

  const clean = (options.sanitizeImpl ?? sanitize)(
    { variables: options.variables, body },
    { secrets: [token] },
  );
  const entry: ManifestEntry = {
    file: options.file,
    operationName: options.operationName,
    variables: clean.variables,
    status: response.status,
    headers: sanitizeHeaders(headers, { secrets: [token] }),
    kind: kindOf(response.status, clean.body),
    recordedAt: options.recordedAt,
    source: "enregistré puis nettoyé",
    anonymized: true,
    description: options.description,
  };
  const fixture = `${JSON.stringify(clean.body, null, 2)}\n`;

  const manifestPath = join(fixturesDir, MANIFEST_FILE);
  const manifest = JSON.parse(options.readFile(manifestPath)) as FixtureManifest;
  const others = manifest.fixtures.filter((e) => e.file !== entry.file);
  const clash = others.find(
    (e) =>
      e.operationName === entry.operationName &&
      canonicalJson(e.variables) === canonicalJson(entry.variables),
  );
  if (clash) {
    throw new Error(
      `Une autre fixture (« ${clash.file} ») répond déjà à ${entry.operationName} avec ces variables.`,
    );
  }
  const nextManifest: FixtureManifest = {
    ...manifest,
    fixtures: [...others, entry].sort((a, b) => a.file.localeCompare(b.file)),
  };
  const manifestText = `${JSON.stringify(nextManifest, null, 2)}\n`;

  // Dernier rempart : rien n'est écrit si un motif sensible ou le jeton subsiste.
  const findings = [...scanFileContent(fixture), ...scanFileContent(JSON.stringify(entry))];
  if (fixture.includes(token) || manifestText.includes(token)) {
    findings.push({ rule: "jeton-present", excerpt: REMOVED });
  }
  if (findings.length > 0) throw new RecordingRefusedError(findings);

  const fixturePath = join(fixturesDir, options.file);
  options.writeFile(fixturePath, fixture);
  options.writeFile(manifestPath, manifestText);
  options.log(
    `Fixture écrite : ${options.file} (${entry.operationName}, statut ${entry.status}). ` +
      "Pensez à relire le fichier avant de le commiter.",
  );
  return { entry, fixturePath, rawPath };
}
