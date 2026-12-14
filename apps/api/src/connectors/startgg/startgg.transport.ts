/**
 * Interface de transport GraphQL vers start.gg : PROPOSITION pour l'issue #56 (connecteur start.gg).
 *
 * Le connecteur ne parle jamais directement au réseau : il reçoit un transport. En production, #56
 * fournira une implémentation HTTP ; dans les tests, le faux transport de
 * `test/startgg/fake-transport.ts` rejoue des réponses enregistrées, sans aucune connexion (#58).
 * Ce fichier ne contient que des types : aucune logique, aucun appel réseau.
 */

/** Une requête GraphQL : nom de l'opération, texte de la requête et variables. */
export interface StartggRequest {
  /** Nom de l'opération GraphQL, par exemple « EventSets ». */
  readonly operationName: string;
  /** Texte GraphQL (voir `test/startgg/queries.ts` pour les requêtes de référence). */
  readonly query: string;
  /** Variables de la requête ; les fixtures sont choisies sur une égalité exacte. */
  readonly variables: Readonly<Record<string, unknown>>;
}

/** La réponse brute, avant toute interprétation par le connecteur. */
export interface StartggResponse {
  /** Statut HTTP (200, 401, 429…). */
  readonly status: number;
  /** En-têtes utiles, noms en minuscules (par exemple `retry-after`). */
  readonly headers: Readonly<Record<string, string>>;
  /** Corps JSON déjà lu, ou texte brut s'il n'est pas du JSON valide. */
  readonly body: unknown;
  /** Durée de la requête en millisecondes (simulée dans les tests, jamais attendue réellement). */
  readonly latencyMs: number;
}

/** Ce que le connecteur de #56 consomme : une opération et ses variables donnent une réponse. */
export interface StartggTransport {
  execute(request: StartggRequest): Promise<StartggResponse>;
}
