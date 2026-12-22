# Modèle de données

Référence : [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma). Première version (sprint 0), à faire évoluer avec le schéma.

```mermaid
erDiagram
  GAME ||--o{ STAT_DEFINITION : "relève"
  GAME ||--o{ TOURNAMENT : "se joue dans"
  GAME ||--o{ TOURNAMENT_TEMPLATE : "sert de base à"
  TOURNAMENT ||--o{ STAGE : "se découpe en"
  TOURNAMENT ||--o{ TEAM : "inscrit"
  TOURNAMENT ||--o{ PICKEM_QUESTION : "propose"
  TEAM ||--o{ TEAM_MEMBER : "compte"
  USER ||--o{ TEAM_MEMBER : "joue dans"
  USER |o--o{ TEAM : "est capitaine de"
  TEAM |o--o{ TEAM_INVITE : "invite par lien"
  TOURNAMENT ||--o{ TEAM_INVITE : "porte"
  USER |o--o{ TEAM_INVITE : "crée"
  STAGE ||--o{ MATCH : "contient"
  MATCH ||--o{ MATCH_GAME : "se joue en manches"
  MATCH ||--o{ RESULT_EVENT : "historise"
  MATCH ||--o{ PREDICTION : "reçoit"
  USER ||--o{ PREDICTION : "pronostique"
  STAGE ||--o{ BRACKET_PREDICTION : "reçoit"
  USER ||--o{ BRACKET_PREDICTION : "pronostique l'arbre"
  PICKEM_QUESTION ||--o{ PICKEM_ANSWER : "reçoit"
  USER ||--o{ PICKEM_ANSWER : "répond"
  USER |o--o{ RESULT_EVENT : "enregistre"
  USER |o--o{ AUDIT_LOG : "agit"
  USER ||--o{ FRIEND_GROUP : "crée"
  FRIEND_GROUP ||--o{ FRIEND_GROUP_MEMBER : "réunit"
  USER ||--o{ FRIEND_GROUP_MEMBER : "rejoint"
  TOURNAMENT ||--o{ REGISTRATION : "reçoit"
  USER ||--o{ REGISTRATION : "s'inscrit"
  TEAM |o--o| REGISTRATION : "inscrite par"
  USER |o--o{ REGISTRATION : "décide"
  TOURNAMENT ||--o{ REGISTRATION_FIELD : "demande"
  REGISTRATION |o--o| REGISTRATION : "remplace (check-in)"
  TOURNAMENT ||--o{ COMPETITION_EVENT : "trace"
  TEAM ||--o{ COMPETITION_EVENT : "concerne"
  STAGE |o--o{ COMPETITION_EVENT : "portée"
  MATCH |o--o{ COMPETITION_EVENT : "retard"
  MATCH ||--o{ RESULT_DECLARATION : "reçoit"
  TEAM ||--o{ RESULT_DECLARATION : "déclare"
  USER |o--o{ RESULT_DECLARATION : "signe"
  MATCH ||--o{ DISPUTE : "peut être contesté"
  DISPUTE |o--o{ RESULT_DECLARATION : "réunit"
  USER |o--o{ DISPUTE : "ouvre ou tranche"
  RESULT_EVENT |o--o{ DISPUTE : "résultat retenu"
  DISPUTE ||--o{ DISPUTE_STATEMENT : "déclaration écrite"
  DISPUTE ||--o{ DISPUTE_EVIDENCE : "preuve"
  TEAM ||--o{ DISPUTE_EVIDENCE : "joint"
  TOURNAMENT |o--o{ IMPORT_BATCH : "reçoit des fichiers"
  IMPORT_BATCH |o--o{ TEAM : "crée (participants externes)"
  USER |o--o{ IMPORT_BATCH : "envoie"
```

## Dictionnaire des champs

| Entité             | Champ                                                                 | Sens                                                                                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User               | `role`                                                                | Enum `Role` : `ADMIN`, `PLAYER`, `SPECTATOR`                                                                                                                                                                       |
| StatDefinition     | `kind`, `choices`                                                     | Enum `StatKind` : `CHOICE`, `NUMBER`, `PLAYER` ; `choices` liste les valeurs possibles                                                                                                                             |
| Tournament         | `source`                                                              | Enum `Source` : `INTERNAL`, `FILE_IMPORT` ou `STARTGG`                                                                                                                                                             |
| Tournament         | `externalId`                                                          | Identifiant à la source de l'**événement** importé (start.gg : `Event.id`) ; un import = un événement                                                                                                              |
| Tournament         | `sourceSlug`                                                          | Chemin public à la source (`tournament/x/event/y`) : sert à calculer le lien vers la source                                                                                                                        |
| Tournament         | `location`                                                            | Enum `LocationType` : `ONLINE`, `ONSITE`, `MIXED`                                                                                                                                                                  |
| Tournament         | `teamSizeMin`, `teamSize`                                             | Titulaires minimum et taille maximale d'une équipe ; 1 et 1 en solo (`teamSizeMin ≤ teamSize`)                                                                                                                     |
| Tournament         | `maxSubs`, `capacity`                                                 | Remplaçants maximum (0 en solo), nombre de places (équipes ou joueurs)                                                                                                                                             |
| Tournament         | `description`, `rules`                                                | Présentation et règlement (texte libre, optionnels)                                                                                                                                                                |
| Tournament         | `readOnly`                                                            | Vrai pour un import : les résultats viennent de la source                                                                                                                                                          |
| Tournament         | `registrationMode`                                                    | Enum `RegistrationMode` : `OPEN`, `VALIDATION`, `CLOSED` (défaut) ; voir [registrations.md](registrations.md)                                                                                                      |
| Tournament         | `registrationOpensAt`, `registrationClosesAt`                         | Fenêtre d'inscription (ouverture incluse, fermeture exclue) ; null = sans borne                                                                                                                                    |
| Tournament         | `checkInOpensAt`, `checkInClosesAt`                                   | Plage de check-in (#32), ouverture incluse, fermeture exclue, ≤ début ; null = pas de check-in ([check-in.md](check-in.md))                                                                                        |
| Tournament         | `replacementGraceMinutes`                                             | Délai laissé à un remplaçant promu pour son check-in (défaut 10, de 1 à 120)                                                                                                                                       |
| CompetitionEvent   | `type`, `stageId`, `matchId`, `payload`                               | #45, ajout seul : `DISQUALIFIED` (`payload.policy` `keep`/`void`, `stageId` null = tout le tournoi), `REINSTATED`, `LATE` (`matchId`)                                                                              |
| Registration       | `status`                                                              | Enum `RegistrationStatus` : `PENDING`, `ACCEPTED` (prend une place), `WAITLISTED`, `REJECTED`, `CANCELLED`, `NO_SHOW` (absent au check-in, #32)                                                                    |
| Registration       | `teamId`                                                              | Solo : équipe d'un joueur créée à l'acceptation. Équipe (#31) : renseigné dès la demande. Unique                                                                                                                   |
| Registration       | `answers`                                                             | Réponses aux champs personnalisés (clé → valeur) ; auteur et administrateurs seulement, effacées à l'annulation                                                                                                    |
| Registration       | `waitlistedAt`                                                        | Rang dans la liste d'attente : ordre (`waitlistedAt`, `id`)                                                                                                                                                        |
| Registration       | `decidedAt`, `decidedById`, `reason`                                  | Décision d'un administrateur ; motif d'un refus (500 caractères)                                                                                                                                                   |
| Registration       | `checkedInAt`                                                         | Check-in (#32) : heure de confirmation ; null = pas confirmé. Fait foi ; `Team.checkedIn` le recopie                                                                                                               |
| Registration       | `checkInDeadlineAt`                                                   | Échéance personnelle d'un remplaçant promu : min(promotion + délai de grâce, début) ; null = fermeture de la plage                                                                                                 |
| Registration       | `noShowAt`                                                            | Passage en `NO_SHOW` (absent à son échéance, ou exclu avant la génération)                                                                                                                                         |
| Registration       | `replacesRegistrationId`                                              | Inscription absente que celle-ci remplace (unique : une absence n'est remplacée qu'une fois ; `SET NULL`)                                                                                                          |
| RegistrationField  | `key`, `type`                                                         | Clé stable ; enum `RegistrationFieldType` : texte court ou long, nombre, choix unique ou multiples, oui/non, lien                                                                                                  |
| RegistrationField  | `choices`, `min`, `max`                                               | Choix `[{ key, label }]` ; bornes (longueur, valeur ou nombre de cases)                                                                                                                                            |
| RegistrationField  | `order`, `archivedAt`                                                 | Ordre d'affichage ; champ retiré après des inscriptions (ses réponses restent)                                                                                                                                     |
| TournamentTemplate | `name`                                                                | Nom du modèle, unique                                                                                                                                                                                              |
| TournamentTemplate | `config`                                                              | Réglages d'un tournoi sans nom ni dates (lieu, visibilité, équipes, places, textes, étapes)                                                                                                                        |
| Stage              | `format`                                                              | Enum `StageFormat` : élimination simple ou double, poules, suisse, FFA                                                                                                                                             |
| Stage              | `settings`                                                            | BO par tour, barème de points, règles de départage, seeding ; import : `imported`, groupes, classement                                                                                                             |
| Stage              | `externalId`                                                          | Identifiant de la phase à la source (import seulement)                                                                                                                                                             |
| Team               | `checkedIn`                                                           | Équipe présente au check-in : copie de `Registration.checkedInAt` (#32), filtre de la génération                                                                                                                   |
| Team               | `externalId`                                                          | Identifiant de l'inscrit à la source, ou référence `external_ref` d'un fichier (#47) ; une équipe importée n'a **aucun** `TeamMember`                                                                              |
| Team               | `origin`                                                              | Enum `TeamOrigin` : `REGISTRATION` (défaut : inscription, ou import start.gg) ou `IMPORT` (participant externe importé par fichier, #47)                                                                           |
| Team               | `importBatchId`                                                       | Lot d'import qui a créé l'équipe (#47, `SET NULL`) : sert au retour arrière                                                                                                                                        |
| Team               | `sourceRemovedAt`                                                     | Inscrit retiré à la source (synchronisation #57) : renommé « Participant retiré n »                                                                                                                                |
| Team               | `captainId`                                                           | Capitaine (#31), toujours membre ; null pour une équipe importée. Équipe solo : son unique joueur                                                                                                                  |
| Team               | `nameKey`                                                             | Nom normalisé (espaces réduits, minuscules, sans accents), unique par tournoi ; null pour solo et import                                                                                                           |
| TeamMember         | `tournamentId`                                                        | Copie du tournoi de l'équipe (clé étrangère composite) : porte l'unicité « une équipe par joueur et par tournoi »                                                                                                  |
| TeamMember         | `role`, `joinedAt`                                                    | Enum `TeamMemberRole` : `STARTER` (titulaire, défaut), `SUBSTITUTE` (remplaçant) ; date d'arrivée                                                                                                                  |
| TeamInvite         | `tokenHash`                                                           | SHA-256 du jeton d'invitation (le jeton n'est jamais stocké), unique ; voir [teams.md](teams.md)                                                                                                                   |
| TeamInvite         | `teamId`, `tournamentId`                                              | Équipe (null une fois dissoute : le lien répond 410) ; tournoi (suppression en cascade)                                                                                                                            |
| TeamInvite         | `role`, `maxUses`, `usesCount`                                        | Rôle donné ; usages permis et consommés (`0 ≤ usesCount ≤ maxUses`)                                                                                                                                                |
| TeamInvite         | `expiresAt`, `revokedAt`, `createdById`                               | Expiration (horloge du serveur), révocation, capitaine qui l'a créé                                                                                                                                                |
| Match              | `status`                                                              | Enum `MatchStatus` : `SCHEDULED`, `CALLED`, `LIVE`, `DISPUTED`, `DONE`, `FORFEIT`                                                                                                                                  |
| Match              | `scheduledAt`                                                         | Début prévu : verrouille les pronostics s'il est atteint avant le début réel                                                                                                                                       |
| Match              | `startedAt`                                                           | Début réel (`POST /matches/:id/start`), sur l'horloge du serveur : verrouille les pronostics                                                                                                                       |
| Match              | `lockedAt`                                                            | Verrou figé des pronostics (#46) : recopié avant un changement d'horaire si le verrou est atteint ; ne recule jamais                                                                                               |
| Match              | `scheduleSource`, `estimatedDurationMinutes`, `stationId`             | Origine de l'horaire (`ROUND` ou `MANUAL`), durée estimée propre au match, poste (#46)                                                                                                                             |
| Match              | `calledAt`, `callCount`                                               | Dernier appel (heure du serveur) et nombre d'appels (#46)                                                                                                                                                          |
| Match              | `slots`                                                               | Participants par emplacement (2 en duel, N en FFA)                                                                                                                                                                 |
| Match              | `externalId`                                                          | Identifiant du match (set) à la source (import seulement)                                                                                                                                                          |
| Match              | `sourceRemovedAt`                                                     | Set supprimé à la source mais conservé (pronostics ou historique) : fermé aux pronostics, sans résultat                                                                                                            |
| TournamentSync     | `tournamentId`                                                        | Clé et clé étrangère (suppression en cascade avec le tournoi) : une ligne par tournoi synchronisé                                                                                                                  |
| TournamentSync     | `status`                                                              | Enum `SyncStatus` : `INACTIVE`, `RUNNING`, `WAITING_RETRY`, `PAUSED`, `TOKEN_REJECTED`, `FINISHED`                                                                                                                 |
| TournamentSync     | `enabled`, `forceWindow`                                              | Activée par l'admin ; fenêtre ignorée (dates de la source fausses)                                                                                                                                                 |
| TournamentSync     | `intervalSeconds`, `baseIntervalSeconds`, `nextRunAt`                 | Intervalle courant (adaptatif) et de base ; prochaine passe                                                                                                                                                        |
| TournamentSync     | `lastAttemptAt`, `lastSuccessAt`, `lastFullPassAt`, `lastManualRunAt` | Dates des passes                                                                                                                                                                                                   |
| TournamentSync     | `consecutiveFailures`, `circuitOpenedAt`, `lastErrorCode`             | Échecs, disjoncteur, dernier code (liste fermée, jamais un message de la source)                                                                                                                                   |
| TournamentSync     | `cursorUpdatedAfter`                                                  | Curseur des passes légères (sets modifiés depuis)                                                                                                                                                                  |
| TournamentSync     | compteurs, `warnings`                                                 | Requêtes, cache, âge de la copie périmée ; derniers avertissements (sans pseudo)                                                                                                                                   |
| MatchGame          | `result`, `stats`                                                     | Résultat de la manche et statistiques relevées (JSON)                                                                                                                                                              |
| ResultEvent        | `type`                                                                | Enum `ResultEventType` : `ENTERED`, `DECLARED`, `CONFIRMED`, `CORRECTED`, `IMPORTED`, `SYNCED`, `VOIDED`                                                                                                           |
| ResultEvent        | `source`                                                              | Origine du résultat (enum `Source`)                                                                                                                                                                                |
| ResultEvent        | `payload`                                                             | Résultat brut ; l'état courant est recalculé à partir de ces événements                                                                                                                                            |
| ResultEvent        | `payload.importBatchId`                                               | Présent quand le résultat vient d'un import de fichier (#47) : même événement qu'une saisie, avec la référence de son lot                                                                                          |
| ResultEvent        | `actorId`                                                             | Auteur : l'administrateur qui a lancé l'import ; vide pour une synchro automatique (#57)                                                                                                                           |
| ImportBatch        | `kind`, `format`, `status`                                            | Enums `ImportKind` (`PARTICIPANTS`, `SEEDING`, `RESULTS`, `TOURNAMENT`), `ImportFormat` (`CSV`, `JSON`), `ImportStatus` (`PREVIEW`, `COMMITTED`, `CANCELLED`, `EXPIRED`, `REVERTED`) ; voir [import.md](import.md) |
| ImportBatch        | `activeKey`                                                           | Unique, renseignée seulement en aperçu : un seul aperçu actif par tournoi et par type                                                                                                                              |
| ImportBatch        | `rows`                                                                | Lignes **normalisées** de l'aperçu (jamais le fichier brut) ; mises à null à la validation, à l'annulation et à l'expiration                                                                                       |
| ImportBatch        | `stateVersion`                                                        | Empreinte SHA-256 de l'état du tournoi à l'aperçu ; la validation la recalcule (409 `preview_stale` si elle diffère)                                                                                               |
| ImportBatch        | `fileSha256`, `fileSize`, `rowCount`, `errorCount`, `summary`         | Empreinte et taille du fichier, comptes, effets ; `summary.revert` garde ce qu'il faut pour le retour arrière (identifiants seulement)                                                                             |
| ImportBatch        | `expiresAt`                                                           | Fin de l'aperçu (30 min par défaut) ; la tâche planifiée passe le lot à `EXPIRED`                                                                                                                                  |
| Prediction         | `winner`                                                              | Vainqueur pronostiqué : identifiant du participant (joueur ou équipe)                                                                                                                                              |
| Prediction         | `score`, `points`                                                     | Score « A-B » dans l'ordre des emplacements (optionnel) ; points vides tant que non résolu                                                                                                                         |
| Stage              | `predictionMode`                                                      | Enum `PredictionMode` : `MATCH` (défaut), `BRACKET`, `BOTH` ; figé au verrou de la phase (#53)                                                                                                                     |
| BracketPrediction  | `picks`                                                               | Choix de l'arbre complet : liste `{ matchId, winnerTeamId }` (identifiants `Match.id` et `Team.id`)                                                                                                                |
| BracketPrediction  | `points`, `pointsBreakdown`                                           | État dérivé du recalcul : total (vide tant que rien n'est résolu) et détail par choix                                                                                                                              |
| PickemQuestion     | `template`                                                            | Enum `PickemTemplate` : `MOST_PICKED`, `BEST_ON_STAT`, `TOTAL`, `RANKING`, `YES_NO`                                                                                                                                |
| PickemQuestion     | `status`                                                              | Enum `PickemStatus` : `OPEN` (défaut), `LOCKED`, `RESOLVED`, `CANCELLED`                                                                                                                                           |
| PickemQuestion     | `closesAt`, `answer`                                                  | Clôture des réponses ; réponse correcte, renseignée à la résolution                                                                                                                                                |
| AuditLog           | `action`                                                              | `score.entered`, `score.corrected`, `dispute.decided`, `pickem.created`, `pickem.resolved`…                                                                                                                        |
| AuditLog           | `actorId`                                                             | Auteur de l'action ; vide pour une action automatique (synchro start.gg)                                                                                                                                           |
| AuditLog           | `before`, `after`                                                     | État avant et après la modification                                                                                                                                                                                |
| ResultDeclaration  | `status`                                                              | Enum `DeclarationStatus` : `ACTIVE` (une seule par camp et par match, index partiel), `CONFIRMED`, `WITHDRAWN`, `SUPERSEDED`, `ARCHIVED` (#44)                                                                     |
| ResultDeclaration  | `payload`, `disputeId`                                                | Résultat déclaré (`{ kind: "duel", games }`, mêmes règles que #35) ; litige auquel la déclaration est rattachée                                                                                                    |
| Dispute            | `status`, `trigger`                                                   | Enums `DisputeStatus` (`OPEN` : un seul par match, index partiel ; `RESOLVED`, `SUPERSEDED`) et `DisputeTrigger` (`CONFLICT`, `CONTEST`)                                                                           |
| Dispute            | `differences`                                                         | Champs en désaccord (`[{ field, values }]`), calculés par `reconcileDeclarations`                                                                                                                                  |
| Dispute            | `decision`, `decidedTeamId`, `resolutionNote`, `resultEventId`        | Enum `DisputeDecision` (`ACCEPT_DECLARATION`, `SET_RESULT`, `FORFEIT`, `REPLAY`), note obligatoire (jamais journalisée), `ResultEvent` retenu                                                                      |
| DisputeStatement   | `text`                                                                | Déclaration écrite d'un camp (une par camp, 2 000 caractères, nettoyée)                                                                                                                                            |
| DisputeEvidence    | `kind`, `storageKey`, `mime`, `size`, `sha256`, `width`, `height`     | `FILE` : clé UUID du stockage (jamais le nom envoyé), PNG/JPEG/WebP reconnu par les octets, empreinte SHA-256 des octets stockés                                                                                   |
| DisputeEvidence    | `url`, `expiresAt`                                                    | `LINK` : URL `https` jamais suivie ; date de suppression fixée à la clôture du litige (conservation)                                                                                                               |

`Stage.settings` d'une phase suivante porte aussi, depuis les qualifications (#43), trois clés écrites par l'API et jamais recopiées par une duplication ou un modèle : `qualification` (phase source, règle de qualification, placement, décisions sur les égalités ; type `StageQualificationSettings` de `@lislestart/shared`), `seedingOrder` (seeding manuel, avec `seeding: "manual"`) et `generation` (date, empreinte des résultats de la source, têtes de série de la dernière génération). Aucune migration : voir [tournament-formats.md](tournament-formats.md#qualifications-et-seeding).

## Contraintes et index

- **Unicité** : `Tournament` (source, externalId) pour que l'import soit idempotent ; `Stage` (tournoi, externalId), `Team` (tournoi, externalId) et `Match` (étape, externalId) pour retrouver chaque objet importé lors de la synchronisation (#57) ; `Stage` (tournoi, ordre) ; `Match` (étape, tour, numéro) ; `MatchGame` (match, numéro) ; `Prediction` (utilisateur, match) ; `BracketPrediction` (utilisateur, phase) ; `PickemAnswer` (question, utilisateur) ; `StatDefinition` (jeu, clé) ; `TournamentTemplate` (nom) ; `Registration` (tournoi, utilisateur), (équipe) et (`replacesRegistrationId`) ; `RegistrationField` (tournoi, clé) ; `TeamMember` (tournoi, utilisateur) : un joueur dans une seule équipe par tournoi ; `Team` (tournoi, `nameKey`) ; `TeamInvite` (`tokenHash`).
- **Index** sur les clés étrangères les plus utilisées : `Tournament.gameId`, `TournamentTemplate.gameId`, `Team.tournamentId`, `TeamMember.userId`, `Prediction.matchId`, `BracketPrediction.stageId`, `PickemQuestion.tournamentId`, `ResultEvent` (match, date) et (acteur), `AuditLog` (acteur), (cible) et (date), `Registration` (tournoi, statut, date d'attente, id) pour la file, (utilisateur), `RegistrationField` (tournoi, ordre), `Team.captainId`, `TeamInvite` (équipe) et (tournoi), `Tournament.checkInClosesAt` (reprise du check-in).
- **Inscriptions** : `CHECK` sur la fenêtre (ouverture avant fermeture) et sur la file (`WAITLISTED` ⇒ `waitlistedAt` renseigné) ; trigger différé `registration_capacity` (jamais plus d'`ACCEPTED` que `capacity`, filet de sécurité derrière le verrou de l'API).
- **Équipes (#31)** : clé étrangère composite `TeamMember (teamId, tournamentId)` → `Team (id, tournamentId)` (la copie du tournoi ne peut pas diverger) ; `CHECK` sur les usages d'un lien ; trigger différé `team_roster` (jamais plus de `STARTER` que `teamSize` ni de `SUBSTITUTE` que `maxSubs`, filet de sécurité derrière le verrou de l'API). Dissoudre une équipe met `TeamInvite.teamId` à null (`SET NULL`) au lieu de supprimer ses liens.
- **Vérifications en base** (`CHECK`) : `Tournament` a `1 ≤ teamSizeMin ≤ teamSize` et `maxSubs ≥ 0`. Le plafond de 20 joueurs et `capacity ≥ 1` sont validés par l'API seulement, pour ne pas bloquer un import.
- **Suppression** : les données d'un tournoi (étapes, équipes, matchs, manches, `ResultEvent`, pronostics, questions) sont supprimées en cascade avec lui, par la base. C'est ainsi que fonctionne la purge d'un tournoi importé ([guide des connecteurs](connectors/guide.md#vie-privée-et-conservation)) : exception documentée à l'ajout seul de `ResultEvent`, l'audit garde des comptes. Un modèle de tournoi est indépendant des tournois créés à partir de lui ; un jeu utilisé par un tournoi ou un modèle ne peut pas être supprimé. Un utilisateur ayant des pronostics, réponses ou appartenances d'équipe ne peut pas être supprimé.

## Jeux et statistiques

L'administrateur déclare chaque jeu (e-sport, plateau, baby-foot, échecs…) puis les statistiques relevées à chaque manche. Toutes les routes sont réservées aux administrateurs (401 sans session, 403 pour un autre rôle) et documentées dans OpenAPI (`/docs`, tag « jeux ») :

| Route                            | Effet                                                  | Erreurs                                                       |
| -------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------- |
| `GET /games`                     | Jeux triés par nom, statistiques triées par clé        |                                                               |
| `GET /games/:id`                 | Un jeu et ses statistiques                             | 404 jeu introuvable                                           |
| `POST /games`                    | Crée un jeu `{ name }` (1 à 80 caractères)             | 400 nom invalide, 409 nom déjà pris                           |
| `POST /games/:gameId/statistics` | Ajoute une statistique `{ key, label, kind, choices }` | 400 champs invalides, 404 jeu introuvable, 409 clé déjà prise |

Règles (validées par zod, voir `apps/api/src/games/games.schemas.ts`) :

- `key` : clé technique, 2 à 32 caractères, minuscules, chiffres et `_`, commence par une lettre ; **unique par jeu**.
- `label` : libellé affiché, 1 à 80 caractères.
- `kind` et `choices` :

| `kind`   | Valeur relevée à chaque manche        | `choices`                                                |
| -------- | ------------------------------------- | -------------------------------------------------------- |
| `CHOICE` | Une valeur de la liste (carte, perso) | **Au moins 2** valeurs distinctes non vides (50 maximum) |
| `NUMBER` | Un nombre (kills, buts)               | Vide (ou absent)                                         |
| `PLAYER` | Un joueur du match (MVP)              | Vide (ou absent)                                         |

Les champs inconnus sont refusés. Une erreur 400 renvoie une entrée par champ, comme le reste de l'API : `{ "message": "Certains champs sont invalides.", "errors": [{ "field": "choices", "message": "…" }] }`.

Exemple, un baby-foot :

```http
POST /games
{ "name": "Baby-foot" }

POST /games/{gameId}/statistics
{ "key": "buts", "label": "Buts marqués", "kind": "NUMBER" }

POST /games/{gameId}/statistics
{ "key": "mvp", "label": "Meilleur joueur de la manche", "kind": "PLAYER" }

POST /games/{gameId}/statistics
{ "key": "table", "label": "Table", "kind": "CHOICE", "choices": ["Table 1", "Table 2"] }
```

Les valeurs saisies pour une manche (`MatchGame.stats`) sont validées contre ces définitions à la saisie du résultat (issue #35, voir [tournament-formats.md](tournament-formats.md#saisie-des-résultats-élimination-simple-et-double)). Modifier ou supprimer un jeu ou une statistique n'est pas encore possible.

## Tournois internes et modèles

L'administrateur crée un tournoi de zéro, duplique un tournoi existant pour une nouvelle édition ou part d'un **modèle** (réglages sans nom ni dates). Routes réservées aux administrateurs (401 sans session, 403 pour un autre rôle), documentées dans OpenAPI (`/docs`, tag « tournois ») :

| Route                                        | Effet                                                                    | Erreurs                                                |
| -------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------ |
| `POST /tournaments`                          | Crée un tournoi et ses étapes                                            | 400 champs invalides, 404 jeu introuvable              |
| `POST /tournaments/:id/duplicate`            | Nouvelle édition `{ name, startsAt, endsAt }` : mêmes réglages et étapes | 400, 404 tournoi introuvable, 409 réglages hors règles |
| `POST /tournaments/:id/template`             | Enregistre les réglages du tournoi comme modèle `{ name }`               | 400, 404 tournoi introuvable, 409 nom pris ou réglages |
| `GET /tournament-templates`                  | Modèles triés par nom                                                    |                                                        |
| `GET /tournament-templates/:id`              | Un modèle, pour préremplir le formulaire                                 | 404 modèle introuvable                                 |
| `POST /tournament-templates`                 | Crée un modèle : mêmes champs qu'un tournoi, sans `startsAt` ni `endsAt` | 400, 404 jeu introuvable, 409 nom déjà pris            |
| `DELETE /tournament-templates/:id`           | Supprime un modèle (204) ; les tournois créés avec lui restent           | 404 modèle introuvable                                 |
| `POST /tournament-templates/:id/tournaments` | Crée un tournoi depuis le modèle `{ name, startsAt, endsAt }`            | 400, 404 modèle introuvable                            |

Une duplication ne recopie ni les inscrits, ni les matchs, ni les pronostics ; elle reprend le mode d'inscription, la fenêtre (décalée comme les dates) et les champs personnalisés ([registrations.md](registrations.md#duplication-et-modèles-29)). Un tournoi importé (start.gg, fichier) se duplique et sert de modèle comme un tournoi natif : la copie est un tournoi **interne**, modifiable, sans lien avec la source. Ses réglages sont revalidés avec les règles d'un tournoi interne ; s'ils ne les respectent pas (ex. plus de 1 024 places), la réponse est **409** avec une erreur par champ.

Chaque tournoi créé (de zéro, par duplication ou depuis un modèle) est inscrit au journal d'audit, **dans la même transaction** : action `tournament.created`, cible `tournament:<id>`, auteur, et dans `after` l'origine (`from` : `scratch`, `duplicate` avec `tournamentId`, ou `template` avec `templateId`), le nom, le jeu, les dates et les formats d'étape.

Champs d'un tournoi (validés par zod, voir `apps/api/src/tournaments/tournaments.schemas.ts`) :

| Champ             | Règle                                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | 1 à 120 caractères (espaces de début et de fin retirés)                                                                                         |
| `gameId`          | Un jeu existant                                                                                                                                 |
| `startsAt`        | Date ISO 8601 **avec fuseau** (`2027-01-23T09:00:00+01:00`)                                                                                     |
| `endsAt`          | Idem, strictement après `startsAt`                                                                                                              |
| `location`        | `online`, `onsite` ou `mixed`                                                                                                                   |
| `visibility`      | `public` ou `invite` (sur invitation) ; stocké dans `Tournament.isPublic`                                                                       |
| `participantMode` | `solo` ou `team`                                                                                                                                |
| `teamSize`        | `{ min, max }`, obligatoire en équipe : `1 ≤ min ≤ max ≤ 20` et `max ≥ 2`. En solo : absent ou `{ 1, 1 }`                                       |
| `maxSubs`         | Remplaçants, 0 à 10 (0 par défaut) ; refusé en solo                                                                                             |
| `capacity`        | Places (équipes ou joueurs), 2 à 1024                                                                                                           |
| `description`     | Optionnelle, 2 000 caractères maximum ; un texte vide vaut `null`                                                                               |
| `rules`           | Règlement, optionnel, 10 000 caractères maximum                                                                                                 |
| `stages`          | 1 à 5 étapes `{ format, settings }`, dans l'ordre ; réglages par format dans [tournament-formats.md](tournament-formats.md#réglages-dune-étape) |

La réponse renvoie toujours `teamSize` et `maxSubs` (1, 1 et 0 en solo) et les réglages d'étape complétés par leurs valeurs par défaut. En base, le mode se déduit de `Tournament.teamSize` (1 = solo). Un modèle stocke ces mêmes réglages normalisés dans `TournamentTemplate.config` ; ils sont revalidés à la lecture.

Exemple, un tournoi 5v5 en ronde suisse puis élimination :

```http
POST /tournaments
{
  "name": "Coupe d'hiver 5v5",
  "gameId": "{gameId}",
  "startsAt": "2027-01-23T09:00:00+01:00",
  "endsAt": "2027-01-23T19:00:00+01:00",
  "location": "onsite",
  "visibility": "public",
  "participantMode": "team",
  "teamSize": { "min": 5, "max": 5 },
  "maxSubs": 1,
  "capacity": 16,
  "stages": [
    { "format": "swiss", "settings": { "rounds": 4, "qualifiers": 8 } },
    { "format": "single_elimination", "settings": { "bestOf": 3, "finalBestOf": 5 } }
  ]
}

POST /tournaments/{id}/duplicate
{ "name": "Coupe de printemps 5v5", "startsAt": "2027-04-10T09:00:00+02:00", "endsAt": "2027-04-10T19:00:00+02:00" }
```

Modifier un tournoi et consulter les tournois (liste, détail public) arrivent avec les issues suivantes.

## Décisions de conception

- Les résultats sont stockés comme `ResultEvent` ; l'état est recalculé depuis cet historique (ADR 0005).
- Le verrouillage des pronostics s'appuie sur le plus tôt de `Match.startedAt` et `Match.scheduledAt`, comparé à l'horloge du serveur (`getPredictionLock`, voir [predictions.md](predictions.md#verrouillage-des-pronostics-54)).
- `AuditLog` est en ajout seul, garanti par un trigger PostgreSQL (`UPDATE`, `DELETE` et `TRUNCATE` refusés) ; supprimer un utilisateur qui a des entrées est refusé (`ON DELETE RESTRICT`). `ResultEvent` est en ajout seul côté application. `CompetitionEvent` (#45) aussi, avec en plus un trigger qui refuse tout `UPDATE` (les `DELETE` restent possibles pour la cascade d'un tournoi supprimé).
- Import de fichiers (#47) : le fichier brut n'est jamais stocké ; les lignes normalisées vivent dans `ImportBatch.rows` le temps de l'aperçu. Un participant importé est une `Team` `origin = IMPORT`, sans `User`, `TeamMember` ni `Registration`. Un tournoi créé depuis un fichier est `INTERNAL` (modifiable) : la valeur `FILE_IMPORT` de `Source` reste inutilisée. Voir [import.md](import.md).
- Déclarations et litiges (#44) : livrés, voir [results-disputes.md](results-disputes.md). L'état d'un litige vit dans `Dispute`, jamais dans `Match.status` ; un résultat confirmé est un `ResultEvent` `CONFIRMED` (avec `declarationIds`), un résultat tranché un `ENTERED` avec `disputeId`.

## Migrations

- `20261214120000_import_external_ids` (#56) : `Tournament.sourceSlug` et `externalId` sur `Stage`, `Team` et `Match`, toutes facultatives (NULL pour un tournoi interne), avec leurs contraintes d'unicité. Aucune donnée existante n'est modifiée.
- `20261215120000_startgg_sync` (#57) : table `TournamentSync` et enum `SyncStatus` ; valeur `VOIDED` de `ResultEventType` ; `sourceRemovedAt` facultatif sur `Team` et `Match`. Aucune donnée existante n'est modifiée. Voir [connectors/sync.md](connectors/sync.md).

- `20261216120000_bracket_predictions` (#53) : enum `PredictionMode`, colonne `Stage.predictionMode` (NOT NULL, défaut `MATCH` : les phases existantes gardent le comportement actuel), table `BracketPrediction` (unique utilisateur + phase, index sur la phase ; suppression en cascade avec la phase, restreinte côté utilisateur comme `Prediction`). Retour arrière manuel en tête du fichier SQL.

- `20261217120000_registrations` (#30) : enums `RegistrationMode`, `RegistrationStatus`, `RegistrationFieldType` ; colonnes `Tournament.registrationMode` (NOT NULL, défaut `CLOSED` : les tournois existants restent fermés aux inscriptions), `registrationOpensAt`, `registrationClosesAt` ; tables `Registration` (unique tournoi + utilisateur, cascade avec le tournoi et l'utilisateur, `SET NULL` avec l'équipe et l'administrateur) et `RegistrationField` (unique tournoi + clé) ; `CHECK` et trigger de capacité. Aucune donnée existante n'est modifiée. Retour arrière manuel en tête du fichier SQL.

- `20261218120000_teams` (#31) : enum `TeamMemberRole` ; `Team.captainId` (FK `User`, `SET NULL`) et `Team.nameKey` ; `TeamMember.tournamentId` (NOT NULL après rattrapage), `role` (défaut `STARTER`) et `joinedAt` ; suppression de `TeamMember.isCaptain` et `isSub` (jamais utilisés par le code, remplacés par `captainId` et `role`) ; table `TeamInvite` ; unicités `TeamMember (tournamentId, userId)`, `Team (tournamentId, nameKey)`, `Team (id, tournamentId)`, `Registration (teamId)` (remplace l'index simple) ; clé étrangère composite ; `CHECK` et trigger `team_roster`. **Rattrapage** dans la migration : tournoi recopié sur chaque membre ; `role` = `SUBSTITUTE` si `isSub` ; capitaine = membre `isCaptain`, sinon l'unique membre (équipes solo de #30), sinon null (équipes importées) ; `nameKey` reste null pour toutes les équipes existantes (solo ou importées), donc **aucune collision de nom possible**. Un joueur dans deux équipes d'un même tournoi, ou une équipe avec deux inscriptions, fait **échouer** la migration avec un message clair (rien n'est supprimé en silence) ; impossible avec les données de #30. Retour arrière manuel en tête du fichier SQL. Vérifiée sur un PostgreSQL embarqué (PGlite) avec des données d'avant #31.

- `20261219120000_check_in` (#32) : valeur `NO_SHOW` de l'enum `RegistrationStatus` (`ALTER TYPE … ADD VALUE`, jamais utilisée dans la même migration : PostgreSQL l'interdit dans la transaction qui l'ajoute) ; colonnes `Tournament.checkInOpensAt`, `checkInClosesAt` (nulles : aucun tournoi existant n'a de check-in) et `replacementGraceMinutes` (NOT NULL, défaut 10, sans effet sans plage) ; colonnes `Registration.checkedInAt`, `checkInDeadlineAt`, `noShowAt` et `replacesRegistrationId` (unique, FK `Registration`, `SET NULL`) ; index `Tournament.checkInClosesAt`. Aucune donnée existante n'est modifiée. SQL identique à celui que génère Prisma (`prisma migrate diff`). Retour arrière manuel en tête du fichier SQL (avec recréation de l'enum sans `NO_SHOW`, les absents redevenant `CANCELLED`).

- `20261221120000_result_declarations` (#44) : enums `DeclarationStatus`, `DisputeStatus`, `DisputeTrigger`, `DisputeDecision`, `EvidenceKind` ; tables `ResultDeclaration`, `Dispute`, `DisputeStatement`, `DisputeEvidence` (cascade avec le match, l'équipe et le litige ; `SET NULL` côté utilisateur et `ResultEvent`) ; index uniques partiels (une déclaration `ACTIVE` par camp, un litige `OPEN` par match) et `CHECK` (preuve fichier ou lien complète, note obligatoire à la résolution). **Aucune table existante n'est modifiée** (pas de passage de `Match.status` à `DISPUTED`). SQL généré par `prisma migrate diff`, complété des index partiels et `CHECK`. Retour arrière manuel en tête du fichier SQL. Voir [results-disputes.md](results-disputes.md).

- `20261220120000_competition_events` (#45) : enum `CompetitionEventType` (`DISQUALIFIED`, `REINSTATED`, `LATE`) et table `CompetitionEvent` (tournoi, phase facultative, équipe, match facultatif, auteur ; cascade avec le tournoi, la phase, l'équipe et le match, `RESTRICT` côté auteur), index par tournoi et par équipe, trigger `competition_event_no_update`. Aucune donnée existante n'est modifiée : pas d'`ALTER TYPE` sur `MatchStatus` (`FORFEIT` existait déjà). SQL généré par `prisma migrate diff`. Retour arrière manuel en tête du fichier SQL.

- `20261222120000_schedule_notifications` (#46) : enums `ScheduleSource`, `StationKind`, `DevicePlatform` ; colonnes `Match.lockedAt` (verrou figé des pronostics), `scheduleSource`, `estimatedDurationMinutes`, `stationId` (FK `Station`, `SET NULL`), `calledAt`, `callCount` (défaut 0) ; `Tournament.timezone` (NOT NULL, défaut `Europe/Paris`, affichage seulement) ; `Game.defaultMatchDurationMinutes` ; tables `RoundSchedule` (unique phase + tour), `Station` (unique tournoi + `nameKey`), `Notification` (unique utilisateur + `dedupeKey`, index de livraison), `DeviceToken` (jeton unique, cascade avec l'utilisateur). `CHECK` ajoutés à la main (durées > 0, `callCount` ≥ 0, nom de poste non vide, tentatives ≥ 0). Aucune donnée existante n'est réécrite. SQL généré par `prisma migrate diff`. Retour arrière manuel en tête du fichier SQL. Voir [schedule.md](schedule.md) et [notifications.md](notifications.md).

- `20261223120000_import_batches` (#47) : enums `TeamOrigin`, `ImportKind`, `ImportFormat`, `ImportStatus` (`CREATE TYPE` seulement) ; table `ImportBatch` (index unique `activeKey`, index par tournoi, par auteur et par (statut, expiration) ; tournoi et auteur en `SET NULL`) ; colonnes `Team.origin` (NOT NULL, défaut `REGISTRATION`) et `Team.importBatchId` (FK `ImportBatch`, `SET NULL`, indexée). `CHECK` ajoutés à la main (tailles et comptes positifs ou nuls, `activeKey` seulement en aperçu). **Aucune donnée existante n'est réécrite** : toutes les équipes existantes prennent `REGISTRATION`. Retour arrière manuel en tête du fichier SQL. Voir [import.md](import.md).

- Créer : `pnpm --filter @lislestart/api db:migrate --name <nom>`.
- Données de démo : `pnpm --filter @lislestart/api db:seed`.
- Toujours committer `apps/api/prisma/migrations/`. Ne jamais modifier une migration déjà mergée : en ajouter une nouvelle.

## Prévu

- Check-in et remplacement des absents (#32) ; forfaits et remplacements en cours de tournoi (#45). Les inscriptions solo, la liste d'attente et les champs personnalisés (#30) sont livrés : [registrations.md](registrations.md) ; les équipes, le capitaine et les invitations par lien (#31) aussi : [teams.md](teams.md).
- Classements général et par tournoi : sprint 4. Les groupes d'amis (`FriendGroup`, `FriendGroupMember`) se créent et se rejoignent par code d'invitation, avec leur classement privé (voir [web.md](web.md)). Les badges sont calculés, sans table.
