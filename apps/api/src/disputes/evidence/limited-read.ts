/**
 * Lecture d'un flux envoyé avec une taille maximale imposée PENDANT la lecture (#44) : dès que
 * la limite est dépassée, la lecture s'arrête et le flux est détruit ; le fichier n'est jamais
 * chargé en entier en mémoire. L'empreinte SHA-256 se calcule à part, sur le fichier stocké.
 */
import type { Readable } from "node:stream";

export class TooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Fichier trop volumineux (maximum ${Math.floor(maxBytes / 1024 / 1024)} Mo).`);
    this.name = "TooLargeError";
  }
}

/**
 * Lit au plus `maxBytes` octets. Au-delà : `TooLargeError`, sans lire la suite.
 * `truncated()` : signal du lecteur multipart (limite atteinte de son côté).
 */
export async function readLimited(
  stream: Readable | AsyncIterable<Uint8Array>,
  maxBytes: number,
  truncated: () => boolean = () => false,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new TooLargeError(maxBytes);
      chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    }
  } catch (error) {
    if ("destroy" in stream && typeof stream.destroy === "function") stream.destroy();
    throw error;
  }
  if (truncated()) throw new TooLargeError(maxBytes);
  return Buffer.concat(chunks, total);
}
