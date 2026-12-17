/**
 * Images de preuve (#44) : type déterminé par les OCTETS du fichier (jamais par l'en-tête
 * Content-Type ni par l'extension du client), puis réécriture sans métadonnées.
 *
 * La réécriture parcourt toute la structure du fichier (blocs PNG, segments JPEG, blocs RIFF de
 * WebP) : un fichier mal formé est refusé, et seuls les blocs nécessaires à l'image sont recopiés.
 * Sont retirés : EXIF (position GPS, appareil, date), XMP, commentaires, textes PNG, vignettes
 * et toute donnée après la fin de l'image (fichier « polyglotte »). Aucun décodage des pixels,
 * aucune dépendance : fonctions pures sur un Buffer déjà borné en taille.
 */
import { crc32 } from "node:zlib";

export const EVIDENCE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type EvidenceMime = (typeof EVIDENCE_MIME_TYPES)[number];

export type ImageRejectionCode = "unsupported_type" | "malformed" | "dimensions";

export class ImageRejectedError extends Error {
  constructor(
    readonly code: ImageRejectionCode,
    message: string,
  ) {
    super(message);
    this.name = "ImageRejectedError";
  }
}

export interface ImageLimits {
  maxDimension: number;
  maxPixels: number;
}

export interface SanitizedImage {
  mime: EvidenceMime;
  data: Buffer;
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Octets nécessaires à `sniffImage`. */
export const SNIFF_BYTES = 12;

/**
 * Type d'image d'après les premiers octets (signature), ou null : SVG, HTML, PDF, exécutable,
 * archive et tout le reste sont refusés, quel que soit le nom ou le type annoncé.
 */
export function sniffImage(head: Uint8Array): EvidenceMime | null {
  const b = Buffer.from(head.buffer, head.byteOffset, head.byteLength);
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (
    b.length >= 12 &&
    b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

const malformed = (detail: string) =>
  new ImageRejectedError("malformed", `Image illisible ou endommagée (${detail}).`);

function checkDimensions(width: number, height: number, limits: ImageLimits): void {
  if (width < 1 || height < 1) throw malformed("dimensions nulles");
  if (width > limits.maxDimension || height > limits.maxDimension) {
    throw new ImageRejectedError(
      "dimensions",
      `Image trop grande : ${width} × ${height} pixels (maximum ${limits.maxDimension} de côté).`,
    );
  }
  if (width * height > limits.maxPixels) {
    throw new ImageRejectedError(
      "dimensions",
      `Image trop grande : ${width * height} pixels (maximum ${limits.maxPixels}).`,
    );
  }
}

/**
 * Vérifie la structure de l'image et la réécrit sans métadonnées.
 * @throws ImageRejectedError (`unsupported_type` → 415, `malformed` → 400, `dimensions` → 413)
 */
export function sanitizeImage(data: Buffer, limits: ImageLimits): SanitizedImage {
  const mime = sniffImage(data.subarray(0, SNIFF_BYTES));
  switch (mime) {
    case "image/png":
      return { mime, ...sanitizePng(data, limits) };
    case "image/jpeg":
      return { mime, ...sanitizeJpeg(data, limits) };
    case "image/webp":
      return { mime, ...sanitizeWebp(data, limits) };
    default:
      throw new ImageRejectedError(
        "unsupported_type",
        "Type de fichier refusé : seules les images PNG, JPEG et WebP sont acceptées.",
      );
  }
}

interface Rewritten {
  data: Buffer;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------------------------
// PNG : blocs (longueur, type, données, CRC)
// ---------------------------------------------------------------------------------------------

/** Blocs facultatifs gardés : rendu des couleurs et transparence. Tout le reste est retiré. */
const PNG_KEPT_ANCILLARY = new Set([
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "sBIT",
  "bKGD",
  "pHYs",
]);
const PNG_CRITICAL = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);

function sanitizePng(data: Buffer, limits: ImageLimits): Rewritten {
  const parts: Buffer[] = [PNG_SIGNATURE];
  let offset = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  let sawIdat = false;
  let first = true;
  for (;;) {
    if (offset + 12 > data.length) throw malformed("PNG sans bloc de fin");
    const length = data.readUInt32BE(offset);
    const type = data.toString("latin1", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (length > 0x7fffffff || end > data.length) throw malformed("bloc PNG tronqué");
    if (!/^[A-Za-z]{4}$/.test(type)) throw malformed("bloc PNG invalide");
    const crc = data.readUInt32BE(end - 4);
    if (crc32(data.subarray(offset + 4, end - 4)) !== crc) throw malformed("somme de contrôle PNG");
    if (first) {
      if (type !== "IHDR" || length !== 13) throw malformed("en-tête PNG");
      width = data.readUInt32BE(offset + 8);
      height = data.readUInt32BE(offset + 12);
      checkDimensions(width, height, limits);
      first = false;
    }
    const critical = type.charCodeAt(0) < 0x61; // majuscule : bloc indispensable
    if (critical && !PNG_CRITICAL.has(type)) throw malformed(`bloc PNG inconnu ${type}`);
    if (PNG_CRITICAL.has(type) || PNG_KEPT_ANCILLARY.has(type)) {
      parts.push(data.subarray(offset, end));
    }
    if (type === "IDAT") sawIdat = true;
    offset = end;
    if (type === "IEND") break; // tout ce qui suit la fin de l'image est ignoré
  }
  if (!sawIdat) throw malformed("PNG sans données d'image");
  return { data: Buffer.concat(parts), width, height };
}

// ---------------------------------------------------------------------------------------------
// JPEG : segments (marqueur, longueur, données), puis données compressées entre SOS et EOI
// ---------------------------------------------------------------------------------------------

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const COM = 0xfe;
const APP0 = 0xe0;
const APP2 = 0xe2;
const APP14 = 0xee;

/** Marqueurs de début d'image (SOF), qui portent les dimensions. */
const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
const isRst = (m: number) => m >= 0xd0 && m <= 0xd7;

/**
 * Segment d'application gardé : JFIF (APP0), profil de couleur (APP2 « ICC_PROFILE ») et Adobe
 * (APP14, nécessaire aux couleurs CMJN). APP1 (EXIF, XMP) et les autres sont retirés.
 */
function keepAppSegment(marker: number, body: Buffer): boolean {
  if (marker === APP0) return body.toString("latin1", 0, 5) === "JFIF\0";
  if (marker === APP2) return body.toString("latin1", 0, 12) === "ICC_PROFILE\0";
  return marker === APP14;
}

function sanitizeJpeg(data: Buffer, limits: ImageLimits): Rewritten {
  const parts: Buffer[] = [Buffer.from([0xff, SOI])];
  let offset = 2;
  let width = 0;
  let height = 0;
  let sawSos = false;
  for (;;) {
    if (offset + 2 > data.length) throw malformed("JPEG sans marqueur de fin");
    if (data[offset] !== 0xff) throw malformed("segment JPEG invalide");
    // Octets de remplissage 0xFF autorisés avant un marqueur
    while (offset + 1 < data.length && data[offset + 1] === 0xff) offset += 1;
    const marker = data[offset + 1]!;
    if (marker === EOI) {
      if (!sawSos || width === 0) throw malformed("JPEG incomplet");
      parts.push(Buffer.from([0xff, EOI])); // tout ce qui suit est ignoré
      break;
    }
    if (marker === SOI || marker === 0x00 || isRst(marker) || marker === 0x01) {
      throw malformed("marqueur JPEG inattendu");
    }
    if (offset + 4 > data.length) throw malformed("segment JPEG tronqué");
    const length = data.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > data.length) throw malformed("segment JPEG tronqué");
    const body = data.subarray(offset + 4, end);

    if (isSof(marker)) {
      if (body.length < 6) throw malformed("en-tête JPEG");
      height = body.readUInt16BE(1);
      width = body.readUInt16BE(3);
      checkDimensions(width, height, limits);
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (!(marker === COM || (isApp && !keepAppSegment(marker, body)))) {
      parts.push(data.subarray(offset, end));
    }
    offset = end;

    if (marker === SOS) {
      if (width === 0) throw malformed("JPEG sans en-tête d'image");
      sawSos = true;
      // Données compressées : jusqu'au prochain marqueur (hors 0xFF00 et redémarrages RSTn)
      const start = offset;
      while (offset + 1 < data.length) {
        if (data[offset] === 0xff) {
          const next = data[offset + 1]!;
          if (next !== 0x00 && next !== 0xff && !isRst(next)) break;
        }
        offset += 1;
      }
      if (offset + 1 >= data.length) throw malformed("JPEG sans marqueur de fin");
      parts.push(data.subarray(start, offset));
    }
  }
  return { data: Buffer.concat(parts), width, height };
}

// ---------------------------------------------------------------------------------------------
// WebP : conteneur RIFF (FourCC, taille, données, octet de bourrage)
// ---------------------------------------------------------------------------------------------

/** Blocs gardés : image, transparence, animation et profil de couleur. EXIF et XMP sont retirés. */
const WEBP_KEPT = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function sanitizeWebp(data: Buffer, limits: ImageLimits): Rewritten {
  const riffSize = data.readUInt32LE(4);
  const total = riffSize + 8;
  if (riffSize < 4 || riffSize % 2 !== 0 || total > data.length) throw malformed("RIFF tronqué");
  const chunks: Buffer[] = [];
  let offset = 12;
  let width = 0;
  let height = 0;
  let sawImage = false;
  let first = true;
  while (offset < total) {
    if (offset + 8 > total) throw malformed("bloc WebP tronqué");
    const fourcc = data.toString("latin1", offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (end > total) throw malformed("bloc WebP tronqué");
    const body = data.subarray(offset + 8, offset + 8 + size);

    if (first) {
      if (fourcc === "VP8X") {
        if (size < 10) throw malformed("en-tête WebP");
        width = 1 + body.readUIntLE(4, 3);
        height = 1 + body.readUIntLE(7, 3);
      } else if (fourcc === "VP8 ") {
        if (size < 10 || body[3] !== 0x9d || body[4] !== 0x01 || body[5] !== 0x2a) {
          throw malformed("en-tête WebP");
        }
        width = body.readUInt16LE(6) & 0x3fff;
        height = body.readUInt16LE(8) & 0x3fff;
      } else if (fourcc === "VP8L") {
        if (size < 5 || body[0] !== 0x2f) throw malformed("en-tête WebP");
        const bits = body.readUInt32LE(1);
        width = 1 + (bits & 0x3fff);
        height = 1 + ((bits >>> 14) & 0x3fff);
      } else {
        throw malformed("WebP sans en-tête d'image");
      }
      checkDimensions(width, height, limits);
      first = false;
    }
    if (fourcc === "VP8 " || fourcc === "VP8L" || fourcc === "ANMF") sawImage = true;
    if (WEBP_KEPT.has(fourcc)) {
      const chunk = Buffer.from(data.subarray(offset, end));
      if (fourcc === "VP8X") chunk[8] = chunk[8]! & ~(VP8X_EXIF | VP8X_XMP);
      chunks.push(chunk);
    }
    offset = end;
  }
  if (!sawImage) throw malformed("WebP sans données d'image");
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(body.length + 4, 4);
  header.write("WEBP", 8, "latin1");
  return { data: Buffer.concat([header, body]), width, height };
}
