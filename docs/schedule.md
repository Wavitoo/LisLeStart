# Planification, postes et appel des matchs (#46)

L'administrateur d'un **tournoi interne** fixe la date et l'heure des matchs (par tour ou match par match) avec une durée estimée, rattache les matchs à un **poste, une table ou un terrain** en présentiel, puis **appelle** les matchs. Les joueurs concernés sont notifiés quand un match est appelé et quand son horaire ou son poste change ([notifications.md](notifications.md)).

Code : [`packages/engine/src/schedule.ts`](../packages/engine/src/schedule.ts) (règles pures), [`apps/api/src/schedule/`](../apps/api/src/schedule). Contrat : OpenAPI (`/docs`, tag « planification »).

Toutes les règles (permissions, passé, conflits, verrou des pronostics, délai de rappel) sont vérifiées **côté serveur** avec l'horloge du serveur (`Clock`, injectée). L'heure d'un client n'est jamais utilisée. Un tournoi **importé** (start.gg) est en lecture seule : toute écriture renvoie 409 `imported`.

## Hiérarchie des horaires et des durées

Un match prend son horaire **du match** s'il a été fixé à la main (`scheduleSource = MANUAL`), sinon **de son tour** (`ROUND`), sinon il n'a pas d'horaire. La durée estimée suit une hiérarchie plus longue :

```text
horaire : match (MANUAL) > tour (RoundSchedule) > aucun
durée   : match > tour > phase (settings.matchDurationMinutes) > jeu (defaultMatchDurationMinutes) > 30 min
```

- `PUT /stages/{stageId}/schedule/rounds` fixe l'horaire d'un ou plusieurs tours (les tours non cités ne changent pas). L'horaire est **recopié** dans `Match.scheduledAt` des matchs du tour qui ne sont ni `MANUAL`, ni démarrés, ni terminés. `Match.scheduledAt` reste donc la seule colonne lue par le verrou des pronostics et par les clients existants.
- `PATCH /matches/{id}/schedule` fixe l'horaire (`MANUAL`), la durée et le poste d'un match. Champ absent : inchangé ; `null` : retiré (un horaire retiré redevient celui du tour).
- Une **regénération** de la phase (#35, #43) réapplique l'horaire des tours aux matchs recréés. Un match `MANUAL` supprimé par la regénération est signalé dans la réponse : `scheduleWarnings: [{ code: "MANUAL_SCHEDULE_LOST", round, number, scheduledAt, message }]` (champ absent s'il n'y en a pas, la réponse de #43 est inchangée).
- `POST /stages/{stageId}/schedule/shift` décale de `minutes` (±1440) les horaires des tours à partir de `fromRound` et ceux des matchs non démarrés de ces tours, `MANUAL` compris. Refusé (400) si un horaire passerait dans le passé ; rien n'est écrit.
- `PUT /stages/{stageId}/schedule/matches` : plusieurs changements de match en une transaction (256 au plus).

Bornes : durée 5 à 720 minutes (entier) ; un horaire **dans le passé** (heure du serveur) est refusé, à la milliseconde. Un match démarré, terminé ou gagné d'office ne se replanifie pas (409 `match_started`, `match_finished`).

### Fuseau horaire

Les horaires sont stockés et échangés en **UTC** (ISO 8601). Chaque tournoi a un fuseau IANA (`Tournament.timezone`, défaut `Europe/Paris`, facultatif à la création : le front peut proposer celui du navigateur). Il sert **seulement à l'affichage** : libellés (« sam. 23 janv. à 14:30 »), regroupement par jour du planning, textes des notifications. Les verrous et les comparaisons restent en UTC.

## Conflits

Le moteur (`detectScheduleConflicts`) compare des créneaux **semi-ouverts** `[début, début + durée[` : un match qui finit à 11:00 et un autre qui commence à 11:00 ne se chevauchent pas.

| Code                 | Gravité       | Cas                                                               |
| -------------------- | ------------- | ----------------------------------------------------------------- |
| `STATION_OVERLAP`    | erreur        | Deux matchs sur le même poste en même temps (toutes phases)       |
| `TEAM_OVERLAP`       | erreur        | Une équipe connue dans deux matchs en même temps                  |
| `BEFORE_FEEDER_END`  | avertissement | Un match commence avant la fin estimée d'un match qui l'alimente  |
| `ROUND_ORDER`        | avertissement | Un tour commence avant le tour précédent (même partie de l'arbre) |
| `OUTSIDE_TOURNAMENT` | avertissement | Hors des dates du tournoi                                         |

Une écriture qui crée une **erreur** est refusée (409 `schedule_conflicts`, liste dans `details.conflicts`) tant que `confirmConflicts: true` n'est pas fourni ; l'audit garde alors `confirmedConflicts: true`. Les avertissements sont seulement renvoyés. `POST /stages/{stageId}/schedule/preview` applique des changements **en mémoire** et renvoie conflits et horaires effectifs, sans rien écrire.

## Postes, tables et terrains

`/tournaments/{id}/stations` (CRUD, administrateurs) : nom (unique par tournoi sans tenir compte de la casse ni des accents), type (`POSTE`, `TABLE`, `TERRAIN`, `AUTRE`), note, actif, ordre. 100 postes au plus. Réservé aux tournois **en présentiel ou hybrides** (409 `online`).

- Un poste **désactivé** garde ses matchs mais ne s'affecte plus (409 `station_inactive`) et sort des suggestions.
- Un poste rattaché à un match non terminé ne se supprime pas (409 `station_in_use`, avec les matchs) ; une fois supprimé, les matchs terminés perdent la référence (`SET NULL`).
- `GET /stages/{stageId}/schedule/station-suggestion` propose, **sans rien écrire**, une affectation déterministe : matchs par horaire, premier poste actif libre (créneaux des autres phases compris). Les matchs non placés sont listés (`NO_SCHEDULE`, `NO_FREE_STATION`). On l'applique avec `PUT …/schedule/matches`.
- L'ancien réglage texte `settings.stations` d'une phase (#35) reste accepté, mais n'est pas utilisé par la planification.

## Appel d'un match

`POST /matches/{id}/call` (facultatif : `stationId`) passe le match au statut `called`, enregistre l'heure d'appel (serveur) et incrémente `callCount`. Tous les membres des deux équipes (titulaires **et** remplaçants) reçoivent `MATCH_CALLED`. Un **rappel** est permis 5 minutes après l'appel précédent (429 `recall_too_soon` avant). `DELETE /matches/{id}/call` revient à `scheduled` et notifie `MATCH_CALL_CANCELLED`.

L'appel **ne démarre pas** le match et ne ferme rien : le début réel reste `POST /matches/{id}/start` (#54), qui accepte un match appelé. Refusé si un camp est inconnu (409 `participants_unknown`), si le match a commencé ou est terminé.

## Lectures

- `GET /tournaments/{id}/schedule` (public pour un tournoi public ; privé : administrateurs, sinon 404) : matchs par **jour** (fuseau du tournoi) puis par tour, horaire UTC et libellé local, durée, fin estimée, poste, état « appelé » ; matchs sans horaire à part (`unscheduled`). Filtres `teamId`, `stationId`, `day` (`AAAA-MM-JJ`). `serverTime` permet au client d'afficher un compte à rebours juste.
- `GET /tournaments/{id}/schedule/me` : matchs non terminés des équipes dont je suis membre.
- `GET /stages/{stageId}/schedule/rounds` (administrateurs) : horaires par tour.
- Temps réel : `schedule:updated` (salle du tournoi) après chaque écriture ; le client recharge par HTTP ([realtime.md](realtime.md)).

## Verrou des pronostics

Invariant : **un changement d'horaire ne rouvre jamais un pronostic verrouillé.** Détail et exemples dans [predictions.md](predictions.md#planification-et-verrou-46).

## Concurrence et atomicité

Chaque écriture prend, dans une transaction, le verrou du tournoi puis celui de ses phases (triées par identifiant) avant de lire les matchs : deux administrateurs ne peuvent pas créer un conflit de poste en écrivant en même temps. Horaires, audit et notifications (outbox) sont écrits **dans la même transaction** : tout ou rien. La mise à jour d'un match est conditionnelle à son statut lu (409 `concurrent_write` si un lancement ou un résultat est passé entre-temps).

## Audit

`schedule.round.changed`, `schedule.match.changed`, `schedule.shifted`, `station.created`, `station.updated`, `station.deleted`, `match.called`, `match.call.cancelled`. Acteur, cible, avant et après (horaires, durées, identifiants de poste, nombre d'appels) ; **aucun nom** de poste, d'équipe ou de joueur, aucun texte libre.

## Limites et suites

- Pas d'optimisation automatique du planning (hors périmètre) : la suggestion de postes est gloutonne.
- Le check-in (#32) et les litiges (#44) ne notifient pas encore : ticket de suite (le socle `NotificationsService.notify` est prêt).
- Tournois importés exclus : leurs horaires viennent de la source.
- Test sur un vrai PostgreSQL (verrous, contraintes de la migration) : à ajouter avec le service PostgreSQL de la CI ; la migration n'a été vérifiée que par `prisma migrate diff`.

Tests : `packages/engine/src/schedule.test.ts`, `prediction-lock-frozen.test.ts`, `apps/api/test/schedule.e2e.test.ts`, `notifications.e2e.test.ts`.
