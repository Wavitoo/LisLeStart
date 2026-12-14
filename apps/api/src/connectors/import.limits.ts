/**
 * Plafonds d'un import et nettoyage des entrées de recherche, communs à tous les connecteurs.
 * Documentés dans docs/connectors/guide.md (« Plafonds d'import »).
 */
import { InvalidReferenceError } from "./connector.errors";
import { cleanText } from "./text";

export interface ImportLimits {
  /** Inscrits au plus dans un événement importé. */
  maxParticipants: number;
  /** Sets (matchs) au plus dans un événement importé. */
  maxMatches: number;
}

/**
 * 1024 inscrits et 4096 sets : bien au-delà des tournois de la démo, assez bas pour qu'un import
 * reste raisonnable en requêtes (environ 4096 / 9 ≈ 460 pages de sets au pire, sous la limite de
 * requêtes) et en taille de transaction.
 */
export const DEFAULT_IMPORT_LIMITS: Readonly<ImportLimits> = {
  maxParticipants: 1024,
  maxMatches: 4096,
};

export const SEARCH_NAME_MIN = 2;
export const SEARCH_NAME_MAX = 60;
export const SEARCH_PAGE_MAX = 50;
export const SEARCH_PAGE_SIZE = 10;

/** Nom recherché : Unicode normalisé, caractères de contrôle retirés, longueur bornée. */
export function normalizeSearchName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new InvalidReferenceError("Indique le nom du tournoi à rechercher.", "name");
  }
  const name = cleanText(raw.normalize("NFC"));
  const length = [...name].length;
  if (length < SEARCH_NAME_MIN || length > SEARCH_NAME_MAX) {
    throw new InvalidReferenceError(
      `Le nom recherché fait entre ${SEARCH_NAME_MIN} et ${SEARCH_NAME_MAX} caractères.`,
      "name",
    );
  }
  return name;
}

/** Numéro de page : entier de 1 à `SEARCH_PAGE_MAX` (1 par défaut). */
export function normalizePage(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return 1;
  const page = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(page) || page < 1 || page > SEARCH_PAGE_MAX) {
    throw new InvalidReferenceError(`La page est un entier de 1 à ${SEARCH_PAGE_MAX}.`, "page");
  }
  return page;
}

export function tooLargeMessage(what: "inscrits" | "sets", count: number, max: number): string {
  return (
    `Événement trop grand pour être importé : ${count} ${what} (au plus ${max}). ` +
    "Importe un événement plus petit."
  );
}
