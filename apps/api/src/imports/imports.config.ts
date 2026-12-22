/**
 * Configuration de l'import de fichiers (#47), lue une fois au démarrage et validée par zod.
 * Chaque valeur a un défaut documenté (docs/import.md) et des bornes : un réglage hors bornes
 * arrête le démarrage avec un message clair. Aucune valeur secrète.
 */
import { z } from "zod";

/** Limites de l'analyse, appliquées par les fonctions pures (`parse/`). */
export interface ImportLimits {
  /** Taille maximale du fichier, en octets (vérifiée avant et pendant la lecture : 413). */
  maxBytes: number;
  /** Lignes de données maximales (CSV) ou éléments maximaux (JSON). */
  maxRows: number;
  /** Colonnes maximales d'un CSV. */
  maxColumns: number;
  /** Longueur maximale d'une cellule ou d'un texte JSON, en caractères. */
  maxCellLength: number;
  /** Profondeur maximale d'un document JSON (objets et listes imbriqués). */
  maxJsonDepth: number;
  /** Nombre total maximal de clés d'un document JSON. */
  maxJsonKeys: number;
  /** Problèmes renvoyés au plus (le total est toujours donné). */
  maxIssues: number;
}

export interface ImportsConfig {
  limits: ImportLimits;
  /** Durée de vie d'un aperçu non validé. */
  previewTtlMs: number;
  /** Intervalle de la tâche qui expire les aperçus. */
  sweepIntervalMs: number;
  /** Délai maximal de la transaction de validation (une phase de 256 équipes = 511 matchs). */
  transactionTimeoutMs: number;
}

/** Plafond absolu d'un fichier, quel que soit le réglage. */
export const IMPORT_HARD_MAX_BYTES = 10 * 1024 * 1024;

const int = (def: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(def);

const schema = z.object({
  IMPORT_MAX_BYTES: int(1024 * 1024, 1024, IMPORT_HARD_MAX_BYTES),
  IMPORT_MAX_ROWS: int(2_000, 1, 20_000),
  IMPORT_MAX_COLUMNS: int(16, 4, 64),
  IMPORT_MAX_CELL_LENGTH: int(200, 16, 2_000),
  IMPORT_MAX_JSON_DEPTH: int(6, 4, 16),
  IMPORT_MAX_JSON_KEYS: int(20_000, 100, 200_000),
  IMPORT_MAX_ISSUES: int(100, 10, 1_000),
  IMPORT_PREVIEW_TTL_MINUTES: int(30, 1, 24 * 60),
  IMPORT_SWEEP_INTERVAL_MINUTES: int(5, 1, 60),
  IMPORT_TRANSACTION_TIMEOUT_SECONDS: int(60, 5, 600),
});

export function loadImportsConfig(env: NodeJS.ProcessEnv = process.env): ImportsConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(
      `Configuration de l'import de fichiers invalide (${issue.path.join(".")}) : ${issue.message}`,
    );
  }
  const c = parsed.data;
  return {
    limits: {
      maxBytes: c.IMPORT_MAX_BYTES,
      maxRows: c.IMPORT_MAX_ROWS,
      maxColumns: c.IMPORT_MAX_COLUMNS,
      maxCellLength: c.IMPORT_MAX_CELL_LENGTH,
      maxJsonDepth: c.IMPORT_MAX_JSON_DEPTH,
      maxJsonKeys: c.IMPORT_MAX_JSON_KEYS,
      maxIssues: c.IMPORT_MAX_ISSUES,
    },
    previewTtlMs: c.IMPORT_PREVIEW_TTL_MINUTES * 60_000,
    sweepIntervalMs: c.IMPORT_SWEEP_INTERVAL_MINUTES * 60_000,
    transactionTimeoutMs: c.IMPORT_TRANSACTION_TIMEOUT_SECONDS * 1000,
  };
}

export const DEFAULT_IMPORTS_CONFIG: ImportsConfig = loadImportsConfig({});

export const IMPORTS_CONFIG = Symbol("IMPORTS_CONFIG");
