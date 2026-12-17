/**
 * Configuration des litiges et des preuves (#44), lue une fois au démarrage et validée par zod.
 * Aucune valeur secrète : le stockage livré est un dossier local. Les identifiants d'un futur
 * stockage compatible S3 viendront de variables d'environnement (noms dans
 * docs/results-disputes.md), jamais du dépôt ni des journaux.
 */
import { resolve } from "node:path";
import { z } from "zod";

const int = (def: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(def);

/** Plafond absolu d'un fichier, quel que soit le réglage (aussi la limite de @fastify/multipart). */
export const EVIDENCE_HARD_MAX_BYTES = 20 * 1024 * 1024;

const schema = z.object({
  /** local : dossier sur disque (développement, serveur avec disque persistant) ; memory : tests. */
  EVIDENCE_STORAGE: z.enum(["local", "memory", "s3"]).default("local"),
  /** Dossier du stockage local ; ignoré par git (`.storage/`). */
  EVIDENCE_STORAGE_DIR: z.string().trim().min(1).default(".storage/evidence"),
  EVIDENCE_MAX_BYTES: int(5 * 1024 * 1024, 1024, EVIDENCE_HARD_MAX_BYTES),
  EVIDENCE_MAX_FILES_PER_TEAM: int(5, 1, 20),
  EVIDENCE_MAX_LINKS_PER_TEAM: int(3, 0, 10),
  /** Largeur et hauteur maximales d'une image, en pixels. */
  EVIDENCE_MAX_DIMENSION: int(8_192, 64, 16_384),
  /** Nombre maximal de pixels (largeur × hauteur), contre les images « bombes ». */
  EVIDENCE_MAX_PIXELS: int(40_000_000, 4_096, 268_435_456),
  /** Conservation après la clôture du litige, en jours. */
  EVIDENCE_RETENTION_DAYS: int(90, 1, 3_650),
  /** Intervalle de la tâche de suppression des preuves expirées, en minutes. */
  EVIDENCE_SWEEP_INTERVAL_MINUTES: int(60, 1, 24 * 60),
  /** Âge minimal d'un fichier sans ligne en base avant suppression (envoi en cours), en minutes. */
  EVIDENCE_ORPHAN_GRACE_MINUTES: int(60, 1, 24 * 60),
});

export interface DisputesConfig {
  storage: { kind: "local" | "memory"; dir: string };
  maxBytes: number;
  maxFilesPerTeam: number;
  maxLinksPerTeam: number;
  maxDimension: number;
  maxPixels: number;
  retentionMs: number;
  sweepIntervalMs: number;
  orphanGraceMs: number;
}

export const DEFAULT_DISPUTES_CONFIG: DisputesConfig = loadDisputesConfig({});

export function loadDisputesConfig(env: NodeJS.ProcessEnv = process.env): DisputesConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(
      `Configuration des preuves invalide (${issue.path.join(".")}) : ${issue.message}`,
    );
  }
  const c = parsed.data;
  if (c.EVIDENCE_STORAGE === "s3") {
    throw new Error(
      "EVIDENCE_STORAGE=s3 n'est pas encore livré : le choix du fournisseur se fait avec " +
        "l'hébergement (voir docs/results-disputes.md). Utilise « local » en attendant.",
    );
  }
  return {
    storage: { kind: c.EVIDENCE_STORAGE, dir: resolve(c.EVIDENCE_STORAGE_DIR) },
    maxBytes: c.EVIDENCE_MAX_BYTES,
    maxFilesPerTeam: c.EVIDENCE_MAX_FILES_PER_TEAM,
    maxLinksPerTeam: c.EVIDENCE_MAX_LINKS_PER_TEAM,
    maxDimension: c.EVIDENCE_MAX_DIMENSION,
    maxPixels: c.EVIDENCE_MAX_PIXELS,
    retentionMs: c.EVIDENCE_RETENTION_DAYS * 24 * 3600 * 1000,
    sweepIntervalMs: c.EVIDENCE_SWEEP_INTERVAL_MINUTES * 60 * 1000,
    orphanGraceMs: c.EVIDENCE_ORPHAN_GRACE_MINUTES * 60 * 1000,
  };
}

export const DISPUTES_CONFIG = Symbol("DISPUTES_CONFIG");
