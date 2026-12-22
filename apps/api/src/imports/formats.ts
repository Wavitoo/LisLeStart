/**
 * Formats des fichiers importés (#47) : colonnes CSV, champs JSON, types et bornes, et
 * normalisation en lignes communes aux deux formats. Pur : aucune E/S. Spécification complète :
 * docs/import.md (dont les exemples sont relus par les tests).
 *
 * Noms de colonnes CSV en snake_case, champs JSON en camelCase ; messages en français. Toute
 * colonne ou tout champ inconnu est refusé (`unknown_column`, `unknown_field`) : aucune donnée
 * personnelle superflue n'entre (e-mail, téléphone, adresse : refus expliqué).
 */
import type { ImportFileFormat, ImportIssue, ImportKind } from "@lislestart/shared";
import { MAX_GAMES } from "../matches/matches.schemas";
import {
  createTournamentSchema,
  type CreateTournamentInput,
} from "../tournaments/tournaments.schemas";
import type { ImportLimits } from "./imports.config";
import { parseCsv, type CsvRecord } from "./parse/csv";
import { error, FileRejectedError, type IssueAt } from "./parse/issues";
import { jsonPath, parseJsonDocument } from "./parse/json";
import { normalizeText } from "./parse/text";

/** Identifiant de format d'un document JSON, et version prise en charge. */
export const JSON_FORMAT_ID = "lislestart.import";
export const JSON_VERSION = 1;

/** Longueur maximale d'un nom ou d'une référence d'équipe (comme un nom d'équipe de #31). */
export const NAME_MAX = 64;
export const EXTERNAL_REF_MAX = 64;
const EXTERNAL_REF = /^[A-Za-z0-9._-]+$/u;

export const BRACKETS = ["winners", "losers", "grand_final"] as const;
export type BracketName = (typeof BRACKETS)[number];
export const FORFEITS = ["none", "a", "b", "both"] as const;
export type ForfeitName = (typeof FORFEITS)[number];

export interface ParticipantRow {
  name: string;
  seed: number | null;
  externalRef: string | null;
  checkedIn: boolean | null;
}

export interface SeedingRow {
  rank: number;
  /** Identifiant, référence externe ou nom de l'équipe. */
  team: string;
}

export interface GameRow {
  /** Dans l'ordre des emplacements du match (A puis B), comme la saisie de #35. */
  scores: [number, number];
  stats: Record<string, string | number>;
}

export interface ResultRow {
  /** Phase désignée par la ligne (ordre ou identifiant) ; null : celle de la requête. */
  stage: string | null;
  bracket: BracketName;
  /** Tour dans la branche (`bracketRound`). */
  round: number;
  /** Numéro du match dans ce tour. */
  match: number;
  winner: string | null;
  /** Manches gagnées, vainqueur d'abord (« 2-1 »). */
  score: [number, number] | null;
  /** Manches détaillées (ordre des emplacements) ; null : synthétisées depuis `score`. */
  games: GameRow[] | null;
  forfeit: ForfeitName;
}

export type RowData = ParticipantRow | SeedingRow | ResultRow;

/** Une ligne du fichier, normalisée, avec ses problèmes de forme. */
export interface SourceRow<T = RowData> {
  line: number | null;
  path: string | null;
  /** null quand la ligne n'a pas pu être lue (erreurs de forme). */
  data: T | null;
  errors: ImportIssue[];
  warnings: ImportIssue[];
}

export interface ParsedImport {
  kind: ImportKind;
  format: ImportFileFormat;
  rows: SourceRow[];
  /** Phase indiquée dans le document JSON (seeding), à comparer à celle de la requête. */
  stageId: string | null;
  /** Import de tournoi : le tournoi validé par le schéma de création (#29). */
  tournament: CreateTournamentInput | null;
  /** Problèmes du document (enveloppe JSON), hors lignes. */
  issues: ImportIssue[];
}

// --- Colonnes CSV ---------------------------------------------------------------------------

interface ColumnSpec {
  name: string;
  required: boolean;
}

export const CSV_COLUMNS: Record<Exclude<ImportKind, "tournament">, ColumnSpec[]> = {
  participants: [
    { name: "name", required: true },
    { name: "seed", required: false },
    { name: "external_ref", required: false },
    { name: "checked_in", required: false },
  ],
  seeding: [
    { name: "rank", required: true },
    { name: "team", required: true },
  ],
  results: [
    { name: "stage", required: false },
    { name: "bracket", required: false },
    { name: "round", required: true },
    { name: "match", required: true },
    { name: "winner", required: false },
    { name: "score", required: false },
    { name: "games", required: false },
    { name: "forfeit", required: false },
  ],
};

/** En-têtes qui ressemblent à une donnée personnelle : refus expliqué. */
const PERSONAL =
  /^(e-?mail|mail|courriel|phone|telephone|téléphone|tel|tél|mobile|portable|address|adresse|birth.*|date_?of_?birth|naissance|date_naissance|password|mot_de_passe|first_?name|last_?name|prenom|prénom|nom_de_famille|age|âge|discord|twitter|instagram|ip)$/iu;

// --- Valeurs ------------------------------------------------------------------------------

type Field<T> = { ok: true; value: T } | { ok: false };

class RowBuilder {
  readonly errors: ImportIssue[] = [];
  readonly warnings: ImportIssue[] = [];

  constructor(
    private readonly limits: ImportLimits,
    readonly at: (field: string) => IssueAt,
  ) {}

  private fail<T>(issue: ImportIssue): Field<T> {
    this.errors.push(issue);
    return { ok: false };
  }

  /** Texte normalisé (null si vide). */
  text(field: string, raw: unknown, max: number, formula: boolean): Field<string | null> {
    if (raw === undefined || raw === null) return { ok: true, value: null };
    if (typeof raw !== "string") {
      return this.fail(error("invalid_value", "Texte attendu.", this.at(field)));
    }
    const out = normalizeText(
      raw,
      { maxLength: Math.min(max, this.limits.maxCellLength), formulaWarning: formula },
      this.at(field),
    );
    if (!out.ok) return this.fail(out.issue);
    this.warnings.push(...out.warnings);
    return { ok: true, value: out.value };
  }

  required<T>(field: string, value: Field<T | null>, label: string): Field<T> {
    if (!value.ok) return value;
    if (value.value === null) {
      return this.fail(error("required", `${label} : valeur obligatoire.`, this.at(field)));
    }
    return { ok: true, value: value.value };
  }

  /** Entier entre `min` et `max` (texte de chiffres en CSV, nombre entier en JSON). */
  integer(
    field: string,
    raw: unknown,
    min: number,
    max: number,
    label: string,
  ): Field<number | null> {
    let value: number;
    if (raw === undefined || raw === null) return { ok: true, value: null };
    if (typeof raw === "number") {
      value = raw;
    } else {
      const text = this.text(field, raw, 200, false);
      if (!text.ok) return text;
      if (text.value === null) return { ok: true, value: null };
      if (!/^\d+$/u.test(text.value)) {
        return this.fail(
          error("invalid_value", `${label} : nombre entier attendu (ex. 3).`, {
            ...this.at(field),
            value: text.value,
          }),
        );
      }
      value = Number(text.value);
    }
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      return this.fail(
        error("invalid_value", `${label} : entier entre ${min} et ${max} attendu.`, {
          ...this.at(field),
          value: String(raw),
        }),
      );
    }
    return { ok: true, value };
  }

  boolean(field: string, raw: unknown, label: string): Field<boolean | null> {
    if (raw === undefined || raw === null) return { ok: true, value: null };
    if (typeof raw === "boolean") return { ok: true, value: raw };
    const text = this.text(field, raw, 200, false);
    if (!text.ok) return text;
    if (text.value === null) return { ok: true, value: null };
    const lower = text.value.toLowerCase();
    if (lower === "true") return { ok: true, value: true };
    if (lower === "false") return { ok: true, value: false };
    return this.fail(
      error("invalid_value", `${label} : true ou false attendu.`, {
        ...this.at(field),
        value: text.value,
      }),
    );
  }

  choice<T extends string>(
    field: string,
    raw: unknown,
    choices: readonly T[],
    fallback: T,
    label: string,
  ): Field<T> {
    const text = this.text(field, raw, 200, false);
    if (!text.ok) return text;
    if (text.value === null) return { ok: true, value: fallback };
    if ((choices as readonly string[]).includes(text.value)) {
      return { ok: true, value: text.value as T };
    }
    return this.fail(
      error("invalid_value", `${label} : une valeur parmi ${choices.join(", ")}.`, {
        ...this.at(field),
        value: text.value,
      }),
    );
  }
}

// --- Lignes par type --------------------------------------------------------------------

type RawRow = Record<string, unknown>;

function participantRow(b: RowBuilder, raw: RawRow, json: boolean): ParticipantRow | null {
  const k = (csv: string, js: string) => (json ? js : csv);
  const name = b.required("name", b.text("name", raw.name, NAME_MAX, true), "Nom");
  const seed = b.integer(k("seed", "seed"), raw.seed, 1, 100_000, "Tête de série");
  const refField = k("external_ref", "externalRef");
  const ref = b.text(refField, raw[refField], EXTERNAL_REF_MAX, false);
  let refOk = ref.ok;
  if (ref.ok && ref.value !== null && !EXTERNAL_REF.test(ref.value)) {
    b.errors.push(
      error(
        "invalid_value",
        "Référence externe : lettres sans accent, chiffres, point, tiret et tiret bas seulement.",
        { ...b.at(refField), value: ref.value },
      ),
    );
    refOk = false;
  }
  const checkedField = k("checked_in", "checkedIn");
  const checkedIn = b.boolean(checkedField, raw[checkedField], "Check-in");
  if (!name.ok || !seed.ok || !ref.ok || !refOk || !checkedIn.ok) return null;
  return { name: name.value, seed: seed.value, externalRef: ref.value, checkedIn: checkedIn.value };
}

function seedingRow(b: RowBuilder, raw: RawRow): SeedingRow | null {
  const rank = b.required("rank", b.integer("rank", raw.rank, 1, 100_000, "Rang"), "Rang");
  const team = b.required("team", b.text("team", raw.team, NAME_MAX, false), "Équipe");
  if (!rank.ok || !team.ok) return null;
  return { rank: rank.value, team: team.value };
}

const SCORE = /^(\d{1,3})-(\d{1,3})$/u;

function parsePair(text: string): [number, number] | null {
  const m = SCORE.exec(text);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function resultRow(b: RowBuilder, raw: RawRow, json: boolean): ResultRow | null {
  const stageRaw = typeof raw.stage === "number" ? String(raw.stage) : raw.stage;
  const stage = b.text("stage", stageRaw, NAME_MAX, false);
  const bracket = b.choice("bracket", raw.bracket, BRACKETS, "winners", "Branche");
  const round = b.required("round", b.integer("round", raw.round, 1, 64, "Tour"), "Tour");
  const match = b.required("match", b.integer("match", raw.match, 1, 1024, "Match"), "Match");
  const winner = b.text("winner", raw.winner, NAME_MAX, false);
  const forfeit = b.choice("forfeit", raw.forfeit, FORFEITS, "none", "Forfait");

  let score: [number, number] | null = null;
  const scoreText = b.text("score", raw.score, 8, false);
  if (scoreText.ok && scoreText.value !== null) {
    score = parsePair(scoreText.value);
    if (!score) {
      b.errors.push(
        error("invalid_value", "Score : manches gagnées, vainqueur d'abord (ex. 2-1).", {
          ...b.at("score"),
          value: scoreText.value,
        }),
      );
    }
  }

  let games: GameRow[] | null = null;
  let gamesOk = true;
  if (json) {
    if (raw.games !== undefined) {
      if (!Array.isArray(raw.games) || raw.games.length === 0 || raw.games.length > MAX_GAMES) {
        b.errors.push(
          error(
            "invalid_value",
            `Manches : liste de 1 à ${MAX_GAMES} manches attendue.`,
            b.at("games"),
          ),
        );
        gamesOk = false;
      } else {
        games = [];
        raw.games.forEach((g: unknown, index) => {
          const game = jsonGame(b, g, index);
          if (game) games!.push(game);
          else gamesOk = false;
        });
      }
    }
  } else {
    const text = b.text("games", raw.games, 64, false);
    if (!text.ok) gamesOk = false;
    else if (text.value !== null) {
      const parts = text.value.split("|");
      const pairs = parts.map((p) => parsePair(p.trim()));
      if (parts.length > MAX_GAMES || pairs.some((p) => p === null)) {
        b.errors.push(
          error(
            "invalid_value",
            `Manches : scores dans l'ordre des emplacements, séparés par | (ex. 13-9|7-13|13-11), ${MAX_GAMES} au maximum.`,
            { ...b.at("games"), value: text.value },
          ),
        );
        gamesOk = false;
      } else {
        games = pairs.map((p) => ({ scores: p!, stats: {} }));
      }
    }
  }

  if (!stage.ok || !bracket.ok || !round.ok || !match.ok || !winner.ok || !forfeit.ok) return null;
  if (!scoreText.ok || (scoreText.value !== null && !score) || !gamesOk) return null;

  // Cohérence entre les champs
  const at = (column: string) => b.at(column);
  if (forfeit.value !== "none") {
    if (score || games) {
      b.errors.push(
        error(
          "invalid_result",
          "Un forfait n'a ni score ni manches : laisse-les vides.",
          at("forfeit"),
        ),
      );
      return null;
    }
    if (forfeit.value === "both" && winner.value !== null) {
      b.errors.push(
        error(
          "invalid_result",
          "Un double forfait n'a pas de vainqueur : laisse « winner » vide.",
          at("winner"),
        ),
      );
      return null;
    }
  } else {
    if (winner.value === null) {
      b.errors.push(
        error("required", "Vainqueur : valeur obligatoire (sauf forfait).", at("winner")),
      );
      return null;
    }
    if (!score && !games) {
      b.errors.push(
        error(
          "required",
          "Donne le score du match (ex. 2-1) ou le détail des manches.",
          at("score"),
        ),
      );
      return null;
    }
  }
  return {
    stage: stage.value,
    bracket: bracket.value,
    round: round.value,
    match: match.value,
    winner: winner.value,
    score,
    games,
    forfeit: forfeit.value,
  };
}

function jsonGame(b: RowBuilder, raw: unknown, index: number): GameRow | null {
  const field = `games[${index}]`;
  const fail = (message: string) => {
    b.errors.push(error("invalid_value", message, b.at(field)));
    return null;
  };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail(`Manche ${index + 1} : objet { scores, stats } attendu.`);
  }
  const g = raw as Record<string, unknown>;
  const unknown = Object.keys(g).filter((k) => k !== "scores" && k !== "stats");
  if (unknown.length > 0) {
    b.errors.push(
      error(
        "unknown_field",
        `Manche ${index + 1} : champ inconnu « ${unknown[0]!.slice(0, 32)} ».`,
        b.at(field),
      ),
    );
    return null;
  }
  const s = g.scores;
  if (
    !Array.isArray(s) ||
    s.length !== 2 ||
    !s.every((x) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0 && x <= 9_999)
  ) {
    return fail(`Manche ${index + 1} : scores des deux emplacements attendus (ex. [13, 9]).`);
  }
  // Map : une clé fournie par le fichier (ex. __proto__) ne devient jamais une propriété
  const stats = new Map<string, string | number>();
  if (g.stats !== undefined) {
    if (typeof g.stats !== "object" || g.stats === null || Array.isArray(g.stats)) {
      return fail(`Manche ${index + 1} : statistiques = objet clé → valeur.`);
    }
    for (const [key, value] of Object.entries(g.stats as Record<string, unknown>)) {
      if (key.length > 32) return fail(`Manche ${index + 1} : clé de statistique trop longue.`);
      if (typeof value === "number") stats.set(key, value);
      else if (typeof value === "string") {
        const text = b.text(`${field}.stats.${key}`, value, 120, true);
        if (!text.ok) return null;
        if (text.value === null) return fail(`Manche ${index + 1} : statistique vide.`);
        stats.set(key, text.value);
      } else return fail(`Manche ${index + 1} : statistique = nombre ou texte.`);
    }
  }
  return { scores: [s[0] as number, s[1] as number], stats: Object.fromEntries(stats) };
}

// --- CSV --------------------------------------------------------------------------------

function csvRows(
  kind: Exclude<ImportKind, "tournament">,
  text: string,
  limits: ImportLimits,
): SourceRow[] {
  const doc = parseCsv(text, limits);
  const specs = CSV_COLUMNS[kind];
  const headerLine = doc.header.line;
  const headerIssues: ImportIssue[] = [];
  const names = doc.header.cells.map((c) => c.normalize("NFC").trim());
  const seen = new Set<string>();
  names.forEach((name, index) => {
    const column = `colonne ${index + 1}`;
    if (name.length === 0) {
      headerIssues.push(
        error("missing_header", "Nom de colonne vide dans l'en-tête.", {
          line: headerLine,
          column,
        }),
      );
    } else if (seen.has(name)) {
      headerIssues.push(
        error("duplicate_column", `Colonne « ${name.slice(0, 40)} » en double.`, {
          line: headerLine,
          column: name.slice(0, 40),
        }),
      );
    } else if (PERSONAL.test(name)) {
      headerIssues.push(
        error(
          "personal_data_column",
          `Colonne « ${name.slice(0, 40)} » refusée : l'import n'accepte aucune donnée personnelle ` +
            "(e-mail, téléphone, adresse, date de naissance…). Retire cette colonne.",
          { line: headerLine, column: name.slice(0, 40) },
        ),
      );
    } else if (!specs.some((s) => s.name === name)) {
      headerIssues.push(
        error(
          "unknown_column",
          `Colonne « ${name.slice(0, 40)} » inconnue. Colonnes possibles : ${specs.map((s) => s.name).join(", ")}.`,
          { line: headerLine, column: name.slice(0, 40) },
        ),
      );
    }
    seen.add(name);
  });
  for (const spec of specs) {
    if (spec.required && !seen.has(spec.name)) {
      headerIssues.push(
        error("missing_column", `Colonne obligatoire « ${spec.name} » absente de l'en-tête.`, {
          line: headerLine,
          column: spec.name,
        }),
      );
    }
  }
  if (headerIssues.length > 0) throw new FileRejectedError(400, headerIssues);

  return doc.records.map((record: CsvRecord) => {
    const b = new RowBuilder(limits, (column) => ({ line: record.line, column }));
    if (record.cells.length !== names.length) {
      return {
        line: record.line,
        path: null,
        data: null,
        errors: [
          error(
            "column_count",
            `${record.cells.length} valeur(s) pour ${names.length} colonne(s) : vérifie les séparateurs ` +
              "et les guillemets de cette ligne.",
            { line: record.line },
          ),
        ],
        warnings: [],
      };
    }
    const raw: RawRow = Object.fromEntries(names.map((n, i) => [n, record.cells[i]]));
    const data =
      kind === "participants"
        ? participantRow(b, raw, false)
        : kind === "seeding"
          ? seedingRow(b, raw)
          : resultRow(b, raw, false);
    return { line: record.line, path: null, data, errors: b.errors, warnings: b.warnings };
  });
}

// --- JSON -------------------------------------------------------------------------------

const ENVELOPE_KEYS: Record<ImportKind, readonly string[]> = {
  participants: ["participants"],
  seeding: ["stageId", "order"],
  results: ["results"],
  tournament: ["tournament", "participants"],
};

const ROW_KEYS: Record<"participants" | "seeding" | "results", readonly string[]> = {
  participants: ["name", "seed", "externalRef", "checkedIn"],
  seeding: ["rank", "team"],
  results: ["stage", "bracket", "round", "match", "winner", "score", "games", "forfeit"],
};

const LIST_KEY = { participants: "participants", seeding: "order", results: "results" } as const;

function jsonImport(kind: ImportKind, text: string, limits: ImportLimits): ParsedImport {
  const doc = parseJsonDocument(text, limits, limits.maxIssues);
  const issues: ImportIssue[] = [];
  const top = (message: string, code: ImportIssue["code"], path = "$") =>
    issues.push(error(code, message, { path }));
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new FileRejectedError(400, [
      error(
        "invalid_value",
        `Objet attendu : { "format": "${JSON_FORMAT_ID}", "version": 1, "kind": … }.`,
        { path: "$" },
      ),
    ]);
  }
  const d = doc as Record<string, unknown>;
  if (d.format !== JSON_FORMAT_ID)
    top(`« format » doit valoir « ${JSON_FORMAT_ID} ».`, "unsupported_version", "format");
  if (d.version !== JSON_VERSION)
    top(
      `Version ${String(d.version).slice(0, 10)} non prise en charge : seule la version ${JSON_VERSION} l'est.`,
      "unsupported_version",
      "version",
    );
  if (d.kind !== kind)
    top(`« kind » doit valoir « ${kind} », le type de cet import.`, "kind_mismatch", "kind");
  const allowed = new Set(["format", "version", "kind", ...ENVELOPE_KEYS[kind]]);
  for (const key of Object.keys(d)) {
    if (!allowed.has(key))
      top(`Champ inconnu « ${key.slice(0, 40)} ».`, "unknown_field", jsonPath([key]));
  }
  if (issues.length > 0) throw new FileRejectedError(400, issues);

  let stageId: string | null = null;
  if (kind === "seeding" && d.stageId !== undefined) {
    if (typeof d.stageId !== "string" || d.stageId.length === 0 || d.stageId.length > 64) {
      throw new FileRejectedError(400, [
        error("invalid_value", "« stageId » : identifiant de phase attendu.", { path: "stageId" }),
      ]);
    }
    stageId = d.stageId;
  }

  let tournament: CreateTournamentInput | null = null;
  if (kind === "tournament") {
    const parsed = createTournamentSchema.safeParse(d.tournament);
    if (!parsed.success) {
      throw new FileRejectedError(
        400,
        parsed.error.issues.slice(0, limits.maxIssues).map((i) =>
          error(i.code === "unrecognized_keys" ? "unknown_field" : "invalid_value", i.message, {
            path: jsonPath([
              "tournament",
              ...i.path.map((p) => (typeof p === "symbol" ? String(p) : p)),
            ]),
          }),
        ),
      );
    }
    tournament = parsed.data;
  }

  const listKey = kind === "tournament" ? "participants" : LIST_KEY[kind];
  const rowKind = kind === "tournament" ? "participants" : kind;
  const list = d[listKey];
  if (list === undefined && kind === "tournament") {
    return { kind, format: "json", rows: [], stageId, tournament, issues: [] };
  }
  if (!Array.isArray(list)) {
    throw new FileRejectedError(400, [
      error("required", `« ${listKey} » : liste attendue.`, { path: listKey }),
    ]);
  }
  if (list.length === 0 && kind !== "tournament") {
    throw new FileRejectedError(400, [
      error("empty_file", `« ${listKey} » est vide : rien à importer.`, { path: listKey }),
    ]);
  }
  if (list.length > limits.maxRows) {
    throw new FileRejectedError(400, [
      error("too_many_rows", `Trop de lignes : ${limits.maxRows} au maximum.`, { path: listKey }),
    ]);
  }
  const rows = list.map((item: unknown, index): SourceRow => {
    const path = jsonPath([listKey, index]);
    const b = new RowBuilder(limits, (field) => ({ path: `${path}.${field}`, column: field }));
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return {
        line: null,
        path,
        data: null,
        errors: [error("invalid_value", "Objet attendu.", { path })],
        warnings: [],
      };
    }
    const raw = item as RawRow;
    const unknown = Object.keys(raw).filter((k) => !ROW_KEYS[rowKind].includes(k));
    if (unknown.length > 0) {
      return {
        line: null,
        path,
        data: null,
        errors: unknown.map((k) =>
          error(
            PERSONAL.test(k) ? "personal_data_column" : "unknown_field",
            PERSONAL.test(k)
              ? `Champ « ${k.slice(0, 40)} » refusé : l'import n'accepte aucune donnée personnelle (e-mail, téléphone…).`
              : `Champ inconnu « ${k.slice(0, 40)} ». Champs possibles : ${ROW_KEYS[rowKind].join(", ")}.`,
            { path: `${path}.${k.slice(0, 40)}`, column: k.slice(0, 40) },
          ),
        ),
        warnings: [],
      };
    }
    const data =
      rowKind === "participants"
        ? participantRow(b, raw, true)
        : rowKind === "seeding"
          ? seedingRow(b, raw)
          : resultRow(b, raw, true);
    // Chemin complet sur chaque problème (participants[12].seed)
    const fix = (i: ImportIssue): ImportIssue => ({
      ...i,
      path: i.path ?? `${path}${i.column ? `.${i.column}` : ""}`,
    });
    return { line: null, path, data, errors: b.errors.map(fix), warnings: b.warnings.map(fix) };
  });
  return { kind, format: "json", rows, stageId, tournament, issues: [] };
}

/**
 * Analyse complète d'un fichier déjà décodé (`decodeImportFile`) : structure, en-tête ou
 * enveloppe, puis chaque ligne. Les erreurs du fichier entier lèvent `FileRejectedError` ; les
 * erreurs d'une ligne restent sur la ligne.
 */
export function parseImport(
  kind: ImportKind,
  format: ImportFileFormat,
  text: string,
  limits: ImportLimits,
): ParsedImport {
  if (format === "json") return jsonImport(kind, text, limits);
  if (kind === "tournament") {
    throw new FileRejectedError(415, [
      error(
        "unsupported_type",
        "L'import d'un tournoi se fait en JSON seulement (structure imbriquée).",
      ),
    ]);
  }
  return {
    kind,
    format: "csv",
    rows: csvRows(kind, text, limits),
    stageId: null,
    tournament: null,
    issues: [],
  };
}

/** Format du texte : JSON s'il commence par « { » ou « [ », sinon CSV. Déterministe. */
export const formatOf = (text: string): ImportFileFormat =>
  /^[{[]/u.test(text.trimStart()) ? "json" : "csv";
