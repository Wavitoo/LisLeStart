/**
 * Crochets appelés après une purge ou une anonymisation (#56) : la synchronisation (#57) y vide
 * le cache des réponses de la source, pour que les données supprimées n'y restent pas.
 * Facultatifs : sans synchronisation, rien n'est appelé.
 */
export interface SourceDataHooks {
  /** Données d'un événement importé supprimées ou modifiées : vider tout ce qui s'y rapporte. */
  forgetEvent(externalId: string): Promise<void>;
  /**
   * Tournoi purgé (#56) : les fichiers qui s'y rattachaient (preuves de litige, #44) sont
   * supprimés. Facultatif.
   */
  forgetTournament?(tournamentId: string): Promise<void>;
}

export const SOURCE_DATA_HOOKS = Symbol("SOURCE_DATA_HOOKS");

/**
 * Abonnés à la purge d'un tournoi (#44 : nettoyage des fichiers de preuve). Un module s'y
 * inscrit au démarrage ; une erreur d'un abonné n'annule jamais la purge.
 */
export class TournamentPurgeListeners {
  readonly listeners: ((tournamentId: string) => Promise<void>)[] = [];

  async notify(tournamentId: string): Promise<void> {
    for (const listener of this.listeners) await listener(tournamentId).catch(() => undefined);
  }
}
