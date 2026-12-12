import type { FileImportKind, FileImportRow } from "@lislestart/shared";

/*
 * Lecture d'un import CSV ou JSON, validé ligne par ligne avant l'aperçu. Le serveur revalide
 * tout : ce contrôle sert à montrer chaque erreur avec son numéro de ligne avant l'envoi.
 *
 * Participants : colonnes `nom` (obligatoire), `tete_de_serie`, `joueurs` (séparés par « | »).
 * Résultats : colonnes `match` (identifiant) et `score` (« 2-1 »).
 */

export interface ParsedLine {
  /** Numéro de ligne du fichier (CSV : en-tête = ligne 1) ou position dans le tableau JSON. */
  line: number;
  row: FileImportRow | null;
  errors: string[];
}

export interface ParseResult {
  /** Erreur qui empêche toute lecture (fichier vide, JSON invalide, colonne manquante). */
  fatal: string | null;
  lines: ParsedLine[];
}

const REQUIRED: Record<FileImportKind, string[]> = {
  participants: ["nom"],
  results: ["match", "score"],
};

/** Découpe une ligne CSV : séparateur « , » ou « ; », champs entre guillemets ("" = guillemet). */
function splitCsvLine(line: string, separator: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === separator) {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function csvRecords(text: string): { line: number; record: Record<string, string> }[] | string {
  const lines = text.split(/\r?\n/);
  const header = lines[0] ?? "";
  const separator = header.includes(";") && !header.includes(",") ? ";" : ",";
  const columns = splitCsvLine(header, separator).map((name) => name.toLowerCase());
  const records: { line: number; record: Record<string, string> }[] = [];
  lines.slice(1).forEach((content, index) => {
    if (content.trim() === "") return;
    const cells = splitCsvLine(content, separator);
    records.push({
      line: index + 2,
      record: Object.fromEntries(columns.map((name, i) => [name, cells[i] ?? ""])),
    });
  });
  return records;
}

function jsonRecords(text: string): { line: number; record: Record<string, string> }[] | string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "Le fichier JSON est illisible : vérifie les virgules et les guillemets.";
  }
  if (!Array.isArray(data))
    return "Le fichier JSON doit contenir un tableau d'objets ([ {…}, {…} ]).";
  return data.map((item, index) => ({
    line: index + 1,
    record:
      item && typeof item === "object"
        ? Object.fromEntries(
            Object.entries(item as Record<string, unknown>).map(([key, value]) => [
              key.toLowerCase(),
              Array.isArray(value) ? value.join("|") : value == null ? "" : String(value),
            ]),
          )
        : {},
  }));
}

function parseParticipant(record: Record<string, string>, seeds: Set<number>, names: Set<string>) {
  const errors: string[] = [];
  const name = record.nom?.trim() ?? "";
  if (name === "") errors.push("Nom manquant.");
  else if (name.length > 80) errors.push("Nom trop long (80 caractères maximum).");
  else if (names.has(name.toLowerCase())) errors.push(`« ${name} » apparaît déjà plus haut.`);
  names.add(name.toLowerCase());

  const rawSeed = record.tete_de_serie?.trim() ?? "";
  let seed: number | null = null;
  if (rawSeed !== "") {
    seed = Number(rawSeed);
    if (!Number.isInteger(seed) || seed < 1) {
      errors.push(`Tête de série « ${rawSeed} » invalide : un entier à partir de 1.`);
      seed = null;
    } else if (seeds.has(seed)) {
      errors.push(`Tête de série ${seed} déjà attribuée plus haut.`);
    } else seeds.add(seed);
  }
  const players = (record.joueurs ?? "")
    .split("|")
    .map((player) => player.trim())
    .filter(Boolean);
  return {
    row: errors.length ? null : ({ kind: "participants", name, seed, players } as const),
    errors,
  };
}

function parseResult(record: Record<string, string>, matchIds: ReadonlySet<string>) {
  const errors: string[] = [];
  const matchId = record.match?.trim() ?? "";
  if (matchId === "") errors.push("Identifiant de match manquant.");
  else if (!matchIds.has(matchId)) errors.push(`Match « ${matchId} » inconnu dans ce tournoi.`);
  const score = record.score?.trim() ?? "";
  const scores = /^\d+-\d+$/.test(score) ? score.split("-").map(Number) : null;
  if (!scores) errors.push(`Score « ${score} » invalide : écris-le « 2-1 ».`);
  return {
    row: errors.length || !scores ? null : ({ kind: "results", matchId, scores } as const),
    errors,
  };
}

export function parseImport(
  text: string,
  format: "csv" | "json",
  kind: FileImportKind,
  matchIds: ReadonlySet<string> = new Set(),
): ParseResult {
  if (text.trim() === "") return { fatal: "Le fichier est vide.", lines: [] };
  const records = format === "json" ? jsonRecords(text) : csvRecords(text);
  if (typeof records === "string") return { fatal: records, lines: [] };
  if (records.length === 0) return { fatal: "Aucune ligne à importer après l'en-tête.", lines: [] };

  if (format === "csv") {
    const missing = REQUIRED[kind].filter((column) => !(column in (records[0]?.record ?? {})));
    if (missing.length > 0) {
      return { fatal: `Colonne manquante dans l'en-tête : ${missing.join(", ")}.`, lines: [] };
    }
  }

  const seeds = new Set<number>();
  const names = new Set<string>();
  return {
    fatal: null,
    lines: records.map(({ line, record }) => ({
      line,
      ...(kind === "participants"
        ? parseParticipant(record, seeds, names)
        : parseResult(record, matchIds)),
    })),
  };
}
