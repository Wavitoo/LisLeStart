import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { makePng } from "../../test/evidence-images";
import { loadDisputesConfig } from "./disputes.config";
import { httpsUrl, resolveSchema } from "./disputes.schemas";
import {
  assertStorageKey,
  LocalDiskEvidenceStorage,
  newStorageKey,
} from "./evidence/evidence-storage";
import { readLimited, TooLargeError } from "./evidence/limited-read";
import { cleanText } from "./text";

describe("readLimited : taille imposée pendant la lecture", () => {
  it("s'arrête dès la limite dépassée, sans lire la suite du flux", async () => {
    let pulled = 0;
    async function* endless() {
      for (;;) {
        pulled += 1;
        yield new Uint8Array(1024);
      }
    }
    const stream = Readable.from(endless(), { objectMode: false, highWaterMark: 1 });
    await expect(readLimited(stream, 10 * 1024)).rejects.toBeInstanceOf(TooLargeError);
    // 11 morceaux lus (le 11e dépasse), plus au plus quelques-uns en tampon : jamais tout le flux
    expect(pulled).toBeLessThan(20);
    expect(stream.destroyed).toBe(true);
  });

  it("refuse un flux tronqué par le lecteur multipart, accepte un flux à la limite", async () => {
    await expect(
      readLimited(Readable.from([Buffer.alloc(10)]), 10, () => true),
    ).rejects.toBeInstanceOf(TooLargeError);
    const ok = await readLimited(Readable.from([Buffer.alloc(4), Buffer.alloc(6)]), 10);
    expect(ok.length).toBe(10);
  });
});

describe("stockage local", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it("écrit sous une clé UUID, relit, liste, supprime (idempotent)", async () => {
    dir = await mkdtemp(join(tmpdir(), "seedline-preuves-"));
    const storage = new LocalDiskEvidenceStorage(join(dir, "evidence"));
    const key = newStorageKey();
    const data = makePng();
    await storage.put(key, data);
    const chunks: Buffer[] = [];
    for await (const chunk of (await storage.get(key))!) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
    expect((await storage.list()).map((o) => o.key)).toEqual([key]);
    const mode = (await stat(join(dir, "evidence", key))).mode & 0o777;
    expect(mode).toBe(0o600);
    await expect(storage.put(key, data)).rejects.toThrow(); // jamais d'écrasement
    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
    expect(await readdir(join(dir, "evidence"))).toEqual([]);
  });

  it("refuse toute clé qui n'est pas un UUID : aucun chemin venu de l'extérieur", async () => {
    const storage = new LocalDiskEvidenceStorage("/inexistant");
    for (const key of ["../etc/passwd", "a/b", "x\u0000y", "", "capture.png"]) {
      expect(() => assertStorageKey(key)).toThrow();
      await expect(storage.get(key)).rejects.toThrow();
    }
    expect(await storage.list()).toEqual([]);
  });
});

describe("textes et liens", () => {
  it("nettoie les caractères de contrôle et invisibles, garde les sauts de ligne", () => {
    expect(cleanText(" a\u0000b\u202Ec\r\n\r\n\r\nd\u200B ")).toBe("abc\n\nd");
    expect(cleanText("e\u0301")).toBe("é");
  });

  it("liens : https seulement, sans identifiants ni caractères de contrôle", () => {
    expect(httpsUrl.parse("https://video.exemple.test/clip?t=10")).toBe(
      "https://video.exemple.test/clip?t=10",
    );
    for (const bad of [
      "http://video.exemple.test/",
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "https://a:b@exemple.test/",
      "https://exemple.test/\u0000",
      "https://exemple.test/a b",
      `https://exemple.test/${"x".repeat(2100)}`,
      "ftp://exemple.test/",
    ]) {
      expect(httpsUrl.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("décision : note obligatoire, forfait simple ou double", () => {
    expect(resolveSchema.safeParse({ decision: "REPLAY", note: "x" }).success).toBe(true);
    expect(resolveSchema.safeParse({ decision: "REPLAY" }).success).toBe(false);
    expect(
      resolveSchema.safeParse({ decision: "FORFEIT", note: "x", forfeitingTeamId: "t", both: true })
        .success,
    ).toBe(false);
    expect(resolveSchema.safeParse({ decision: "FORFEIT", note: "x", both: true }).success).toBe(
      true,
    );
  });
});

describe("configuration des preuves", () => {
  it("valeurs par défaut documentées", () => {
    const c = loadDisputesConfig({});
    expect(c).toMatchObject({
      storage: { kind: "local" },
      maxBytes: 5 * 1024 * 1024,
      maxFilesPerTeam: 5,
      maxLinksPerTeam: 3,
      retentionMs: 90 * 24 * 3600 * 1000,
    });
    expect(c.storage.dir.endsWith(join(".storage", "evidence"))).toBe(true);
  });

  it("refuse une valeur hors bornes et le stockage S3 pas encore livré", () => {
    expect(() => loadDisputesConfig({ EVIDENCE_MAX_BYTES: "999999999" })).toThrow(
      /EVIDENCE_MAX_BYTES/,
    );
    expect(() => loadDisputesConfig({ EVIDENCE_RETENTION_DAYS: "0" })).toThrow();
    expect(() => loadDisputesConfig({ EVIDENCE_STORAGE: "s3" })).toThrow(/pas encore livré/);
  });
});
