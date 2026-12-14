/**
 * Mention d'origine et lien vers la source (conditions d'utilisation de start.gg : attribution
 * de tout contenu reçu et affiché). Ajoutée, de façon rétrocompatible, aux lectures d'un tournoi
 * importé, de ses phases, de ses matchs et de son classement : les champs n'apparaissent que
 * pour un contenu importé, une réponse sur un tournoi interne ne change pas.
 */
import type { Source, SourceAttribution } from "@lislestart/shared";
import type { ConnectorRegistry } from "./connector.registry";

/** Champs ajoutés à une réponse de lecture (vide pour un contenu interne). */
export type AttributionFields = Partial<SourceAttribution>;

const DB_SOURCE: Record<Exclude<Source, "internal">, string> = {
  startgg: "STARTGG",
  file_import: "FILE_IMPORT",
};

export function sourceAttribution(
  source: Source,
  sourceSlug: string | null | undefined,
  registry: ConnectorRegistry | null,
): AttributionFields {
  if (source === "internal") return {};
  const connector = registry?.bySource(DB_SOURCE[source]) ?? null;
  return {
    source,
    sourceUrl: connector?.sourceUrl(sourceSlug ?? null) ?? null,
    attribution: connector
      ? `Données provenant de ${connector.label}`
      : "Données provenant d'une source externe",
  };
}
