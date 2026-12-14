/**
 * Architecture en connecteurs (issue #56) : une source externe de tournois se branche en
 * implémentant `TournamentConnector`. Tout ce fichier est indépendant de la source : aucun type
 * start.gg n'y apparaît. Le cœur (registre, service d'import, routes) ne connaît que ces types.
 * Guide : docs/connectors/guide.md.
 */
import type { RequestContext } from "./request-context";

/** Source enregistrée en base (`Tournament.source`, `ResultEvent.source`), hors saisie interne. */
export type ExternalSource = "STARTGG" | "FILE_IMPORT";

/** Avertissement d'import : un champ absent ou ignoré n'est jamais un échec. */
export interface ConnectorWarning {
  /** Code stable, par exemple `phase_unsupported` ou `field_missing`. */
  code: string;
  /** Message en français, sans aucune donnée sensible. */
  message: string;
}

/** Une page de résultats de recherche. Jamais stockée (ni base, ni fichier). */
export interface ConnectorSearchPage {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
  results: ConnectorSearchResult[];
}

export interface ConnectorSearchResult {
  /** Référence à passer à `resolve` (start.gg : « tournament/<slug> »). */
  reference: string;
  name: string;
  /** Dates ISO 8601 ; null si la source ne les donne pas. */
  startsAt: string | null;
  endsAt: string | null;
  participants: number | null;
  /** Page publique à la source. */
  url: string | null;
}

/** Un événement (une compétition) d'un tournoi : c'est l'unité importée. */
export interface ConnectorEventSummary {
  /** Référence à passer à `import`. */
  reference: string;
  /** Identifiant stable à la source (celui enregistré dans `Tournament.externalId`). */
  externalId: string;
  name: string;
  game: string | null;
  participants: number | null;
  startsAt: string | null;
  url: string | null;
}

/** Détail d'un événement visé, calculé avec des requêtes légères uniquement. */
export interface ConnectorEventDetails {
  event: ConnectorEventSummary;
  phases: number;
  /** Phases qui seront importées (format pris en charge). */
  supportedPhases: { name: string; format: ImportedStageFormat }[];
  /** Phases ignorées à l'import (format non pris en charge). */
  unsupportedPhases: { name: string; type: string }[];
  participants: number | null;
  /** Nombre de sets si la source le donne sans tout télécharger. */
  sets: number | null;
  /** Déjà importé : identifiant du tournoi existant. */
  alreadyImportedTournamentId: string | null;
}

/** Aperçu renvoyé par `resolve` : rien n'est écrit. */
export interface ConnectorPreview {
  tournament: {
    reference: string;
    name: string;
    startsAt: string | null;
    endsAt: string | null;
    url: string | null;
  };
  /** Tous les événements du tournoi : l'administrateur choisit s'il y en a plusieurs. */
  events: ConnectorEventSummary[];
  /** L'événement visé par l'URL ou la référence, ou le seul du tournoi ; null sinon. */
  selected: ConnectorEventDetails | null;
  warnings: ConnectorWarning[];
}

// ---------------------------------------------------------------------------------------------
// Modèle normalisé d'un événement importé : ce que le service d'import écrit en base.
// ---------------------------------------------------------------------------------------------

export type ImportedStageFormat =
  "single_elimination" | "double_elimination" | "round_robin" | "swiss";

/** Statut d'un match à la source. Disqualification → `forfeit`. */
export type ImportedMatchStatus = "scheduled" | "called" | "live" | "done" | "forfeit";

export interface ImportedTournament {
  source: ExternalSource;
  /** Identifiant STABLE de l'événement à la source (unicité source + identifiant). */
  externalId: string;
  /** Chemin public de l'événement, pour calculer le lien vers la source. */
  sourceSlug: string | null;
  /** Noms tels que reçus (espaces superflus et caractères de contrôle retirés). */
  tournamentName: string;
  eventName: string;
  game: ImportedGame;
  startsAt: Date | null;
  endsAt: Date | null;
  location: "ONLINE" | "ONSITE" | null;
  teamSize: number | null;
  stages: ImportedStage[];
  participants: ImportedParticipant[];
  /** Classement final de l'événement, s'il est disponible. */
  standings: ImportedStanding[];
  warnings: ConnectorWarning[];
}

export interface ImportedGame {
  /** null : la source ne précise pas le jeu (avertissement). */
  name: string | null;
  /** Valeurs vues dans les manches ; listes bornées par le connecteur. */
  characters: string[];
  maps: string[];
}

export interface ImportedParticipant {
  externalId: string;
  /** Nom public (pseudo ou nom d'équipe) : la seule donnée conservée sur une personne. */
  name: string;
  seed: number | null;
}

export interface ImportedStanding {
  participantRef: string;
  placement: number;
}

export interface ImportedStage {
  externalId: string;
  name: string;
  /** Ordre parmi les phases importées, à partir de 1. */
  order: number;
  format: ImportedStageFormat;
  /** Élimination double : nombre de tours du bracket des gagnants (k). */
  winnersRoundCount: number | null;
  groups: ImportedGroup[];
  matches: ImportedMatch[];
}

export interface ImportedGroup {
  externalId: string;
  label: string;
  participantRefs: string[];
}

export type ImportedBracketSide = "winners" | "losers" | "grand_final";

export interface ImportedMatch {
  externalId: string;
  groupRef: string;
  /** Numérotation de la plateforme (docs/tournament-formats.md), pas celle de la source. */
  round: number;
  number: number;
  bracket: ImportedBracketSide | null;
  bestOf: number;
  status: ImportedMatchStatus;
  scheduledAt: Date | null;
  /** Début réel à la source ; null si inconnu (l'import met alors l'heure du serveur). */
  startedAt: Date | null;
  slots: [ImportedSlot, ImportedSlot];
  /** Vainqueur (référence de participant) d'un match terminé. */
  winnerRef: string | null;
  /** Manches gagnées par emplacement ; null si inconnues. */
  gamesWon: [number, number] | null;
  games: ImportedMatchGame[];
}

export interface ImportedSlot {
  participantRef: string | null;
  seed: number | null;
  isBye: boolean;
  from: { round: number; number: number } | null;
  fromResult: "winner" | "loser" | null;
}

export interface ImportedMatchGame {
  number: number;
  scores: [number, number];
  winnerSlot: 0 | 1;
  /** Clés des statistiques du jeu : `personnage_1`, `personnage_2`, `carte`. */
  stats: Record<string, string>;
}

/** Options d'un import : le service vérifie le doublon dès que l'identifiant est connu. */
export interface FetchEventOptions {
  onIdentified?: (externalId: string) => Promise<void>;
  /** Contexte de requête (synchronisation #57) : part du limiteur, cache, compteurs. */
  context?: RequestContext;
}

/** Set modifié à la source, lu par la passe légère de la synchronisation (#57). */
export interface ImportedMatchUpdate {
  externalId: string;
  groupRef: string | null;
  bestOf: number;
  status: ImportedMatchStatus;
  scheduledAt: Date | null;
  startedAt: Date | null;
  participantRefs: [string | null, string | null];
  /** Un emplacement cite un inscrit inconnu : une passe complète est nécessaire. */
  unknownEntrant: boolean;
  winnerRef: string | null;
  gamesWon: [number, number] | null;
  games: ImportedMatchGame[];
}

/** Résultat d'une passe légère : les sets créés ou modifiés depuis l'instant demandé. */
export interface ConnectorUpdates {
  matches: ImportedMatchUpdate[];
  /** Valeurs de statistiques vues dans ces sets (listes bornées). */
  characters: string[];
  maps: string[];
  warnings: ConnectorWarning[];
}

/**
 * Ce qu'un connecteur doit fournir. Le connecteur ne touche jamais à la base : il lit la source
 * (dans ses règles) et renvoie le modèle normalisé.
 */
export interface TournamentConnector {
  /** Identifiant court, utilisé dans les routes : `startgg`. */
  readonly id: string;
  readonly label: string;
  readonly source: ExternalSource;
  /** Page d'accueil publique de la source (mention d'origine). */
  readonly homepage: string;
  /** Configuré (jeton présent) ; ne révèle jamais le jeton. */
  isConfigured(): boolean;
  search(name: string, page: number): Promise<ConnectorSearchPage>;
  /** Aperçu d'une URL ou d'une référence ; l'URL n'est jamais appelée. */
  resolve(input: { url: string } | { reference: string }): Promise<ConnectorPreview>;
  fetchEvent(reference: string, options?: FetchEventOptions): Promise<ImportedTournament>;
  /**
   * Facultatif (synchronisation #57) : sets créés ou modifiés depuis `since`. Sans cette méthode,
   * la synchronisation ne fait que des passes complètes (`fetchEvent`).
   */
  fetchUpdates?(
    eventExternalId: string,
    since: Date,
    knownParticipants: ReadonlySet<string>,
    context: RequestContext,
  ): Promise<ConnectorUpdates>;
  /** Lien public calculé depuis le chemin stocké. */
  sourceUrl(sourceSlug: string | null): string | null;
}
