/**
 * Images de test générées à l'exécution (#44) : aucun fichier binaire dans le dépôt. Les
 * métadonnées ajoutées sont fictives (« APPAREIL-FICTIF », coordonnées 0,0) et servent à vérifier
 * qu'elles disparaissent du fichier stocké.
 */
import { crc32, deflateSync } from "node:zlib";

/** Marqueur reconnaissable placé dans les métadonnées des images de test. */
export const FAKE_METADATA = "APPAREIL-FICTIF GPS 0.000000,0.000000";

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** PNG RVB valide (pixels gris), avec un bloc EXIF et un texte si `metadata`. */
export function makePng(
  options: { width?: number; height?: number; metadata?: boolean; trailing?: string } = {},
): Buffer {
  const width = options.width ?? 2;
  const height = options.height ?? 2;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // profondeur
  ihdr[9] = 2; // RVB
  const raw = Buffer.alloc(height * (1 + width * 3), 0x80);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0; // filtre « aucun »
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    ...(options.metadata
      ? [
          pngChunk("eXIf", Buffer.from(`MM\0*${FAKE_METADATA}`, "latin1")),
          pngChunk("tEXt", Buffer.from(`Comment\0${FAKE_METADATA}`, "latin1")),
        ]
      : []),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
    Buffer.from(options.trailing ?? "", "latin1"),
  ]);
}

function jpegSegment(marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/**
 * JPEG à la structure valide (SOI, JFIF, SOF0, SOS, données, EOI), avec un segment EXIF (APP1)
 * et un commentaire si `metadata`. Les données compressées sont factices : seule la structure
 * est vérifiée par le serveur, qui ne décode pas les pixels.
 */
export function makeJpeg(options: { width?: number; height?: number; metadata?: boolean } = {}) {
  const sof = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  sof.writeUInt16BE(options.height ?? 2, 1);
  sof.writeUInt16BE(options.width ?? 2, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    ...(options.metadata
      ? [
          jpegSegment(0xe1, Buffer.from(`Exif\0\0${FAKE_METADATA}`, "latin1")),
          jpegSegment(0xfe, Buffer.from(FAKE_METADATA, "latin1")),
        ]
      : []),
    jpegSegment(0xc0, sof),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), // données, octet échappé, RST0
    Buffer.from([0xff, 0xd9]),
  ]);
}

function riffChunk(fourcc: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** WebP sans perte (VP8L) à la structure valide, avec EXIF et XMP (VP8X) si `metadata`. */
export function makeWebp(options: { width?: number; height?: number; metadata?: boolean } = {}) {
  const width = options.width ?? 2;
  const height = options.height ?? 2;
  const vp8l = Buffer.alloc(6);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  const chunks: Buffer[] = [];
  if (options.metadata) {
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x08 | 0x04; // EXIF et XMP annoncés
    vp8x.writeUIntLE(width - 1, 4, 3);
    vp8x.writeUIntLE(height - 1, 7, 3);
    chunks.push(riffChunk("VP8X", vp8x));
  }
  chunks.push(riffChunk("VP8L", vp8l));
  if (options.metadata) {
    chunks.push(riffChunk("EXIF", Buffer.from(`MM\0*${FAKE_METADATA}`, "latin1")));
    chunks.push(riffChunk("XMP ", Buffer.from(`<x:xmpmeta>${FAKE_METADATA}</x:xmpmeta>`)));
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(body.length + 4, 4);
  header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, body]);
}

/** Exécutable Windows factice (en-tête « MZ ») : jamais exécuté, seulement envoyé. */
export const fakeExe = () => Buffer.concat([Buffer.from("MZ\x90\0", "latin1"), Buffer.alloc(60)]);

export const svg = () =>
  Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

export const html = () => Buffer.from("<!doctype html><html><script>alert(1)</script></html>");
