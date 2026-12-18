/**
 * Premier contrôle d'un fichier importé (#47), sur ses OCTETS : jamais sur le nom, l'extension ni
 * le Content-Type annoncés par le client. Pur : aucune E/S.
 *
 * 1. Signature : tableur (xlsx, ods = archive zip ; xls = OLE), archive (zip, gzip, 7z, rar), PDF,
 *    image, exécutable, HTML ou XML → 415.
 * 2. Octet nul n'importe où → 415 (contenu binaire : un CSV ou un JSON n'en contient jamais).
 * 3. UTF-8 strict : la première séquence invalide est signalée avec sa ligne (400). La marque
 *    d'ordre d'octets (BOM) UTF-8 est tolérée et retirée ; une BOM UTF-16 ou UTF-32 est refusée.
 */
import { rejectFile } from "./issues";

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b);

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** Signatures refusées, avec le type affiché dans le message. */
const SIGNATURES: { bytes: readonly number[]; label: string; offset?: number }[] = [
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: "archive zip ou tableur (xlsx, ods)" },
  { bytes: [0x50, 0x4b, 0x05, 0x06], label: "archive zip" },
  { bytes: [0x50, 0x4b, 0x07, 0x08], label: "archive zip" },
  { bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], label: "tableur xls (Office 97)" },
  { bytes: ascii("%PDF-"), label: "PDF" },
  { bytes: [0x1f, 0x8b], label: "archive gzip" },
  { bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], label: "archive 7z" },
  { bytes: ascii("Rar!"), label: "archive rar" },
  { bytes: [0x89, 0x50, 0x4e, 0x47], label: "image PNG" },
  { bytes: [0xff, 0xd8, 0xff], label: "image JPEG" },
  { bytes: ascii("GIF8"), label: "image GIF" },
  { bytes: ascii("WEBP"), label: "image WebP", offset: 8 },
  { bytes: [0x7f, 0x45, 0x4c, 0x46], label: "exécutable" },
  { bytes: ascii("MZ"), label: "exécutable" },
  { bytes: [0xff, 0xfe], label: "texte UTF-16" },
  { bytes: [0xfe, 0xff], label: "texte UTF-16" },
];

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

const unsupported = (label: string): never =>
  rejectFile(
    415,
    "unsupported_type",
    `Type de fichier refusé (${label}) : envoie un fichier CSV ou JSON en texte UTF-8.`,
  );

/** Numéro de ligne (à partir de 1) de l'octet `offset`. */
function lineAt(bytes: Uint8Array, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < bytes.length; i++) if (bytes[i] === 0x0a) line++;
  return line;
}

/**
 * Position de la première séquence UTF-8 invalide (surlongue, substitut UTF-16, au-delà de
 * U+10FFFF, tronquée), ou -1. Même règle que `TextDecoder` en mode strict.
 */
export function firstInvalidUtf8(bytes: Uint8Array): number {
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i]!;
    if (b < 0x80) {
      i++;
      continue;
    }
    let need: number;
    let min: number;
    let max = 0xbf;
    if (b >= 0xc2 && b <= 0xdf) {
      need = 1;
      min = 0x80;
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      min = b === 0xe0 ? 0xa0 : 0x80;
      if (b === 0xed) max = 0x9f; // substituts UTF-16 interdits
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      min = b === 0xf0 ? 0x90 : 0x80;
      if (b === 0xf4) max = 0x8f; // au-delà de U+10FFFF
    } else {
      return i;
    }
    for (let k = 1; k <= need; k++) {
      const c = bytes[i + k];
      if (c === undefined) return i;
      const lo = k === 1 ? min : 0x80;
      const hi = k === 1 ? max : 0xbf;
      if (c < lo || c > hi) return i;
    }
    i += need + 1;
  }
  return -1;
}

/** Type par les octets, puis décodage UTF-8 strict. Renvoie le texte, sans BOM. */
export function decodeImportFile(bytes: Uint8Array): string {
  let start = 0;
  if (startsWith(bytes, UTF8_BOM)) start = UTF8_BOM.length;
  const body = bytes.subarray(start);
  if (startsWith(body, [0x00, 0x00, 0xfe, 0xff]) || startsWith(body, [0xff, 0xfe, 0x00, 0x00])) {
    unsupported("texte UTF-32");
  }
  for (const s of SIGNATURES) if (startsWith(body, s.bytes, s.offset ?? 0)) unsupported(s.label);
  if (body.includes(0x00)) unsupported("contenu binaire : octet nul");

  // HTML ou XML : premier caractère visible « < » (un CSV commence par son en-tête, un JSON par
  // « { ») ; le contenu n'est jamais interprété, il est simplement refusé
  const first = body.findIndex((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
  if (first >= 0 && body[first] === 0x3c) unsupported("HTML ou XML");

  const invalid = firstInvalidUtf8(body);
  if (invalid >= 0) {
    rejectFile(
      400,
      "invalid_encoding",
      "Encodage invalide : le fichier doit être en UTF-8 (enregistre-le en « CSV UTF-8 » ou en " +
        "JSON UTF-8).",
      { line: lineAt(body, invalid) },
    );
  }
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
  if (text.trim().length === 0) rejectFile(400, "empty_file", "Le fichier est vide.");
  return text;
}
