/**
 * Stockage des fichiers de preuve (#44), derrière un port : disque local (développement, serveur
 * avec disque persistant) ou mémoire (tests). Un stockage compatible S3 pourra s'ajouter sans
 * toucher au reste (voir docs/results-disputes.md, « Choix à faire avec l'hébergeur »).
 *
 * Règles communes : la clé est TOUJOURS un UUID aléatoire produit par le serveur (jamais un nom
 * ou un chemin venu du client) ; aucune URL directe n'est exposée, la lecture passe par l'API.
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Nouvelle clé de stockage : UUID v4 aléatoire. */
export const newStorageKey = (): string => randomUUID();

/** Refuse toute clé qui n'est pas un UUID v4 (aucun « ../ », séparateur ni octet nul possible). */
export function assertStorageKey(key: string): void {
  if (!KEY.test(key)) throw new Error("Clé de stockage invalide.");
}

export interface StoredObject {
  key: string;
  /** Date d'écriture (délai de grâce avant de supprimer un fichier orphelin). */
  createdAt: Date;
}

export abstract class EvidenceStorage {
  /** Écrit le fichier sous cette clé (nouvelle : jamais d'écrasement). */
  abstract put(key: string, data: Buffer): Promise<void>;
  /** Flux du fichier ; null s'il n'existe pas (ou plus). */
  abstract get(key: string): Promise<Readable | null>;
  /** Supprime le fichier ; sans erreur s'il n'existe plus (idempotent). */
  abstract delete(key: string): Promise<void>;
  /** Tous les fichiers (nettoyage des orphelins). */
  abstract list(): Promise<StoredObject[]>;
}

/**
 * Dossier local (`EVIDENCE_STORAGE_DIR`, `.storage/evidence` par défaut, ignoré par git).
 * Fichiers en lecture et écriture pour le seul compte du serveur (0600), écrits sous un nom
 * temporaire puis liés sous leur clé (jamais de fichier à moitié écrit, jamais d'écrasement).
 */
export class LocalDiskEvidenceStorage extends EvidenceStorage {
  constructor(private readonly dir: string) {
    super();
  }

  private path(key: string): string {
    assertStorageKey(key);
    return join(this.dir, key);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const target = this.path(key);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temp = join(this.dir, `.${key}.tmp`);
    await writeFile(temp, data, { mode: 0o600, flag: "wx" });
    try {
      // Lien puis suppression du temporaire : échoue si la clé existe (jamais d'écrasement)
      await link(temp, target);
    } finally {
      await unlink(temp);
    }
  }

  async get(key: string): Promise<Readable | null> {
    const path = this.path(key);
    try {
      await stat(path);
    } catch {
      return null;
    }
    return createReadStream(path);
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async list(): Promise<StoredObject[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const out: StoredObject[] = [];
    for (const name of names) {
      if (!KEY.test(name)) continue; // fichiers temporaires ou étrangers : jamais touchés
      const info = await stat(join(this.dir, name)).catch(() => null);
      if (info?.isFile()) out.push({ key: name, createdAt: info.mtime });
    }
    return out;
  }
}

/** Stockage en mémoire (tests) : `now` fixe la date d'écriture. */
export class MemoryEvidenceStorage extends EvidenceStorage {
  readonly objects = new Map<string, { data: Buffer; createdAt: Date }>();
  /** Panne simulée à l'écriture. */
  failOnPut = false;

  constructor(private readonly now: () => Date = () => new Date()) {
    super();
  }

  async put(key: string, data: Buffer): Promise<void> {
    assertStorageKey(key);
    if (this.failOnPut) throw new Error("Panne simulée du stockage.");
    if (this.objects.has(key)) throw new Error("Clé déjà utilisée.");
    this.objects.set(key, { data: Buffer.from(data), createdAt: this.now() });
  }

  async get(key: string): Promise<Readable | null> {
    assertStorageKey(key);
    const object = this.objects.get(key);
    return object ? Readable.from([object.data]) : null;
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    this.objects.delete(key);
  }

  async list(): Promise<StoredObject[]> {
    return [...this.objects.entries()].map(([key, o]) => ({ key, createdAt: o.createdAt }));
  }
}
