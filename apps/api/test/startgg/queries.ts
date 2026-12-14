/**
 * Requêtes GraphQL de référence pour l'API publique de start.gg (https://developer.start.gg/docs/intro).
 *
 * Elles décrivent la forme des fixtures de `fixtures/` et servent au script d'enregistrement. Le
 * connecteur de l'issue #56 pourra les reprendre ou les déplacer. Les champs suivent la documentation
 * publique ; en cas de doute, on a gardé le minimum (voir docs/connectors/guide.md).
 */

export const STARTGG_QUERIES = {
  SearchTournaments: `query SearchTournaments($name: String!, $page: Int!, $perPage: Int!) {
  tournaments(query: { page: $page, perPage: $perPage, filter: { name: $name } }) {
    pageInfo { total totalPages page perPage }
    nodes { id name slug startAt endAt city countryCode isOnline numAttendees }
  }
}`,
  TournamentBySlug: `query TournamentBySlug($slug: String!) {
  tournament(slug: $slug) {
    id name slug startAt endAt timezone isOnline city countryCode numAttendees
    events {
      id name slug type numEntrants state startAt
      videogame { id name displayName }
    }
  }
}`,
  EventPhases: `query EventPhases($eventId: ID!) {
  event(id: $eventId) {
    id name
    phases { id name phaseOrder bracketType numSeeds groupCount state }
  }
}`,
  PhaseGroups: `query PhaseGroups($phaseId: ID!, $page: Int!, $perPage: Int!) {
  phase(id: $phaseId) {
    id name
    phaseGroups(query: { page: $page, perPage: $perPage }) {
      pageInfo { total totalPages page perPage }
      nodes { id displayIdentifier bracketType state }
    }
  }
}`,
  EventSets: `query EventSets($eventId: ID!, $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    sets(page: $page, perPage: $perPage, sortType: STANDARD) {
      pageInfo { total totalPages page perPage }
      nodes {
        id round fullRoundText state winnerId totalGames displayScore
        phaseGroup { id }
        slots {
          id slotIndex prereqType prereqId prereqPlacement
          entrant { id name }
          standing { placement stats { score { value } } }
        }
        games {
          id orderNum winnerId entrant1Score entrant2Score
          stage { id name }
          selections { selectionType selectionValue entrant { id } character { id name } }
        }
      }
    }
  }
}`,
  EventEntrants: `query EventEntrants($eventId: ID!, $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    entrants(query: { page: $page, perPage: $perPage }) {
      pageInfo { total totalPages page perPage }
      nodes {
        id name initialSeedNum
        seeds { id seedNum phase { id } }
        participants { id gamerTag }
      }
    }
  }
}`,
  EventStandings: `query EventStandings($eventId: ID!, $page: Int!, $perPage: Int!) {
  event(id: $eventId) {
    id
    standings(query: { page: $page, perPage: $perPage }) {
      pageInfo { total totalPages page perPage }
      nodes { placement entrant { id name } }
    }
  }
}`,
  SetById: `query SetById($setId: ID!) {
  set(id: $setId) {
    id round fullRoundText state winnerId totalGames displayScore
    phaseGroup { id }
    slots {
      id slotIndex prereqType prereqId prereqPlacement
      entrant { id name }
      standing { placement stats { score { value } } }
    }
    games {
      id orderNum winnerId entrant1Score entrant2Score
      stage { id name }
      selections { selectionType selectionValue entrant { id } character { id name } }
    }
  }
}`,
} as const;

export type StartggOperationName = keyof typeof STARTGG_QUERIES;

export function isStartggOperation(name: string): name is StartggOperationName {
  return Object.prototype.hasOwnProperty.call(STARTGG_QUERIES, name);
}

/** Noms des variables déclarées par une requête (`$eventId` → `eventId`). */
export function declaredVariables(operationName: StartggOperationName): string[] {
  const header = STARTGG_QUERIES[operationName].split("{")[0] ?? "";
  return [...header.matchAll(/\$(\w+)\s*:/g)].map((m) => m[1] ?? "").sort();
}
