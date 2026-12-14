/**
 * Nettoyage des textes reçus d'une source externe ou saisis dans une recherche : caractères de
 * contrôle (C0, C1), espaces et marques invisibles (U+200B à U+200F), contrôles de direction
 * (U+202A à U+202E, U+2066 à U+2069) et BOM remplacés par une espace, puis espaces superflus
 * retirés. Rien d'autre n'est modifié : les noms restent tels que reçus (attribution).
 */
function isInvisible(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

export function cleanText(value: string): string {
  let out = "";
  for (const char of value) out += isInvisible(char.codePointAt(0)!) ? " " : char;
  return out.replace(/\s+/g, " ").trim();
}
