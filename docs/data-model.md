# Modèle de données

Référence : [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma). Première version (sprint 0), à faire évoluer avec le schéma.

```mermaid
erDiagram
  GAME ||--o{ STAT_DEFINITION : "relève"
  GAME ||--o{ TOURNAMENT : "se joue dans"
  TOURNAMENT ||--o{ STAGE : "se découpe en"
  TOURNAMENT ||--o{ TEAM : "inscrit"
  TOURNAMENT ||--o{ PICKEM_QUESTION : "propose"
  TEAM ||--o{ TEAM_MEMBER : "compte"
  USER ||--o{ TEAM_MEMBER : "joue dans"
  STAGE ||--o{ MATCH : "contient"
  MATCH ||--o{ MATCH_GAME : "se joue en manches"
  MATCH ||--o{ RESULT_EVENT : "historise"
  MATCH ||--o{ PREDICTION : "reçoit"
  USER ||--o{ PREDICTION : "pronostique"
  PICKEM_QUESTION ||--o{ PICKEM_ANSWER : "reçoit"
  USER ||--o{ PICKEM_ANSWER : "répond"
  USER |o--o{ RESULT_EVENT : "enregistre"
  USER |o--o{ AUDIT_LOG : "agit"
  USER ||--o{ FRIEND_GROUP : "crée"
  FRIEND_GROUP ||--o{ FRIEND_GROUP_MEMBER : "réunit"
  USER ||--o{ FRIEND_GROUP_MEMBER : "rejoint"
```

## Dictionnaire des champs

| Entité            | Champ                             | Sens                                                                                                                                |
| ----------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| User              | `role`                            | Enum `Role` : `ADMIN`, `PLAYER`, `SPECTATOR`                                                                                        |
| User              | `titleBadgeId`                    | Titre affiché : identifiant d'un badge obtenu (badges calculés, voir predictions.md)                                                |
| StatDefinition    | `kind`, `choices`                 | Enum `StatKind` : `CHOICE`, `NUMBER`, `PLAYER` ; `choices` liste les valeurs possibles                                              |
| Tournament        | `source`                          | Enum `Source` : `INTERNAL`, `FILE_IMPORT` ou `STARTGG`                                                                              |
| Tournament        | `externalId`                      | Identifiant start.gg d'un tournoi importé                                                                                           |
| Tournament        | `location`                        | Enum `LocationType` : `ONLINE`, `ONSITE`, `MIXED`                                                                                   |
| Tournament        | `teamSize`, `maxSubs`, `capacity` | Taille d'équipe (1 = solo), remplaçants maximum, nombre de places                                                                   |
| Tournament        | `description`, `rules`            | Présentation et règlement (texte libre, optionnels)                                                                                 |
| Tournament        | `readOnly`                        | Vrai pour un import : les résultats viennent de la source                                                                           |
| Stage             | `format`                          | Enum `StageFormat` : élimination simple ou double, poules, suisse, FFA                                                              |
| Stage             | `settings`                        | BO par tour, barème de points, règles de départage, seeding                                                                         |
| Team              | `checkedIn`                       | Équipe présente au check-in                                                                                                         |
| TeamMember        | `isCaptain`, `isSub`              | Capitaine ; remplaçant                                                                                                              |
| Match             | `status`                          | Enum `MatchStatus` : `SCHEDULED`, `CALLED`, `LIVE`, `DISPUTED`, `DONE`, `FORFEIT`                                                   |
| Match             | `startedAt`                       | Début réel, sur l'horloge du serveur : verrouille les pronostics                                                                    |
| Match             | `slots`                           | Participants par emplacement (2 en duel, N en FFA)                                                                                  |
| MatchGame         | `result`, `stats`                 | Résultat de la manche et statistiques relevées (JSON)                                                                               |
| ResultEvent       | `type`                            | Enum `ResultEventType` : `ENTERED`, `DECLARED`, `CONFIRMED`, `CORRECTED`, `IMPORTED`, `SYNCED`                                      |
| ResultEvent       | `source`                          | Origine du résultat (enum `Source`)                                                                                                 |
| ResultEvent       | `payload`                         | Résultat brut ; l'état courant est recalculé à partir de ces événements                                                             |
| ResultEvent       | `actorId`                         | Auteur de l'événement ; vide pour un import ou une synchro automatique                                                              |
| Prediction        | `winner`                          | Vainqueur pronostiqué (identifiant de l'équipe — à confirmer)                                                                       |
| Prediction        | `score`, `points`                 | Score exact pronostiqué (optionnel), au format `2-1` dans l'ordre des emplacements ; points attribués après résolution, vides avant |
| FriendGroup       | `name`, `inviteCode`, `ownerId`   | Groupe d'amis ; code d'invitation unique ; créateur                                                                                 |
| FriendGroupMember | `groupId`, `userId`               | Membre d'un groupe : les membres voient leurs pronostics une fois les matchs verrouillés                                            |
| PickemQuestion    | `template`                        | Enum `PickemTemplate` : `MOST_PICKED`, `BEST_ON_STAT`, `TOTAL`, `RANKING`, `YES_NO`                                                 |
| PickemQuestion    | `status`                          | Enum `PickemStatus` : `OPEN` (défaut), `LOCKED`, `RESOLVED`, `CANCELLED`                                                            |
| PickemQuestion    | `closesAt`, `answer`              | Clôture des réponses ; réponse correcte, renseignée à la résolution                                                                 |
| AuditLog          | `action`                          | `score.corrected`, `dispute.decided`, `pickem.created`, `pickem.resolved`…                                                          |
| AuditLog          | `actorId`                         | Auteur de l'action ; vide pour une action automatique (synchro start.gg)                                                            |
| AuditLog          | `before`, `after`                 | État avant et après la modification                                                                                                 |

## Contraintes et index

- **Unicité** : `Tournament` (source, externalId) pour que l'import soit idempotent ; `Stage` (tournoi, ordre) ; `Match` (étape, tour, numéro) ; `MatchGame` (match, numéro) ; `Prediction` (utilisateur, match) ; `FriendGroup.inviteCode` ; `FriendGroupMember` (groupe, utilisateur) ; `PickemAnswer` (question, utilisateur) ; `StatDefinition` (jeu, clé).
- **Index** sur les clés étrangères les plus utilisées : `Tournament.gameId`, `Team.tournamentId`, `TeamMember.userId`, `Prediction.matchId`, `FriendGroupMember.userId`, `PickemQuestion.tournamentId`, `ResultEvent` (match, date) et (acteur), `AuditLog` (acteur), (cible) et (date).
- **Suppression** : les données d'un tournoi (étapes, équipes, matchs, questions) sont supprimées en cascade avec lui. Un utilisateur ayant des pronostics, réponses ou appartenances d'équipe ne peut pas être supprimé.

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

La validation des valeurs saisies pour une manche (`MatchGame.stats`) contre ces définitions arrive avec l'issue #36. Modifier ou supprimer un jeu ou une statistique n'est pas encore possible.

## Décisions de conception

- Les résultats sont stockés comme `ResultEvent` ; l'état est recalculé depuis cet historique (ADR 0005).
- Le verrouillage des pronostics s'appuie sur `Match.startedAt`, comparé à l'horloge du serveur.
- `AuditLog` est en ajout seul, garanti par un trigger PostgreSQL (`UPDATE`, `DELETE` et `TRUNCATE` refusés) ; supprimer un utilisateur qui a des entrées est refusé (`ON DELETE RESTRICT`). `ResultEvent` est en ajout seul côté application.

## Migrations

- Créer : `pnpm --filter @lislestart/api db:migrate --name <nom>`.
- Données de démo : `pnpm --filter @lislestart/api db:seed`.
- Toujours committer `apps/api/prisma/migrations/`. Ne jamais modifier une migration déjà mergée : en ajouter une nouvelle.

## Prévu

- Inscriptions (statut, check-in, champs personnalisés) : sprint 1.
- Litiges : sprint 2.
- Classements général et par tournoi : sprint 4. Les groupes d'amis (`FriendGroup`, `FriendGroupMember`) se créent et se rejoignent par code d'invitation, avec leur classement privé (voir [web.md](web.md)). Les badges sont calculés, sans table.
