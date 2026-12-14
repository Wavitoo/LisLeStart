/**
 * Crochets appelés après une purge ou une anonymisation (#56) : la synchronisation (#57) y vide
 * le cache des réponses de la source, pour que les données supprimées n'y restent pas.
 * Facultatifs : sans synchronisation, rien n'est appelé.
 */
export interface SourceDataHooks {
  /** Données d'un événement importé supprimées ou modifiées : vider tout ce qui s'y rapporte. */
  forgetEvent(externalId: string): Promise<void>;
}

export const SOURCE_DATA_HOOKS = Symbol("SOURCE_DATA_HOOKS");
