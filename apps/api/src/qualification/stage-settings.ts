/**
 * Lecture des réglages de qualification et de seeding d'une phase (#43) dans `Stage.settings`.
 * Pur, sans dépendance aux autres modules de l'API : utilisable par la lecture des matchs.
 */
import type { StageQualificationSettings, StageSeedingMode } from "@lislestart/shared";
import { qualificationInputSchema } from "./qualification.schemas";

/** Trace de la dernière génération, dans `Stage.settings.generation`. */
export interface GenerationRecord {
  generatedAt: string;
  sourceStageId: string | null;
  sourceFingerprint: string | null;
  qualificationKey: string | null;
  seeds: { teamId: string; seed: number }[];
}

/** Clés ajoutées par #43 dans `Stage.settings` (retirées à la duplication d'un tournoi). */
export const QUALIFICATION_SETTING_KEYS = ["qualification", "seedingOrder", "generation"] as const;

/** Copie des réglages d'une phase sans les clés de #43 (duplication, modèles). */
export function withoutQualificationSettings<T extends object>(settings: T): T {
  const copy = { ...settings } as Record<string, unknown>;
  for (const key of QUALIFICATION_SETTING_KEYS) delete copy[key];
  return copy as T;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Règle de qualification enregistrée (revalidée : le JSON n'est jamais pris de confiance). */
export function readQualification(
  settings: Record<string, unknown>,
): StageQualificationSettings | null {
  const parsed = qualificationInputSchema.safeParse(settings.qualification);
  return parsed.success ? (parsed.data as StageQualificationSettings) : null;
}

export const seedingModeOf = (settings: Record<string, unknown>): StageSeedingMode =>
  settings.seeding === "manual" ? "MANUAL" : "AUTO";

export const seedingOrderOf = (settings: Record<string, unknown>): string[] | null =>
  Array.isArray(settings.seedingOrder) &&
  settings.seedingOrder.every((id) => typeof id === "string")
    ? (settings.seedingOrder as string[])
    : null;

export function generationOf(settings: Record<string, unknown>): GenerationRecord | null {
  const g = settings.generation;
  return isRecord(g) && typeof g.generatedAt === "string"
    ? (g as unknown as GenerationRecord)
    : null;
}

/**
 * Champs de lecture d'une phase (#43), ajoutés aux réponses existantes seulement quand la phase a
 * été configurée par les qualifications ou le seeding : les autres réponses ne changent pas.
 */
export function qualificationFields(settings: Record<string, unknown>): {
  qualification?: StageQualificationSettings | null;
  seedingMode?: StageSeedingMode;
} {
  const touched =
    "qualification" in settings || "seedingOrder" in settings || "generation" in settings;
  if (!touched) return {};
  return { qualification: readQualification(settings), seedingMode: seedingModeOf(settings) };
}
