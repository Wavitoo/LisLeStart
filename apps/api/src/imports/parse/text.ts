/**
 * Règles d'une valeur de texte importée (#47), CSV comme JSON. Pur.
 *
 * - Normalisation Unicode NFC (« é » composé ou décomposé donnent la même valeur).
 * - Espaces en début et en fin retirés (neutralisés) ; une valeur vide devient « absente ».
 * - Refusés (erreur `invalid_character`) : caractères de contrôle (C0, C1, y compris tabulation et
 *   retour à la ligne dans une valeur), caractères de largeur nulle et de direction du texte
 *   (U+200B à U+200F, U+202A à U+202E, U+2060 à U+2064, U+2066 à U+2069, U+FEFF), séparateurs de
 *   ligne et de paragraphe (U+2028, U+2029). Ils rendent un nom trompeur à l'écran.
 * - Longueur maximale (en caractères) : `cell_too_long`.
 * - Valeur qui commence par =, +, -, @ : acceptée comme du TEXTE, avec l'avertissement
 *   `formula_like` (un tableur l'exécuterait comme une formule). Rien n'est jamais interprété.
 * Le HTML reste du texte brut : « <b>x</b> » est un nom de 8 caractères, jamais du balisage.
 */
import type { ImportIssue } from "@lislestart/shared";
import { error, warning, type IssueAt } from "./issues";

/**
 * Caractères de contrôle (Cc : C0, DEL, C1), de format (Cf : largeur nulle, direction du texte,
 * BOM, trait d'union conditionnel…) et séparateurs de ligne et de paragraphe Unicode.
 */
const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const FORMULA_START = /^[=+\-@]/u;

export interface TextRules {
  maxLength: number;
  /** Signaler une valeur qui ressemble à une formule de tableur (colonnes de texte libre). */
  formulaWarning: boolean;
}

export type TextOutcome =
  { ok: true; value: string | null; warnings: ImportIssue[] } | { ok: false; issue: ImportIssue };

/** Valeur normalisée (null si vide), ou l'erreur de la cellule. */
export function normalizeText(raw: string, rules: TextRules, at: IssueAt): TextOutcome {
  const value = raw.normalize("NFC").trim();
  if (FORBIDDEN.test(value)) {
    return {
      ok: false,
      issue: error(
        "invalid_character",
        "Caractère interdit (contrôle, retour à la ligne, largeur nulle ou direction du texte) : " +
          "retire-le de la valeur.",
        { ...at, value },
      ),
    };
  }
  const length = [...value].length;
  if (length > rules.maxLength) {
    return {
      ok: false,
      issue: error(
        "cell_too_long",
        `Valeur trop longue : ${length} caractères pour ${rules.maxLength} au maximum.`,
        { ...at, value },
      ),
    };
  }
  if (value.length === 0) return { ok: true, value: null, warnings: [] };
  const warnings =
    rules.formulaWarning && FORMULA_START.test(value)
      ? [
          warning(
            "formula_like",
            "La valeur commence par =, +, - ou @ : elle est gardée comme du texte, jamais " +
              "calculée. Vérifie qu'il ne s'agit pas d'une formule de tableur.",
            { ...at, value },
          ),
        ]
      : [];
  return { ok: true, value, warnings };
}
