import { describe, expect, it } from "vitest";
import {
  FAKE_METADATA,
  fakeExe,
  html,
  makeJpeg,
  makePng,
  makeWebp,
  svg,
} from "../../../test/evidence-images";
import { ImageRejectedError, sanitizeImage, sniffImage } from "./image-format";

const limits = { maxDimension: 4096, maxPixels: 4096 * 4096 };
const hasMetadata = (b: Buffer) => b.toString("latin1").includes(FAKE_METADATA);

function rejection(data: Buffer, l = limits): ImageRejectedError {
  try {
    sanitizeImage(data, l);
  } catch (error) {
    if (error instanceof ImageRejectedError) return error;
    throw error;
  }
  throw new Error("refus attendu");
}

describe("sniffImage : le type vient des octets", () => {
  it("reconnaît PNG, JPEG et WebP", () => {
    expect(sniffImage(makePng())).toBe("image/png");
    expect(sniffImage(makeJpeg())).toBe("image/jpeg");
    expect(sniffImage(makeWebp())).toBe("image/webp");
  });

  it("refuse exécutable, SVG, HTML, PDF, archive ZIP et fichier vide", () => {
    for (const data of [
      fakeExe(),
      svg(),
      html(),
      Buffer.from("%PDF-1.7\n"),
      Buffer.from("PK\x03\x04", "latin1"),
      Buffer.alloc(0),
    ]) {
      expect(sniffImage(data)).toBeNull();
      expect(rejection(data).code).toBe("unsupported_type");
    }
  });
});

describe("sanitizeImage : métadonnées retirées, structure vérifiée", () => {
  it.each([
    ["PNG", makePng, "image/png"],
    ["JPEG", makeJpeg, "image/jpeg"],
    ["WebP", makeWebp, "image/webp"],
  ] as const)("%s : EXIF, XMP, commentaires retirés, dimensions lues", (_, make, mime) => {
    const input = make({ width: 3, height: 2, metadata: true });
    expect(hasMetadata(input)).toBe(true);
    const out = sanitizeImage(input, limits);
    expect(out).toMatchObject({ mime, width: 3, height: 2 });
    expect(hasMetadata(out.data)).toBe(false);
    expect(out.data.length).toBeLessThan(input.length);
    // Idempotent : une image déjà nettoyée ressort identique
    expect(sanitizeImage(out.data, limits).data.equals(out.data)).toBe(true);
  });

  it("image sans métadonnées : identique octet pour octet", () => {
    for (const data of [makePng(), makeJpeg(), makeWebp()]) {
      expect(sanitizeImage(data, limits).data.equals(data)).toBe(true);
    }
  });

  it("WebP : les drapeaux EXIF et XMP de l'en-tête VP8X sont effacés", () => {
    const out = sanitizeImage(makeWebp({ metadata: true }), limits).data;
    expect(out.toString("latin1", 12, 16)).toBe("VP8X");
    expect(out[20]! & 0x0c).toBe(0);
    expect(out.readUInt32LE(4)).toBe(out.length - 8);
  });

  it("retire les données ajoutées après la fin de l'image (polyglotte)", () => {
    const out = sanitizeImage(makePng({ trailing: "<script>alert(1)</script>" }), limits);
    expect(out.data.toString("latin1")).not.toContain("<script>");
  });

  it("refuse une image tronquée ou corrompue", () => {
    const png = makePng();
    expect(rejection(png.subarray(0, png.length - 10)).code).toBe("malformed");
    const corrupt = Buffer.from(png);
    corrupt[20] = corrupt[20]! ^ 0xff; // somme de contrôle fausse
    expect(rejection(corrupt).code).toBe("malformed");
    const jpeg = makeJpeg();
    expect(rejection(jpeg.subarray(0, jpeg.length - 2)).code).toBe("malformed");
    const webp = makeWebp();
    expect(rejection(webp.subarray(0, webp.length - 2)).code).toBe("malformed");
  });

  it("refuse une image trop grande en dimensions ou en pixels", () => {
    expect(rejection(makePng({ width: 5000, height: 1 })).code).toBe("dimensions");
    expect(
      rejection(makeJpeg({ width: 300, height: 300 }), { ...limits, maxPixels: 1000 }).code,
    ).toBe("dimensions");
  });
});

describe("sanitizeImage : images corrompues", () => {
  const samples = { png: makePng(), jpeg: makeJpeg(), webp: makeWebp() };

  it.each(Object.entries(samples))(
    "%s tronqué à chaque longueur : accepté ou refusé proprement",
    (_name, image) => {
      for (let length = 0; length < image.length; length++) {
        try {
          sanitizeImage(image.subarray(0, length), limits);
        } catch (error) {
          expect(error).toBeInstanceOf(ImageRejectedError);
        }
      }
    },
  );

  it.each(Object.entries(samples))(
    "%s avec un octet altéré à chaque position : jamais de plantage",
    (_name, image) => {
      for (let i = 0; i < image.length; i++) {
        for (const value of [0x00, 0xff, 0x41]) {
          const copy = Buffer.from(image);
          copy[i] = value;
          try {
            sanitizeImage(copy, limits);
          } catch (error) {
            expect(error).toBeInstanceOf(ImageRejectedError);
          }
        }
      }
    },
  );
});
