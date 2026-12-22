/**
 * Analyseur CSV strict (RFC 4180), écrit à la main pour #47 : pur, sans dépendance, borné.
 *
 * - Séparateur choisi sur l'EN-TÊTE, de façon déterministe : « ; » si la première ligne contient
 *   au moins un « ; » et aucune « , » hors guillemets, sinon « , ». Jamais deviné sur les données.
 * - Champs entre guillemets : guillemets doublés (« "" » → « " »), séparateurs et retours à la
 *   ligne permis dans le champ. Fin de ligne CRLF, LF ou CR.
 * - Un guillemet dans un champ sans guillemets, ou suivi d'autre chose qu'un séparateur ou une
 *   fin de ligne, est refusé (`invalid_quote`) ; un guillemet jamais fermé est signalé à la ligne
 *   où il s'ouvre (`unclosed_quote`). L'analyse s'arrête alors : la suite n'est pas fiable.
 * - Chaque enregistrement garde le numéro de sa PREMIÈRE ligne physique : un champ sur plusieurs
 *   lignes décale correctement les numéros suivants.
 * - Lignes vides (ou faites seulement de séparateurs) ignorées.
 * - Limites : `maxRows` enregistrements de données, `maxColumns` colonnes (400 au-delà).
 */
import { FileRejectedError, error, rejectFile } from "./issues";

export interface CsvRecord {
  /** Première ligne physique de l'enregistrement (1 = en-tête). */
  line: number;
  cells: string[];
}

export interface CsvDocument {
  delimiter: "," | ";";
  header: CsvRecord;
  records: CsvRecord[];
}

/** Plus grand texte CSV analysé, en caractères. */
const MAX_CSV_CHARS = 20_000_000;

export interface CsvLimits {
  maxRows: number;
  maxColumns: number;
}

/** Séparateur d'après la première ligne (hors guillemets). */
export function detectDelimiter(text: string): "," | ";" {
  let quoted = false;
  let commas = 0;
  let semicolons = 0;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c === ",") commas++;
    else if (!quoted && c === ";") semicolons++;
  }
  return semicolons > 0 && commas === 0 ? ";" : ",";
}

const isBlank = (cells: string[]) => cells.every((c) => c.length === 0);

export function parseCsv(text: string, limits: CsvLimits): CsvDocument {
  if (typeof text !== "string") {
    rejectFile(400, "invalid_value", "Contenu CSV invalide : texte attendu.");
  }
  const delimiter = detectDelimiter(text);
  const records: CsvRecord[] = [];
  const state: { header: CsvRecord | null } = { header: null };

  let line = 1; // ligne physique courante
  let recordLine = 1;
  let cells: string[] = [];
  let field = "";
  let fieldQuoted = false;
  let quoteLine = 1;
  let i = 0;
  // Borne dure de la boucle d'analyse (le corps de la requête est déjà plafonné plus haut)
  if (text.length > MAX_CSV_CHARS) {
    rejectFile(413, "file_too_large", "Fichier CSV trop volumineux.");
  }
  const n = Math.min(text.length, MAX_CSV_CHARS);

  const endField = () => {
    // Au-delà de la limite de colonnes : on compte sans garder (mémoire bornée)
    if (cells.length <= limits.maxColumns) cells.push(field);
    field = "";
    fieldQuoted = false;
  };

  const endRecord = () => {
    endField();
    const record = { line: recordLine, cells };
    cells = [];
    if (!state.header) {
      if (isBlank(record.cells)) return; // lignes vides avant l'en-tête
      if (record.cells.length > limits.maxColumns) {
        rejectFile(400, "too_many_columns", `Trop de colonnes : ${limits.maxColumns} au maximum.`, {
          line: record.line,
        });
      }
      state.header = record;
      return;
    }
    if (isBlank(record.cells)) return;
    if (records.length >= limits.maxRows) {
      rejectFile(400, "too_many_rows", `Trop de lignes : ${limits.maxRows} au maximum.`, {
        line: record.line,
      });
    }
    records.push(record);
  };

  /** Consomme une fin de ligne (CRLF, LF ou CR) à la position i ; renvoie sa longueur. */
  const lineBreak = (at: number): number => {
    const c = text[at];
    if (c === "\r") return text[at + 1] === "\n" ? 2 : 1;
    if (c === "\n") return 1;
    return 0;
  };

  while (i < n) {
    const c = text[i]!;
    if (field.length === 0 && !fieldQuoted && c === '"') {
      // Champ entre guillemets
      fieldQuoted = true;
      quoteLine = line;
      i++;
      let closed = false;
      while (i < n) {
        const q = text[i]!;
        if (q === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          closed = true;
          i++;
          break;
        }
        const br = lineBreak(i);
        if (br > 0) {
          field += text.slice(i, i + br);
          line++;
          i += br;
          continue;
        }
        field += q;
        i++;
      }
      if (!closed) {
        rejectFile(
          400,
          "unclosed_quote",
          "Guillemet jamais fermé : la valeur qui commence à cette ligne n'a pas de guillemet de " +
            "fin.",
          { line: quoteLine },
        );
      }
      // Après le guillemet fermant : séparateur, fin de ligne ou fin du fichier seulement
      const next = text[i];
      if (next !== undefined && next !== delimiter && lineBreak(i) === 0) {
        rejectFile(
          400,
          "invalid_quote",
          "Guillemet mal placé : après le guillemet fermant, il faut un séparateur ou une fin " +
            'de ligne (un guillemet dans une valeur s\'écrit "").',
          { line },
        );
      }
      continue;
    }
    if (c === delimiter) {
      endField();
      i++;
      continue;
    }
    const br = lineBreak(i);
    if (br > 0) {
      endRecord();
      line++;
      i += br;
      recordLine = line;
      continue;
    }
    if (c === '"') {
      rejectFile(
        400,
        "invalid_quote",
        'Guillemet mal placé : une valeur qui contient un guillemet s\'écrit entre guillemets, avec le guillemet doublé ("").',
        { line },
      );
    }
    field += c;
    i++;
  }
  // Dernier enregistrement sans fin de ligne
  if (field.length > 0 || fieldQuoted || cells.length > 0) endRecord();

  const header = state.header;
  if (!header) {
    throw new FileRejectedError(400, [
      error("missing_header", "En-tête manquant : la première ligne doit nommer les colonnes."),
    ]);
  }
  return { delimiter, header, records };
}
