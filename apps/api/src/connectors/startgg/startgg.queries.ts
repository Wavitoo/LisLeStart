/**
 * LISTE BLANCHE des données demandées à start.gg (conditions d'utilisation : demander le minimum
 * de données nécessaire). C'est le SEUL fichier qui contient des documents GraphQL : le
 * connecteur n'envoie rien d'autre. Un test (`startgg.queries.test.ts`) analyse ces documents et
 * échoue si un champ hors de `STARTGG_ALLOWED_FIELDS` est demandé.
 *
 * Jamais demandés : e-mail, nom réel, avatar ou image, liens sociaux, adresse, ville, pays,
 * identifiant d'utilisateur, participants (joueurs derrière un inscrit), contact. Pour un inscrit :
 * son nom public (pseudo ou nom d'équipe), son identifiant d'inscription et sa tête de série.
 *
 * Noms d'opération et variables : ceux des fixtures synthétiques de #58 (test/startgg/fixtures).
 */

export const STARTGG_QUERIES = {
  /** Recherche par nom : de quoi afficher une liste de choix, rien de plus. */
  SearchTournaments: `query SearchTournaments($name: String!, $page: Int!, $perPage: Int!) {
  tournaments(query: { page: $page, perPage: $perPage, filter: { name: $name } }) {
    pageInfo { total totalPages page perPage }
    nodes { id name slug startAt endAt numAttendees }
  }
}`,
  /** Tournoi et ses événements (aperçu, puis identification de l'événement à importer). */
  TournamentBySlug: `query TournamentBySlug($slug: String!) {
  tournament(slug: $slug) {
    id name slug startAt endAt isOnline
    events {
      id name slug type numEntrants state startAt
      teamRosterSize { minPlayers maxPlayers }
      videogame { name displayName }
    }
  }
}`,
  /** Phases d'un événement et nombre de sets (une page d'un seul set : requête légère). */
  EventPhases: `query EventPhases($eventId: ID!) {
  event(id: $eventId) {
    id
    phases { id name phaseOrder bracketType groupCount }
    sets(page: 1, perPage: 1) { pageInfo { total } }
  }
}`,
  PhaseGroups: `query PhaseGroups($phaseId: ID!, $page: Int!, $perPage: Int!) {
  phase(id: $phaseId) {
    id
    phaseGroups(query: { page: $page, perPage: $perPage }) {
      pageInfo { total totalPages page perPage }
      nodes { id displayIdentifier bracketType }
    }
  }
}`,
  /** Inscrits : nom public et têtes de série. Aucun champ `participants` ni `user`. */
  EventEntrants: `query EventEntrants($eventId: ID!, $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    entrants(query: { page: $page, perPage: $perPage }) {
      pageInfo { total totalPages page perPage }
      nodes { id name initialSeedNum seeds { id seedNum phase { id } } }
    }
  }
}`,
  /** Sets : structure de l'arbre, scores, manches, personnages et cartes. */
  EventSets: `query EventSets($eventId: ID!, $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    sets(page: $page, perPage: $perPage, sortType: STANDARD) {
      pageInfo { total totalPages page perPage }
      nodes {
        id round state winnerId totalGames startAt startedAt completedAt
        phaseGroup { id }
        slots {
          slotIndex prereqType prereqId prereqPlacement
          entrant { id }
          standing { stats { score { value } } }
        }
        games {
          orderNum winnerId entrant1Score entrant2Score
          stage { name }
          selections { selectionType entrant { id } character { name } }
        }
      }
    }
  }
}`,
  /**
   * Synchronisation (#57), passe légère : seulement les sets créés ou modifiés depuis un instant
   * (filtre public `SetFilters.updatedAfter`, de type liste de Timestamp, en secondes). Mêmes
   * champs que `EventSets` : aucune donnée de plus.
   */
  EventSetsUpdatedSince: `query EventSetsUpdatedSince($eventId: ID!, $updatedAfter: [Timestamp], $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    sets(page: $page, perPage: $perPage, sortType: STANDARD, filters: { updatedAfter: $updatedAfter }) {
      pageInfo { total totalPages page perPage }
      nodes {
        id round state winnerId totalGames startAt startedAt completedAt
        phaseGroup { id }
        slots {
          slotIndex prereqType prereqId prereqPlacement
          entrant { id }
          standing { stats { score { value } } }
        }
        games {
          orderNum winnerId entrant1Score entrant2Score
          stage { name }
          selections { selectionType entrant { id } character { name } }
        }
      }
    }
  }
}`,
  EventStandings: `query EventStandings($eventId: ID!, $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    standings(query: { page: $page, perPage: $perPage }) {
      pageInfo { total totalPages page perPage }
      nodes { placement entrant { id } }
    }
  }
}`,
} as const;

export type StartggOperation = keyof typeof STARTGG_QUERIES;

/** Tous les champs que nos documents ont le droit de sélectionner. */
export const STARTGG_ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  // Pagination
  "pageInfo",
  "total",
  "totalPages",
  "page",
  "perPage",
  "nodes",
  // Tournoi et événements
  "tournaments",
  "tournament",
  "id",
  "name",
  "slug",
  "startAt",
  "endAt",
  "numAttendees",
  "isOnline",
  "events",
  "event",
  "type",
  "numEntrants",
  "state",
  "teamRosterSize",
  "minPlayers",
  "maxPlayers",
  "videogame",
  "displayName",
  // Phases et groupes
  "phases",
  "phase",
  "phaseOrder",
  "bracketType",
  "groupCount",
  "phaseGroups",
  "phaseGroup",
  "displayIdentifier",
  // Inscrits (nom public, tête de série)
  "entrants",
  "entrant",
  "initialSeedNum",
  "seeds",
  "seedNum",
  // Sets, emplacements, manches
  "sets",
  "round",
  "winnerId",
  "totalGames",
  "startedAt",
  "completedAt",
  "slots",
  "slotIndex",
  "prereqType",
  "prereqId",
  "prereqPlacement",
  "standing",
  "stats",
  "score",
  "value",
  "games",
  "orderNum",
  "entrant1Score",
  "entrant2Score",
  "stage",
  "selections",
  "selectionType",
  "character",
  // Classement
  "standings",
  "placement",
]);

/**
 * Champs sélectionnés par un document (noms seuls, sans arguments ni variables). Lève une erreur
 * sur une construction que la liste blanche ne sait pas vérifier (alias, fragment, directive).
 */
export function selectedFields(document: string): string[] {
  // Retire les arguments « ( … ) », imbriqués compris
  let withoutArgs = "";
  let depth = 0;
  for (const char of document) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (depth === 0) withoutArgs += char;
  }
  const body = withoutArgs.slice(withoutArgs.indexOf("{"));
  if (/[:@]|\.\.\./.test(body)) {
    throw new Error("Alias, fragment ou directive : non vérifiable par la liste blanche.");
  }
  return [...body.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)].map((m) => m[0]);
}
