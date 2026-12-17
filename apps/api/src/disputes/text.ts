/**
 * Textes libres des litiges (#44) : déclaration écrite d'un camp, note de l'administrateur.
 * Stockés en texte brut (jamais interprétés comme du HTML), normalisés en NFC, sans caractères
 * de contrôle ni caractères de mise en forme invisibles (sauf saut de ligne et tabulation).
 */
import { z } from "zod";

// Contrôles C0 et C1 (sauf \t et \n), séparateurs Unicode, marques bidi et caractères invisibles
const UNSAFE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

export function cleanText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Texte borné et nettoyé ; la longueur se vérifie APRÈS le nettoyage. */
export const boundedText = (label: string, max: number) =>
  z
    .string({ error: `${label} : texte attendu.` })
    .max(max * 2, { error: `${label} : ${max} caractères maximum.` })
    .transform(cleanText)
    .pipe(
      z
        .string()
        .min(1, { error: `${label} : ne peut pas être vide.` })
        .max(max, { error: `${label} : ${max} caractères maximum.` }),
    );
