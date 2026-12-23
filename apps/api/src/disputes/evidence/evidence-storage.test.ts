import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalDiskEvidenceStorage, MemoryEvidenceStorage, newStorageKey } from "./evidence-storage";

const read = async (stream: NodeJS.ReadableStream | null) => {
  if (!stream) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
};

describe("stockage mémoire", () => {
  it("écrit, relit, refuse l'écrasement et les clés invalides, panne simulée", async () => {
    const storage = new MemoryEvidenceStorage(() => new Date("2027-01-01T00:00:00Z"));
    const key = newStorageKey();
    await storage.put(key, Buffer.from("a"));
    expect((await read(await storage.get(key)))?.toString()).toBe("a");
    await expect(storage.put(key, Buffer.from("b"))).rejects.toThrow("Clé déjà utilisée");
    await expect(storage.put("pas-une-cle", Buffer.from("b"))).rejects.toThrow();
    storage.failOnPut = true;
    await expect(storage.put(newStorageKey(), Buffer.from("c"))).rejects.toThrow("Panne");
    expect(await storage.list()).toEqual([{ key, createdAt: new Date("2027-01-01T00:00:00Z") }]);
    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });
});

describe("stockage sur disque", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "preuves-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("écrit sans écraser, supprime sans erreur, ignore les fichiers étrangers", async () => {
    const storage = new LocalDiskEvidenceStorage(join(dir, "sous-dossier"));
    expect(await storage.list()).toEqual([]);
    const key = newStorageKey();
    await storage.put(key, Buffer.from("preuve"));
    await expect(storage.put(key, Buffer.from("autre"))).rejects.toThrow();
    expect((await read(await storage.get(key)))?.toString()).toBe("preuve");
    await writeFile(join(dir, "sous-dossier", "etranger.txt"), "x");
    const listed = await storage.list();
    expect(listed.map((o) => o.key)).toEqual([key]);
    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });

  it("une erreur autre que « absent » est remontée", async () => {
    // Le « dossier » est en réalité un fichier : readdir et unlink échouent avec ENOTDIR
    const file = join(dir, "fichier");
    await writeFile(file, "x");
    const storage = new LocalDiskEvidenceStorage(file);
    await expect(storage.list()).rejects.toThrow();
    await expect(storage.delete(newStorageKey())).rejects.toThrow();
  });
});
