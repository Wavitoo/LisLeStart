import { describe, expect, it } from "vitest";
import { makeJpeg, makePng } from "../../../test/evidence-images";
import { ImageRejectedError, sanitizeImage } from "./image-format";

const limits = { maxDimension: 4096, maxPixels: 4096 * 4096 };

function refused(data: Buffer): string {
  try {
    sanitizeImage(data, limits);
  } catch (error) {
    if (error instanceof ImageRejectedError) return error.code;
    throw error;
  }
  return "accepté";
}

/** RIFF/WebP construit à la main : une suite de blocs [fourcc, corps]. */
function riff(chunks: [string, Buffer][]): Buffer {
  const parts = chunks.map(([fourcc, body]) => {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, "latin1");
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  });
  const payload = Buffer.concat([Buffer.from("WEBP", "latin1"), ...parts]);
  const header = Buffer.alloc(8);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

const vp8 = (size = 10, magic = [0x9d, 0x01, 0x2a]) => {
  const body = Buffer.alloc(size);
  magic.forEach((b, i) => (body[3 + i] = b));
  if (size >= 10) {
    body.writeUInt16LE(4, 6);
    body.writeUInt16LE(4, 8);
  }
  return body;
};
const vp8l = (size = 5, signature = 0x2f) => {
  const body = Buffer.alloc(size);
  body[0] = signature;
  return body;
};
const vp8x = (size = 10) => Buffer.alloc(size);

describe("WebP forgé", () => {
  it("accepte les trois en-têtes valides", () => {
    expect(refused(riff([["VP8 ", vp8()]]))).toBe("accepté");
    expect(refused(riff([["VP8L", vp8l()]]))).toBe("accepté");
    expect(
      refused(
        riff([
          ["VP8X", vp8x()],
          ["VP8 ", vp8()],
        ]),
      ),
    ).toBe("accepté");
  });

  it.each([
    ["VP8X trop court", riff([["VP8X", vp8x(4)]])],
    ["VP8 trop court", riff([["VP8 ", vp8(6)]])],
    ["VP8 sans signature", riff([["VP8 ", vp8(10, [0, 0, 0])]])],
    ["VP8L trop court", riff([["VP8L", vp8l(3)]])],
    ["VP8L sans signature", riff([["VP8L", vp8l(5, 0x00)]])],
    ["premier bloc inconnu", riff([["JUNK", Buffer.alloc(4)]])],
    ["aucune donnée d'image", riff([["VP8X", vp8x()]])],
  ])("%s : refusé comme corrompu", (_name, data) => {
    expect(refused(data)).toBe("malformed");
  });

  it("bloc tronqué, RIFF impair ou trop court", () => {
    const ok = riff([["VP8 ", vp8()]]);
    const truncated = Buffer.from(ok);
    truncated.writeUInt32LE(0xfffffff0, 16);
    expect(refused(truncated)).toBe("malformed");
    const odd = Buffer.from(ok);
    odd.writeUInt32LE(odd.readUInt32LE(4) + 1, 4);
    expect(refused(odd)).toBe("malformed");
    const short = Buffer.from(ok);
    short.writeUInt32LE(2, 4);
    expect(refused(short)).toBe("malformed");
    const dangling = riff([["VP8 ", vp8()]]);
    const tail = Buffer.concat([dangling, Buffer.alloc(4)]);
    tail.writeUInt32LE(tail.length - 8, 4);
    expect(refused(tail)).toBe("malformed");
  });
});

describe("PNG et JPEG forgés", () => {
  it("PNG : en-tête, bloc critique inconnu, somme de contrôle, sans données", () => {
    const png = makePng();
    const sig = png.subarray(0, 8);
    const chunks: Buffer[] = [];
    for (let o = 8; o < png.length;) {
      const len = png.readUInt32BE(o);
      chunks.push(png.subarray(o, o + 12 + len));
      o += 12 + len;
    }
    const type = (c: Buffer) => c.toString("latin1", 4, 8);
    const ihdr = chunks.find((c) => type(c) === "IHDR")!;
    const iend = chunks.find((c) => type(c) === "IEND")!;

    // sans IDAT
    expect(refused(Buffer.concat([sig, ihdr, iend]))).toBe("malformed");
    // premier bloc qui n'est pas IHDR
    expect(refused(Buffer.concat([sig, iend, ihdr]))).toBe("malformed");
    // somme de contrôle fausse
    const badCrc = Buffer.from(png);
    badCrc[8 + 8 + 13] = badCrc[8 + 8 + 13]! ^ 0xff;
    expect(refused(badCrc)).toBe("malformed");
    // bloc critique inconnu (majuscule) avec une somme de contrôle valide
    const unknown = Buffer.from(ihdr);
    unknown.write("ZZZZ", 4, "latin1");
    expect(refused(Buffer.concat([sig, ihdr, unknown, iend]))).toBe("malformed");
  });

  it("JPEG : fin sans image, segments invalides, en-tête de taille trop court", () => {
    expect(refused(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBe("malformed");
    expect(refused(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0x41, 0x42]))).toBe(
      "malformed",
    );
    expect(refused(Buffer.from([0xff, 0xd8, 0xff]))).toBe("malformed");
    const shortSof = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x04, 0x08, 0x00, 0xff, 0xd9]);
    expect(refused(shortSof)).toBe("malformed");
    // APP0 non JFIF, APP2 non ICC, APP14 : décision de conservation
    const jpeg = makeJpeg();
    expect(refused(jpeg)).toBe("accepté");
    const app = (marker: number, text: string) => {
      const body = Buffer.from(text.padEnd(14, "\0"), "latin1");
      const head = Buffer.from([0xff, marker, 0, body.length + 2]);
      return Buffer.concat([head, body]);
    };
    for (const [marker, text] of [
      [0xe0, "JFIF"],
      [0xe0, "JFXX"],
      [0xe2, "ICC_PROFILE"],
      [0xe2, "AUTRE"],
      [0xee, "Adobe"],
      [0xe5, "x"],
    ] as const) {
      const forged = Buffer.concat([jpeg.subarray(0, 2), app(marker, text), jpeg.subarray(2)]);
      expect(refused(forged)).toBe("accepté");
    }
  });
});
