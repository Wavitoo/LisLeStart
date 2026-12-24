/** Rôles de la plateforme (voir docs/architecture.md). */
export type Role = "admin" | "player" | "spectator";

/** Utilisateur connecté, tel que renvoyé par `GET /auth/me`. */
export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
}

/** Formats d'étape pris en charge par le moteur. */
export type StageFormat =
  "single_elimination" | "double_elimination" | "round_robin" | "swiss" | "free_for_all";

/** Origine d'un tournoi ou d'un résultat. */
export type Source = "internal" | "file_import" | "startgg";

/**
 * Mention d'origine d'un contenu importé (tournoi, phase, match, classement), ajoutée aux
 * réponses de lecture pour que chaque écran l'affiche avec un lien vers la source (issue #56).
 */
export interface SourceAttribution {
  source: Exclude<Source, "internal">;
  /** Page publique de l'événement à la source ; null si elle n'est pas connue. */
  sourceUrl: string | null;
  /** Mention en français, par exemple « Données provenant de start.gg ». */
  attribution: string;
}

/** Modèles de questions Pick'em. */
export type PickemTemplate = "most_picked" | "best_on_stat" | "total" | "ranking" | "yes_no";

/** Lieu d'un tournoi. */
export type LocationType = "online" | "onsite" | "mixed";

/** Tournoi tel que listé par `GET /tournaments` (contrat API, voir docs/mobile.md). */
export interface TournamentSummary {
  id: string;
  name: string;
  game: string;
  source: Source;
  location: LocationType;
  /** Dates ISO 8601. */
  startsAt: string;
  endsAt: string;
  /** Nombre d'équipes ou de joueurs inscrits. */
  participantCount: number;
}

/** Réponse de `GET /tournaments?status=live`, avec l'heure du serveur qui fait foi. */
export interface TournamentListResponse {
  serverTime: string;
  tournaments: TournamentSummary[];
}

/** État d'un match. */
export type MatchStatus = "scheduled" | "called" | "live" | "disputed" | "done" | "forfeit";

/** Un emplacement de match : 2 en duel, N en FFA. */
export interface MatchSlotState {
  participantId: string | null;
  /** Manches gagnées (duel) ou points (FFA) ; null tant que rien n'est joué. */
  score: number | null;
}

/** Diffusé à chaque changement d'un match : résultat, correction, litige, synchro start.gg. */
export interface MatchUpdatedEvent {
  tournamentId: string;
  matchId: string;
  status: MatchStatus;
  slots: MatchSlotState[];
  winnerId: string | null;
  /** Date ISO 8601 du changement (horloge du serveur). */
  updatedAt: string;
}

/**
 * Diffusé quand un classement change (tournoi, pronostiqueurs). Volontairement léger : le client
 * recharge le classement par HTTP, ce qui évite d'envoyer un gros tableau à des milliers de sockets.
 */
export interface StandingsUpdatedEvent {
  tournamentId: string;
  updatedAt: string;
}

/** Ce qu'un client peut suivre : un tournoi entier ou un seul match. */
export interface RealtimeSubscription {
  type: "tournament" | "match";
  id: string;
}

/** Réponse du serveur à `subscribe` et `unsubscribe`. */
export type RealtimeAck = { ok: true } | { ok: false; error: string };

/** Événements envoyés par le serveur (Socket.IO). */
export interface ServerToClientEvents {
  "match:updated": (event: MatchUpdatedEvent) => void;
  "standings:updated": (event: StandingsUpdatedEvent) => void;
  /**
   * Nouvelle notification (#46), envoyée UNIQUEMENT dans la salle privée de son destinataire
   * (`user:<id>`, rejointe automatiquement à la connexion avec une session valide).
   */
  "notification:new": (event: NotificationNewEvent) => void;
  /**
   * Planification changée (#46) : horaires, durées, postes ou appel. Léger, vers la salle du
   * tournoi : le client recharge `GET /tournaments/:id/schedule`.
   */
  "schedule:updated": (event: ScheduleUpdatedEvent) => void;
}

/** Diffusé quand la planification d'un tournoi change (#46). */
export interface ScheduleUpdatedEvent {
  tournamentId: string;
  /** Matchs concernés (au plus 256). */
  matchIds: string[];
  updatedAt: string;
}

/** Événements envoyés par le client (Socket.IO). */
export interface ClientToServerEvents {
  subscribe: (subscription: RealtimeSubscription, ack: (result: RealtimeAck) => void) => void;
  unsubscribe: (subscription: RealtimeSubscription, ack: (result: RealtimeAck) => void) => void;
}

/** Un emplacement de match vu par le pronostiqueur ; `name` est null tant qu'il est à déterminer. */
export interface PredictionSlot {
  participantId: string | null;
  name: string | null;
  /** Manches gagnées ; null tant que le match n'a pas commencé. */
  score: number | null;
}

/** Pronostic d'un utilisateur sur un match en duel. */
export interface PredictionInput {
  winnerId: string;
  /** Score exact facultatif, dans l'ordre des emplacements ; null en BO1 ou sans score. */
  score: [number, number] | null;
}

/** Part du public pour un participant, en pourcentage entier. */
export interface DistributionShare {
  participantId: string;
  percent: number;
}

/** Match ouvert ou fermé aux pronostics (contrat API, voir docs/mobile.md). */
export interface PredictionMatch {
  id: string;
  tournamentId: string;
  tournamentName: string;
  /** Nom du tour, par exemple « Demi 1 ». */
  roundLabel: string;
  bestOf: number;
  status: MatchStatus;
  /** Verrouillage du pronostic (ISO 8601, horloge du serveur) ; null si pas encore planifié. */
  locksAt: string | null;
  slots: PredictionSlot[];
  myPrediction: PredictionInput | null;
  /** Répartition du public : visible seulement après verrouillage, null avant. */
  distribution: DistributionShare[] | null;
  predictionCount: number;
}

/** Part du public pour un participant, avec le nombre de pronostics. */
export interface CrowdShare extends DistributionShare {
  count: number;
}

/** Part du public pour un score exact (dans l'ordre des emplacements). */
export interface ScoreShare {
  score: [number, number];
  count: number;
  percent: number;
}

/** Répartition des pronostics d'un match verrouillé. */
export interface MatchCrowd {
  matchId: string;
  predictionCount: number;
  /** Un élément par participant du match, 0 % compris. */
  winners: CrowdShare[];
  /** Scores exacts pronostiqués, du plus choisi au moins choisi. */
  scores: ScoreShare[];
}

/**
 * Réponse de `GET /tournaments/:id/predictions/crowd` (public). Seuls les matchs verrouillés y
 * figurent : avant le coup d'envoi, la répartition reste cachée pour ne pas influencer les pronostics.
 */
export interface TournamentCrowdResponse {
  serverTime: string;
  matches: MatchCrowd[];
}

/** Pronostic d'un ami (ou de l'utilisateur lui-même) sur un match verrouillé. */
export interface FriendPrediction {
  userId: string;
  displayName: string;
  /** La ligne de l'utilisateur connecté. */
  isMe: boolean;
  winnerId: string;
  score: [number, number] | null;
}

/**
 * Réponse de `GET /tournaments/:id/predictions/friends` (connecté) : mes pronostics et ceux des
 * membres de mes groupes d'amis, sur les seuls matchs verrouillés.
 */
export interface TournamentFriendPredictionsResponse {
  /** Noms de mes groupes d'amis, triés. */
  groupNames: string[];
  matches: { matchId: string; predictions: FriendPrediction[] }[];
}

/** Réponse de `GET /predictions/feed` : matchs en cours et à venir des tournois suivis. */
export interface PredictionFeedResponse {
  serverTime: string;
  matches: PredictionMatch[];
}

/** Pourquoi un match n'accepte pas (ou plus) de pronostic. */
export type PredictionClosedReason = "participants_unknown" | "bye" | "status" | "started";

/**
 * Raison détaillée de l'état de verrouillage (`getPredictionLock` du moteur) :
 * - `OUVERT` : pronostic accepté ;
 * - `DEBUT_REEL` : `Match.startedAt` atteint ; `HEURE_PREVUE_ATTEINTE` : `Match.scheduledAt` atteint ;
 * - `MATCH_EN_DIRECT`, `MATCH_EN_LITIGE`, `MATCH_TERMINE`, `MATCH_ANNULE_OU_FORFAIT` : statut ;
 * - `PARTICIPANTS_INCONNUS` : un emplacement est vide ; `EXEMPT` : match qui ne se joue pas ;
 * - `PHASE_COMMENCEE` : phase verrouillée (un de ses matchs a commencé ou sa date est atteinte).
 */
export type PredictionLockReason =
  | "OUVERT"
  | "DEBUT_REEL"
  | "HEURE_PREVUE_ATTEINTE"
  | "MATCH_TERMINE"
  | "MATCH_ANNULE_OU_FORFAIT"
  | "MATCH_EN_LITIGE"
  | "MATCH_EN_DIRECT"
  | "PARTICIPANTS_INCONNUS"
  | "EXEMPT"
  | "PHASE_COMMENCEE";

/** Ouverture d'un match aux pronostics, décidée par le serveur sur son horloge. */
export interface PredictionLock {
  open: boolean;
  /** Raison résumée (contrat de #52) ; null quand le match est ouvert. */
  reason: PredictionClosedReason | null;
  /** Début réel connu (ISO 8601, `Match.startedAt`) ; null s'il n'a pas encore commencé. */
  locksAt: string | null;
  /** Raison détaillée ; `OUVERT` quand le match est ouvert. */
  code: PredictionLockReason;
  /**
   * Instant du verrouillage (ISO 8601) : le plus tôt de `startedAt` et `scheduledAt` ; null si
   * aucune date n'est connue. Verrouillé dès que l'heure du serveur l'atteint.
   */
  lockAt: string | null;
}

/** Réponse de `GET /stages/:stageId/prediction-lock` : verrouillage d'une phase entière. */
export interface StagePredictionLock {
  stageId: string;
  open: boolean;
  /** `OUVERT` ou `PHASE_COMMENCEE`. */
  reason: PredictionLockReason;
  /** Début de la phase : le plus tôt des débuts réels et prévus de ses matchs (hors exempts). */
  lockAt: string | null;
  /** Heure du serveur (ISO 8601) au moment de la réponse. */
  serverTime: string;
}

/**
 * Pronostics acceptés sur une phase (#53), choisis par l'administrateur avant son début :
 * - `MATCH` : match par match (#52), le défaut ;
 * - `BRACKET` : arbre complet, saisi avant le début de la phase (élimination seulement) ;
 * - `BOTH` : les deux, points cumulés (additionnés), détaillés par source.
 */
export type PredictionMode = "MATCH" | "BRACKET" | "BOTH";

/** Réponse de `GET` et `PUT /stages/:stageId/prediction-mode`. */
export interface StagePredictionModeView {
  stageId: string;
  mode: PredictionMode;
  format: StageFormat;
  /** La phase peut recevoir un pronostic d'arbre (élimination, matchs générés). */
  bracketAvailable: boolean;
  /** Verrou de la phase : le mode est figé dès qu'elle est verrouillée. */
  lock: Omit<StagePredictionLock, "stageId" | "serverTime">;
  serverTime: string;
}

/** Un choix d'un pronostic d'arbre : le vainqueur pronostiqué d'un match. */
export interface BracketPickInput {
  matchId: string;
  winnerTeamId: string;
}

/** Corps de `PUT /stages/:stageId/bracket-prediction` : remplace tous mes choix de la phase. */
export interface BracketPredictionInput {
  picks: BracketPickInput[];
}

export type BracketPickErrorCode =
  | "unknown_match"
  | "bye_match"
  | "duplicate_pick"
  | "team_not_in_match"
  | "participants_unknown"
  | "reset_not_reached";

/** Choix refusé (400) ou devenu invalide après un changement de structure (avertissement). */
export interface BracketPickIssue {
  /** Position du choix dans la liste. */
  index: number;
  matchId: string;
  winnerTeamId: string;
  /** `match_removed` : avertissement seulement (match retiré de la phase après la saisie). */
  code: BracketPickErrorCode | "match_removed";
  message: string;
}

/** Un match de l'arbre simulé d'après mes choix. */
export interface SimulatedBracketMatch {
  matchId: string;
  round: number;
  number: number;
  /** null en élimination simple. */
  bracket: BracketSide | null;
  /** Participants hypothétiques (identifiants d'équipe) ; null : à déterminer. */
  participants: (string | null)[];
  state: "bye" | "skipped" | "pending" | "open" | "picked";
  pickedWinnerId: string | null;
  isBye: boolean;
  isReset: boolean;
  /** Tour effectif du barème. */
  roundIndex: number;
  /** Valeur d'un choix juste sur ce match. */
  roundPoints: number;
}

export interface BracketCompleteness {
  picked: number;
  expected: number;
  complete: boolean;
  missingMatchIds: string[];
}

/** Détail des points d'un choix. */
export interface BracketPickPoints {
  matchId: string;
  winnerTeamId: string;
  status: "correct" | "wrong" | "pending" | "void";
  roundIndex: number | null;
  roundPoints: number;
  points: number;
  /**
   * Choix d'une équipe disqualifiée (#45) : il reste enregistré mais ne rapporte plus rien sur
   * un match qu'elle ne joue pas. Absent sinon.
   */
  disqualified?: true;
}

/** Réponse de `GET` et `PUT /stages/:stageId/bracket-prediction`. */
export interface MyBracketPrediction {
  stageId: string;
  mode: PredictionMode;
  lock: Omit<StagePredictionLock, "stageId" | "serverTime">;
  serverTime: string;
  picks: BracketPickInput[];
  bracket: SimulatedBracketMatch[];
  championId: string | null;
  completeness: BracketCompleteness;
  points: {
    /** null tant qu'aucun match choisi n'est résolu. */
    total: number | null;
    /** Total si tous mes choix étaient justes. */
    max: number;
    breakdown: BracketPickPoints[];
  };
  /** Points de la phase par source (mode `BOTH` : additionnés). */
  summary: { matchPoints: number | null; bracketPoints: number | null; total: number | null };
  /** Choix devenus invalides après un changement de structure (tournoi synchronisé). */
  warnings: BracketPickIssue[];
  createdAt: string;
  updatedAt: string;
}

/** Réponse de `POST /matches/:id/start` : match lancé par un administrateur. */
export interface MatchStartedResponse {
  matchId: string;
  status: MatchStatus;
  /** Début réel (ISO 8601, horloge du serveur) : les pronostics sont fermés à partir d'ici. */
  startedAt: string;
}

/**
 * Mon pronostic sur un match en duel : réponse de `PUT` et `GET /matches/:id/prediction`.
 * Sur-ensemble de `PredictionInput`.
 */
export interface MyPrediction extends PredictionInput {
  matchId: string;
  /** Points obtenus ; null tant que le match n'est pas résolu (jamais 0 par défaut). */
  points: number | null;
  createdAt: string;
  updatedAt: string;
  lock: PredictionLock;
}

/** Un de mes pronostics, avec le contexte du match (`GET /predictions/me`). */
export interface MyPredictionEntry extends MyPrediction {
  tournamentId: string;
  stageId: string;
  round: number;
  number: number;
  bestOf: number;
  status: MatchStatus;
  /** Participants par emplacement (null : à déterminer). */
  participantIds: (string | null)[];
  /** Date du match : début réel, sinon heure planifiée (ISO 8601). */
  matchDate: string | null;
}

/** Réponse de `GET /predictions/me` : mes pronostics, triés par date du match. */
export interface MyPredictionsResponse {
  serverTime: string;
  predictions: MyPredictionEntry[];
}

/** Cycle de vie d'une question Pick'em. */
export type PickemStatus = "open" | "locked" | "resolved" | "cancelled";

export interface PickemOption {
  id: string;
  label: string;
}

/** Question Pick'em vue par l'utilisateur (contrat API, voir docs/mobile.md). */
export interface PickemQuestionView {
  id: string;
  tournamentId: string;
  tournamentName: string;
  template: PickemTemplate;
  title: string;
  status: PickemStatus;
  /** Clôture des réponses (ISO 8601, horloge du serveur). */
  closesAt: string;
  /** Points gagnés avec la bonne réponse. */
  points: number;
  options: PickemOption[];
  /** Option choisie par l'utilisateur, null sans réponse ou sans session. */
  myAnswer: string | null;
  /** Bonne réponse, connue une fois la question résolue. */
  correctOptionId: string | null;
  /** Raison de l'annulation (donnée manquante), affichée aux participants. */
  cancelReason: string | null;
  /** Répartition des réponses : visible seulement après la clôture, null avant. */
  distribution: { optionId: string; percent: number }[] | null;
  answerCount: number;
}

/** Réponse de `GET /pickem/feed`. */
export interface PickemFeedResponse {
  serverTime: string;
  questions: PickemQuestionView[];
}

/** Portée d'un classement de pronostiqueurs. */
export type LeaderboardScope = "global" | "season" | "tournament" | "group";

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  displayName: string;
  points: number;
}

/** Réponse de `GET /leaderboards` : le haut du classement et la ligne de l'utilisateur. */
export interface LeaderboardResponse {
  scope: LeaderboardScope;
  title: string;
  entries: LeaderboardEntry[];
  /** Ligne de l'utilisateur connecté, même hors du haut du classement ; null sans session. */
  me: LeaderboardEntry | null;
  participantCount: number;
  /** Page suivante (`offset`) ; null en fin de classement. Absent des données simulées. */
  nextOffset?: number | null;
}

/** Groupe d'amis de l'utilisateur (`GET /me/groups`). */
export interface FriendGroup {
  id: string;
  name: string;
  memberCount: number;
  /** Code à partager pour inviter des amis. */
  inviteCode: string;
}

/** Badge gagné par l'utilisateur (`GET /me/badges`). */
export interface Badge {
  id: string;
  name: string;
  description: string;
  earnedAt: string;
}

/** Badge obtenu ou non, avec sa progression écrite (`GET /me/profile`). */
export interface BadgeProgress extends Omit<Badge, "earnedAt"> {
  /** null tant que le badge n'est pas obtenu. */
  earnedAt: string | null;
  /** Tournoi concerné (Meilleur pronostiqueur), sinon null. */
  tournamentName: string | null;
  progress: number;
  target: number;
}

/** Statistiques de pronostiqueur, sur les pronostics résolus. */
export interface PredictorStats {
  points: number;
  resolved: number;
  correct: number;
  bestStreak: number;
  currentStreak: number;
}

/** Réponse de `GET /me/profile` : titre affiché, statistiques et tous les badges. */
export interface UserProfile {
  /** Badge obtenu choisi comme titre (`PUT /me/title`), null sans titre. */
  title: BadgeProgress | null;
  stats: PredictorStats;
  badges: BadgeProgress[];
  /** Place au classement général ; null sans point marqué. */
  rank: { position: number; total: number } | null;
  /** Derniers pronostics de match résolus (5 au plus), du plus récent au plus ancien. */
  recentPredictions: RecentPrediction[];
}

/** Pronostic résolu affiché sur le profil (« Derniers pronostics »). */
export interface RecentPrediction {
  matchId: string;
  /** « Pixel Fury – Échec et Mat ». */
  matchName: string;
  /** Choix de l'utilisateur, score compris : « Pixel Fury 2 – 0 ». */
  pick: string;
  correct: boolean;
}

/** Emplacement d'un match de l'arbre. */
export interface BracketSlot {
  /** null tant que le participant est à déterminer, ou pour un exempt. */
  participantId: string | null;
  name: string | null;
  seed: number | null;
  score: number | null;
  /** Exempt : pas d'adversaire, l'autre participant passe au tour suivant. */
  isBye: boolean;
  /** Origine d'un emplacement à déterminer, par exemple « Vainqueur demie 1 ». */
  placeholder?: string | null;
}

export interface BracketMatch {
  id: string;
  /** Numéro du match dans son tour, à partir de 1. */
  number: number;
  bestOf: number;
  status: MatchStatus;
  scheduledAt: string | null;
  slots: BracketSlot[];
  winnerId: string | null;
  /** Poste, table ou terrain. */
  station?: string | null;
}

/** Partie d'un arbre à élimination double ; absent en élimination simple. */
export type BracketSide = "winners" | "losers" | "grand_final";

export interface BracketRound {
  round: number;
  /** « Quarts de finale », « Demi-finales », « Finale », « Tour 1 »… */
  label: string;
  matches: BracketMatch[];
  side?: BracketSide;
}

export interface BracketStage {
  id: string;
  name: string;
  format: StageFormat;
  rounds: BracketRound[];
}

/** Réponse de `GET /tournaments/:id/bracket` : les étapes d'un tournoi, tour par tour. */
export interface TournamentBracketResponse {
  serverTime: string;
  tournament: TournamentSummary;
  stages: BracketStage[];
}

/** Jeu déclaré par l'administrateur (`GET /games`). */
export interface GameSummary {
  id: string;
  name: string;
}

export type Visibility = "public" | "invite_only";
export type ParticipantMode = "solo" | "team";
export type RegistrationMode = "open" | "approval";
export type SeedingMode = "auto" | "manual";
/** Critère de départage, appliqué dans l'ordre de la liste. */
export type Tiebreaker = "head_to_head" | "game_difference" | "buchholz" | "points_scored";

export interface EliminationSettings {
  /** BO des tours, puis de la finale. */
  bestOf: number;
  finalBestOf: number;
  seeding: SeedingMode;
  /** Postes, tables ou terrains, en texte libre (« 1 à 8 »). */
  stations: string | null;
}

export interface RoundRobinSettings {
  groupCount: number;
  groupSize: number;
  bestOf: number;
  points: { win: number; draw: number; loss: number };
  tiebreakers: Tiebreaker[];
  /** Qualifiés par poule pour l'étape suivante ; null sur la dernière étape. */
  qualifiersPerGroup: number | null;
}

export interface SwissSettings {
  rounds: number;
  bestOf: number;
  tiebreakers: Tiebreaker[];
  qualifiers: number | null;
}

export interface FreeForAllSettings {
  playersPerMatch: number;
  matchCount: number;
  /** Points par place : index 0 = 1re place. */
  placementPoints: number[];
  qualifiers: number | null;
}

/** Étape d'un tournoi à créer ; l'ordre de la liste donne l'ordre des étapes. */
export type StageInput = { startsOn: string | null } & (
  | { format: "single_elimination" | "double_elimination"; settings: EliminationSettings }
  | { format: "round_robin"; settings: RoundRobinSettings }
  | { format: "swiss"; settings: SwissSettings }
  | { format: "free_for_all"; settings: FreeForAllSettings }
);

export interface CustomFieldInput {
  label: string;
  required: boolean;
}

/** Corps de `POST /tournaments` (réservé aux administrateurs). */
export interface CreateTournamentInput {
  name: string;
  gameId: string;
  /** Dates ISO 8601. */
  startsAt: string;
  endsAt: string;
  location: LocationType;
  visibility: Visibility;
  description: string | null;
  rules: string | null;
  participantMode: ParticipantMode;
  /** Titulaires (min) et taille max de l'équipe ; null en solo. */
  teamSize: { min: number; max: number } | null;
  registrationMode: RegistrationMode;
  /** Places : équipes ou joueurs. */
  capacity: number;
  waitlist: boolean;
  /** Ouverture du check-in en minutes avant le début ; null sans check-in. */
  checkInMinutes: number | null;
  customFields: CustomFieldInput[];
  stages: StageInput[];
}

/** Réponse 201 de `POST /tournaments`. */
export interface CreatedTournament {
  id: string;
  name: string;
}

/** Tournoi tel qu'affiché sur sa page publique (`GET /tournaments/:id`). */
export interface TournamentDetail extends TournamentSummary {
  participantMode: ParticipantMode;
  capacity: number;
  description: string | null;
  /** Étapes dans l'ordre, sans leurs matchs. */
  stages: { id: string; name: string; format: StageFormat }[];
  /** BO de la finale du tournoi, si elle est connue. */
  finalBestOf: number | null;
}

export type CheckInStatus = "checked_in" | "pending" | "absent";

export interface TournamentParticipant {
  id: string;
  name: string;
  seed: number | null;
  /** Joueurs inscrits dans l'équipe ; null en solo. */
  rosterSize: number | null;
  checkIn: CheckInStatus;
}

/** Réponse de `GET /tournaments/:id/participants`. */
export interface TournamentParticipantsResponse {
  participantMode: ParticipantMode;
  participants: TournamentParticipant[];
}

/** Match planifié (`GET /tournaments/:id/schedule`), tous formats confondus. */
export interface ScheduledMatch {
  id: string;
  stageName: string;
  /** « Demie 2 », « Repêchage tour 1 », « Poule A · tour 3 »… */
  roundLabel: string;
  scheduledAt: string;
  station: string | null;
  status: MatchStatus;
  slots: {
    participantId: string | null;
    name: string | null;
    score: number | null;
    /** Origine d'un emplacement à déterminer (« Vainqueur demie 1 »). */
    placeholder?: string | null;
  }[];
  winnerId: string | null;
}

/** Ligne d'un classement ; `points` est null pour un classement final d'arbre. */
export interface StandingRow {
  rank: number;
  participantId: string;
  name: string;
  wins: number;
  losses: number;
  draws: number | null;
  points: number | null;
}

export interface StandingsGroup {
  id: string;
  /** « Poule A » ; null quand l'étape n'a qu'un seul classement. */
  name: string | null;
  rows: StandingRow[];
}

/** Classement d'une étape (`GET /tournaments/:id/standings`). */
export interface StageStandings {
  stageId: string;
  stageName: string;
  format: StageFormat;
  groups: StandingsGroup[];
}

export interface Participant {
  id: string;
  name: string;
  /**
   * Tête de série manuelle : 1 = la meilleure ; null sans seed manuel (le moteur
   * place alors le participant après les têtes de série, dans l'ordre d'entrée).
   */
  seed: number | null;
}

/*
 * Back-office (administrateurs). Contrat proposé par le web, voir docs/web.md : routes sous
 * `/admin`, réservées au rôle admin, chaque écriture inscrite au journal d'audit.
 */

/** Réponse de toute écriture du back-office qui n'a pas de corps utile. */
export interface AdminWriteResponse {
  /** Phrase de confirmation affichée à l'administrateur (« 3 absents remplacés »). */
  message: string;
}

export type StatKind = "CHOICE" | "NUMBER" | "PLAYER";

/** Statistique relevée à chaque manche (`GET /games`). */
export interface StatDefinition {
  id: string;
  key: string;
  label: string;
  kind: StatKind;
  /** Vide sauf pour CHOICE. */
  choices: string[];
}

/** Jeu avec ses statistiques (`GET /games`, `POST /games`). */
export interface Game extends GameSummary {
  statistics: StatDefinition[];
}

/** Corps de `POST /games/:id/statistics`. */
export type CreateStatInput = Omit<StatDefinition, "id">;

/** Tournoi listé dans le back-office (`GET /admin/tournaments`), brouillons et privés compris. */
export interface AdminTournamentSummary extends TournamentSummary {
  gameId: string;
  /** Tournoi importé : aucune modification possible, seulement les pronostics. */
  readOnly: boolean;
  /** Page du tournoi sur la source (start.gg) ; null pour un tournoi interne. */
  sourceUrl: string | null;
}

export type RegistrationStatus = "pending" | "approved" | "refused" | "waitlisted";

export interface Registration {
  id: string;
  /** Équipe créée à l'admission (seeding) ; null tant que l'inscription n'est pas admise. */
  teamId: string | null;
  /** Équipe ou joueur. */
  name: string;
  status: RegistrationStatus;
  checkIn: CheckInStatus;
  seed: number | null;
  /** Réponses aux champs personnalisés, dans l'ordre du formulaire. */
  answers: { label: string; value: string }[];
  registeredAt: string;
}

/** Match vu par l'administrateur : planification et retards en plus. */
export interface AdminMatch {
  id: string;
  stageName: string;
  roundLabel: string;
  bestOf: number;
  /** null tant que le match n'est pas planifié. */
  scheduledAt: string | null;
  durationMinutes: number | null;
  station: string | null;
  stationId: string | null;
  status: MatchStatus;
  slots: { participantId: string | null; name: string | null; score: number | null }[];
  winnerId: string | null;
  /** Participants signalés en retard. */
  lateParticipantIds: string[];
}

/** Import CSV/JSON appliqué, annulable tant qu'aucun résultat ne l'a recouvert. */
export interface FileImportSummary {
  id: string;
  kind: ImportKind;
  rowCount: number;
  importedAt: string;
  undoable: boolean;
}

/** Réponse de `GET /admin/tournaments/:id` : tout ce que gère la page du tournoi. */
export interface AdminTournamentDetail {
  tournament: AdminTournamentSummary & TournamentDetail;
  registrations: Registration[];
  /** Plage de check-in (ISO 8601) ; null sans check-in. */
  checkIn: { opensAt: string; closesAt: string } | null;
  /** Seeding de chaque phase, dans l'ordre des phases. */
  seeding: StageSeeding[];
  matches: AdminMatch[];
  imports: FileImportSummary[];
  /** Postes actifs du tournoi, dans l'ordre (planification d'un match). */
  stations: { id: string; name: string }[];
}

/** Seeding d'une phase dans le back-office. */
export interface StageSeeding {
  stageId: string;
  mode: SeedingMode;
  /** Équipes à classer, dans l'ordre actuel : acceptés (1re phase) ou qualifiés (phases suivantes). */
  entrants: { id: string; name: string }[];
  /** Pourquoi la liste est vide (qualifiés pas encore connus…) ; null sinon. */
  note: string | null;
}

/** Saisie du back-office : score, forfait, retard ou disqualification (journal d'audit). */
export type MatchResultInput =
  | { outcome: "score"; scores: number[] }
  | { outcome: "forfeit" | "late"; participantId: string }
  /** Disqualification du tournoi : `keep` garde ses résultats joués, `void` les annule. */
  | { outcome: "disqualification"; participantId: string; reason: string; policy: "keep" | "void" };

export type DisputeStatus = "open" | "resolved";

/** Score déclaré par un camp, avec sa preuve. */
export interface DisputeDeclaration {
  participantId: string;
  participantName: string;
  declaredBy: string;
  /** Dans l'ordre des emplacements du match. */
  scores: number[];
  evidence: { note: string | null; url: string | null };
  declaredAt: string;
}

/** Litige (`GET /admin/disputes`) : une déclaration par emplacement, dans l'ordre des emplacements. */
export interface Dispute {
  id: string;
  tournamentId: string;
  tournamentName: string;
  matchId: string;
  matchLabel: string;
  /** BO du match : les scores sont des manches gagnées, ou le score de l'unique manche en BO1. */
  bestOf: number;
  status: DisputeStatus;
  openedAt: string;
  /** Participants du match, dans l'ordre des emplacements (celui des scores). */
  participants: { id: string; name: string }[];
  declarations: DisputeDeclaration[];
  decision: { scores: number[]; comment: string; decidedAt: string } | null;
}

/** Corps de `POST /admin/disputes/:id/decision` : déclenche le recalcul en cascade. */
export interface DisputeDecisionInput {
  scores: number[];
  comment: string;
}

/** Réglages des pronostics d'une étape (`GET /admin/tournaments/:id/prediction-settings`). */
export interface PredictionSettings {
  stageId: string;
  stageName: string;
  format: StageFormat;
  /** Pronostic match par match. */
  matchMode: boolean;
  /** Arbre complet à remplir avant l'étape. */
  bracketMode: boolean;
  /** Points d'un bon vainqueur. */
  points: number;
  exactScoreBonus: number;
  /** Points croissants à chaque tour de l'arbre (+5 par tour, barème du moteur). */
  risingPoints: boolean;
}

export type PickemQuestionStatus = PickemStatus | "draft";

/** Question Pick'em vue par l'administrateur. */
export interface AdminPickemQuestion {
  id: string;
  title: string;
  template: PickemTemplate;
  status: PickemQuestionStatus;
  points: number;
  closesAt: string | null;
  answerCount: number;
  /** Part des bonnes réponses, une fois résolue. */
  correctPercent: number | null;
  cancelReason: string | null;
}

/**
 * Réponse de `GET /admin/tournaments/:id/pickem`. `statistics` ne contient que les statistiques
 * réellement relevées pour ce tournoi : le constructeur ne propose rien d'autre.
 */
export interface AdminPickemResponse {
  source: Source;
  /** Pronostiqueurs du tournoi, base du taux de réponse. */
  predictorCount: number;
  statistics: StatDefinition[];
  stages: { id: string; name: string }[];
  questions: AdminPickemQuestion[];
}

/** Corps de `POST /admin/tournaments/:id/pickem`. */
export interface PickemQuestionInput {
  template: PickemTemplate;
  title: string;
  /** null : tout le tournoi. */
  stageId: string | null;
  /** Statistique (most_picked, best_on_stat, total) ou condition (total, ranking, yes_no). */
  subject: string;
  points: number;
  /** null : clôture au début de la portée (horloge du serveur). */
  closesAt: string | null;
  publish: boolean;
}

export type SyncStatus = "ok" | "syncing" | "error";

/** Tournoi importé de start.gg et sa synchronisation. */
export interface StartggImport {
  tournamentId: string;
  name: string;
  sourceUrl: string;
  syncStatus: SyncStatus;
  lastSyncAt: string | null;
  nextSyncAt: string | null;
  /** Dernière erreur de synchro, en français. */
  error: string | null;
}

/** Réponse de `GET /admin/startgg` : état du connecteur et tournois importés. */
export interface StartggStatusResponse {
  /** false : start.gg ne répond pas (ou n'est pas configuré), le cache reste affiché. */
  available: boolean;
  /** false : aucun jeton start.gg sur ce serveur, recherche et import désactivés (503). */
  configured: boolean;
  checkedAt: string;
  /** Quota de requêtes restant ; null sans jeton. */
  rateLimit: { remaining: number; limit: number; resetsAt: string } | null;
  imports: StartggImport[];
}

/** Résultat de `GET /admin/startgg/search?q=` (nom ou URL collée). */
export interface StartggSearchResult {
  slug: string;
  name: string;
  startsAt: string;
  entrantCount: number;
  url: string;
  alreadyImported: boolean;
}

/** Réponse de `GET /admin/overview`. */
export interface AdminOverview {
  serverTime: string;
  tournaments: AdminTournamentSummary[];
  /** Matchs joués dont le résultat n'est pas encore saisi ou confirmé. */
  awaitingResults: (AdminMatch & { tournamentId: string; tournamentName: string })[];
  openDisputes: Dispute[];
  recentImports: StartggImport[];
}

/*
 * Qualifications entre étapes et seeding (#43). Réglages stockés dans `Stage.settings` de la
 * phase CIBLE (clé `qualification`), validés par l'API ; calculs dans `@lislestart/engine`.
 */

/** Une place d'une poule : « 2e de B » = { group: "B", rank: 2 }. */
export interface GroupRankRef {
  /** Lettre de la poule (« A », « B »…) ; « A » pour une phase à classement unique. */
  group: string;
  /** Place dans la poule, à partir de 1, après départage. */
  rank: number;
}

/** « Les `count` meilleurs `rank`es » parmi toutes les poules (ex. les 2 meilleurs 3es). */
export interface BestOfRank {
  rank: number;
  count: number;
}

/** Qui se qualifie depuis la phase source. */
export type QualificationRule =
  | { kind: "top_per_group"; perGroup: number; bestOfRank?: BestOfRank }
  | { kind: "top_overall"; count: number }
  | { kind: "explicit"; refs: GroupRankRef[]; bestOfRank?: BestOfRank };

/** Place d'un croisement explicite : une place de poule, le n-ième meilleur d'un rang, ou un exempt. */
export type PlacementRef = GroupRankRef | { bestOfRank: number; index: number } | "bye";

/** Comment les qualifiés sont placés dans l'arbre de la phase cible. */
export type PlacementRule =
  /** Classés (rang, statistiques, seed, identifiant) puis seeding standard de l'arbre. */
  | { kind: "seeded" }
  /** Croisement automatique : deux équipes d'une même poule se croisent le plus tard possible. */
  | { kind: "cross_groups" }
  /** Croisement explicite : les matchs du premier tour, dans l'ordre de l'arbre. */
  | { kind: "explicit_pairs"; pairs: [PlacementRef, PlacementRef][] };

/** Décision manuelle d'un administrateur sur une égalité à la limite de qualification. */
export interface QualificationTiebreak {
  /** Les équipes à égalité, de la mieux classée à la moins bien classée selon l'administrateur. */
  teams: string[];
}

/** Réglage de qualification d'une phase cible (`Stage.settings.qualification`). */
export interface StageQualificationSettings {
  sourceStageId: string;
  rule: QualificationRule;
  placement: PlacementRule;
  tiebreaks: QualificationTiebreak[];
}

/** Mode de seeding exposé par l'API (stocké en minuscules dans `Stage.settings.seeding`). */
export type StageSeedingMode = "AUTO" | "MANUAL";

/** Corps de `PUT /stages/:stageId/seeding`. */
export interface StageSeedingInput {
  mode: StageSeedingMode;
  /** Seeding manuel : identifiants des équipes, de la tête de série 1 à la dernière. */
  order?: string[];
  confirmInvalidation?: boolean;
}

/** Avertissement d'une qualification ou d'un placement (jamais bloquant). */
export interface QualificationWarning {
  code:
    | "groups_unequal_size"
    | "same_group_first_round"
    | "same_group_early"
    | "single_group_crossing"
    | "large_group_count"
    | "source_incomplete"
    | "stale"
    | "target_started";
  message: string;
}

/** Origine d'un qualifié : « 1er du groupe A », « meilleur 3e n° 2 ». */
export interface QualifierOrigin {
  group: string;
  rank: number;
  /** Rang parmi les meilleurs d'un rang (1 = le meilleur) ; null sinon. */
  bestOfRankIndex: number | null;
  label: string;
}

export interface QualifiedTeam {
  teamId: string;
  origin: QualifierOrigin;
  /** Tête de série dans la phase cible (1 = la meilleure) ; null tant qu'une égalité bloque. */
  seed: number | null;
}

/** Égalité à la limite de qualification : aucune règle écrite ne départage ces équipes. */
export interface QualificationTie {
  /** Équipes à égalité (ordre des têtes de série, sans valeur de classement). */
  teams: string[];
  /** Nombre de places à attribuer parmi elles. */
  places: number;
  /** Poule concernée ; null pour une comparaison entre poules. */
  group: string | null;
  message: string;
}

export type QualificationStatus = "ready" | "incomplete" | "manual_decision_required";

/** Réponse de `PUT /stages/:stageId/qualification`. */
export interface StageQualificationView {
  stageId: string;
  qualification: StageQualificationSettings;
  seedingMode: StageSeedingMode;
}

/** Une position de l'arbre proposé (de haut en bas) ; `teamId` null = exempt. */
export interface PlacementSlotView {
  position: number;
  teamId: string | null;
  seed: number | null;
  /** « 1er du groupe A », « exempt ». */
  label: string;
}

/** Pourquoi une phase générée est périmée. */
export type StaleReason = "source_results_changed" | "rule_changed" | "placement_changed";

/** Réponse de `GET /stages/:stageId/qualification-preview` (aucune écriture). */
export interface QualificationPreview {
  stageId: string;
  sourceStageId: string;
  status: QualificationStatus;
  sourceComplete: boolean;
  seedingMode: StageSeedingMode;
  qualifiers: QualifiedTeam[];
  /** Arbre proposé (premier tour, de haut en bas) ; null tant qu'une égalité bloque. */
  placement: PlacementSlotView[] | null;
  ties: QualificationTie[];
  warnings: QualificationWarning[];
  /** Erreurs du seeding manuel enregistré (équipes qui ne sont plus qualifiées…). */
  seedingErrors: { field: string; message: string }[];
  generated: boolean;
  generatedAt: string | null;
  stale: boolean;
  staleReasons: StaleReason[];
  /** Matchs de la phase cible déjà commencés (pour l'avertissement « périmé »). */
  startedMatches: number;
}

/** Pronostics touchés par une regénération ou un nouveau seeding (jamais supprimés). */
export interface InvalidatedPredictionCounts {
  bracketPredictions: number;
  matchPredictions: number;
}

/** Réponse de `POST /stages/:stageId/generate` et partie de celle de `PUT /seeding`. */
export interface StageGenerationView {
  stageId: string;
  regenerated: boolean;
  matchCount: number;
  seeds: { teamId: string; seed: number }[];
  invalidated: InvalidatedPredictionCounts;
  warnings: QualificationWarning[];
  /**
   * Planification (#46) : horaires fixés à la main perdus avec les matchs supprimés par la
   * regénération. Absent quand rien n'est perdu (la réponse ne change pas sinon).
   */
  scheduleWarnings?: LostScheduleWarning[];
}

/** Horaire MANUAL d'un match supprimé par une regénération (#46). */
export interface LostScheduleWarning {
  code: "MANUAL_SCHEDULE_LOST";
  round: number;
  number: number;
  /** Horaire perdu (ISO 8601) ; null si seul le poste ou la durée étaient fixés. */
  scheduledAt: string | null;
  message: string;
}

/** Réponse de `PUT /stages/:stageId/seeding`. */
export interface StageSeedingView {
  stageId: string;
  mode: StageSeedingMode;
  order: string[] | null;
  /** Renseigné quand la phase était déjà générée : elle est regénérée dans la même transaction. */
  generation: StageGenerationView | null;
}

export * from "./roster.js";

// ---------------------------------------------------------------------------------------------
// Planification et notifications (#46)
// ---------------------------------------------------------------------------------------------

/** Type d'un poste de jeu en présentiel. */
export type StationKind = "POSTE" | "TABLE" | "TERRAIN" | "AUTRE";

/** Origine de l'horaire d'un match : son tour, ou fixé à la main. */
export type ScheduleSource = "ROUND" | "MANUAL";

/** Conflit de planification renvoyé par l'API (bloquant : `error` ; signalé : `warning`). */
export interface ScheduleConflictView {
  code:
    "STATION_OVERLAP" | "TEAM_OVERLAP" | "BEFORE_FEEDER_END" | "OUTSIDE_TOURNAMENT" | "ROUND_ORDER";
  severity: "error" | "warning";
  matchIds: string[];
  stationId?: string;
  teamId?: string;
  /** Explication en français. */
  message: string;
}

/** Types de notification. Les suivants (#32, #44) s'ajouteront à cette liste. */
export type NotificationType =
  | "MATCH_CALLED"
  | "MATCH_CALL_CANCELLED"
  | "MATCH_RESCHEDULED"
  | "MATCH_RESCHEDULED_DIGEST"
  | "PICKEM_CANCELLED"
  | "PICKEM_RESOLVED";

/** Question Pick'em annulée (donnée manquante ou décision d'un administrateur). */
export interface PickemCancelledPayload {
  questionId: string;
  tournamentId: string;
  title: string;
  reason: string;
}

/** Question Pick'em résolue : points gagnés par ce participant (bonne réponse seulement). */
export interface PickemResolvedPayload {
  questionId: string;
  tournamentId: string;
  title: string;
  points: number;
}

/** Résumé d'un match dans une notification : identifiants et libellés, rien de plus. */
export interface NotificationMatchRef {
  matchId: string;
  tournamentId: string;
  /** Nom de l'adversaire (équipe ou pseudo) ; null s'il n'est pas encore connu. */
  opponent: string | null;
  /** Horaire ISO 8601 (UTC) ; null s'il n'est pas fixé. */
  scheduledAt: string | null;
  /** Horaire formaté dans le fuseau du tournoi, par exemple « sam. 23 janv. à 14:30 ». */
  scheduledLabel: string | null;
  stationName: string | null;
}

export interface MatchCalledPayload extends NotificationMatchRef {
  /** true : rappel (le match était déjà appelé). */
  reminder: boolean;
  callCount: number;
}

export interface MatchRescheduledPayload extends NotificationMatchRef {
  previousScheduledAt: string | null;
  previousScheduledLabel: string | null;
  previousStationName: string | null;
}

export interface MatchRescheduledDigestPayload {
  tournamentId: string;
  /** Nombre total de matchs concernés pour ce destinataire. */
  total: number;
  /** Les 10 premiers, par horaire. */
  matches: MatchRescheduledPayload[];
}

export type NotificationPayload =
  | MatchCalledPayload
  | NotificationMatchRef
  | MatchRescheduledPayload
  | MatchRescheduledDigestPayload
  | PickemCancelledPayload
  | PickemResolvedPayload;

/** Une notification de la boîte de réception (`GET /notifications`). */
export interface NotificationView {
  id: string;
  type: NotificationType;
  /** Titre et texte en français, générés par le serveur. */
  title: string;
  body: string;
  payload: NotificationPayload;
  createdAt: string;
  readAt: string | null;
}

/** Charge utile de l'événement Socket.IO `notification:new`. */
export interface NotificationNewEvent {
  notification: NotificationView;
  unreadCount: number;
}

// --- Import de fichiers CSV/JSON validé ligne par ligne (#47) -----------------------------------

/** Contenu d'un import : participants, seeding d'une phase, résultats d'une phase, tournoi. */
export const IMPORT_KINDS = ["participants", "seeding", "results", "tournament"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export type ImportFileFormat = "csv" | "json";

/** Cycle de vie d'un lot : aperçu, puis validé, annulé, expiré ou annulé après validation. */
export type ImportStatus = "preview" | "committed" | "cancelled" | "expired" | "reverted";

/** Codes stables des problèmes d'un fichier (liste complète : docs/import.md). */
export const IMPORT_ISSUE_CODES = [
  // Fichier
  "file_too_large",
  "unsupported_type",
  "invalid_encoding",
  "empty_file",
  "too_many_rows",
  "too_many_columns",
  // CSV
  "missing_header",
  "duplicate_column",
  "missing_column",
  "unknown_column",
  "personal_data_column",
  "unclosed_quote",
  "invalid_quote",
  "column_count",
  // JSON
  "invalid_json",
  "forbidden_key",
  "too_deep",
  "too_many_keys",
  "unsafe_number",
  "unsupported_version",
  "kind_mismatch",
  "unknown_field",
  // Cellules
  "cell_too_long",
  "invalid_character",
  "required",
  "invalid_value",
  "formula_like",
  // Règles
  "duplicate_name",
  "duplicate_seed",
  "duplicate_external_ref",
  "capacity_exceeded",
  "not_checked_in",
  "duplicate_rank",
  "rank_gap",
  "unknown_team",
  "ambiguous_team",
  "duplicate_team",
  "missing_team",
  "unexpected_team",
  "stage_mismatch",
  "unknown_match",
  "duplicate_match",
  "match_not_ready",
  "match_not_playable",
  "already_played",
  "winner_not_in_match",
  "score_mismatch",
  "invalid_result",
  "invalid_stats",
  "format_unsupported",
  "unknown_game",
  "seeding_refused",
] as const;
export type ImportIssueCode = (typeof IMPORT_ISSUE_CODES)[number];

/**
 * Un problème du fichier. `line` : numéro de ligne PHYSIQUE (CSV, champs multilignes compris) ;
 * `path` : chemin JSON (ex. « participants[12].seed »). `value` : valeur tronquée à 40 caractères,
 * absente quand elle n'aide pas (jamais écrite dans les journaux ni dans l'audit).
 */
export interface ImportIssue {
  severity: "error" | "warning";
  line: number | null;
  path: string | null;
  column: string | null;
  code: ImportIssueCode;
  message: string;
  value?: string;
}

/** Une ligne de l'aperçu : données normalisées, erreurs bloquantes et avertissements. */
export interface ImportRowView {
  line: number | null;
  path: string | null;
  valid: boolean;
  data: Record<string, unknown>;
  errors: ImportIssue[];
  warnings: ImportIssue[];
}

/** Match concerné par un import de résultats. */
export interface ImportMatchEffect {
  matchId: string;
  round: number;
  number: number;
  bracket: BracketSide | null;
  bracketRound: number;
  action: "enter" | "correct" | "forfeit";
}

/** Résumé des effets d'un lot (aperçu) ; complété des identifiants créés à la validation. */
export interface ImportSummary {
  validRows: number;
  errorRows: number;
  warnings: number;
  participants?: {
    create: number;
    checkedIn: number;
    seeded: number;
    capacity: number;
    /** Places occupées après l'import (inscriptions acceptées et équipes importées). */
    occupiedAfter: number;
  };
  seeding?: {
    stageId: string;
    teams: number;
    /** La phase est déjà générée : ses matchs seront regénérés (mécanisme de #43). */
    regenerates: boolean;
    bracketPredictions: number;
  };
  results?: {
    stageId: string;
    entered: number;
    corrected: number;
    forfeits: number;
    matches: ImportMatchEffect[];
    /** Résultats en aval qui seraient remis à zéro (hors matchs du fichier). */
    invalidates: { matchId: string; round: number; number: number; message: string }[];
    /** Pronostics match par match des matchs concernés. */
    predictions: number;
    bracketPredictions: number;
    /** Phases suivantes déjà générées : leurs qualifiés peuvent être périmés. */
    staleStages: string[];
  };
  tournament?: { name: string; stages: number; participants: number };
}

/** Réponse de `POST /tournaments/:id/imports`, `POST /imports` et `GET /imports/:id`. */
export interface ImportBatchView {
  id: string;
  tournamentId: string | null;
  kind: ImportKind;
  format: ImportFileFormat;
  stageId: string | null;
  allowCorrections: boolean;
  status: ImportStatus;
  createdAt: string;
  expiresAt: string;
  committedAt: string | null;
  cancelledAt: string | null;
  revertedAt: string | null;
  fileSha256: string;
  fileSize: number;
  rowCount: number;
  errorCount: number;
  warningCount: number;
  /** Les `maxErrors` premiers problèmes (erreurs puis avertissements) ; total dans les comptes. */
  issues: ImportIssue[];
  issuesTruncated: boolean;
  /** Lignes de l'aperçu ; null quand le lot est terminé (lignes effacées). */
  rows: ImportRowView[] | null;
  summary: ImportSummary;
  /** La validation exige `confirmInvalidation: true` (résultats ou pronostics d'arbre invalidés). */
  requiresConfirmation: boolean;
  canCommit: boolean;
}
