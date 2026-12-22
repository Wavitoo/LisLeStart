# Check-in et remplacement automatique des absents (#32)

Avant le début d'un tournoi interne, chaque inscrit accepté (joueur solo ou capitaine pour son équipe) **confirme sa présence** dans une plage de check-in. À la fermeture, les absents perdent leur place, qui passe à la liste d'attente de [#30](registrations.md), dans l'ordre d'arrivée. Code : [`apps/api/src/check-in/`](../apps/api/src/check-in). Contrat : OpenAPI (`/docs`, tag « check-in »).

Toutes les règles (plage, échéances, composition, permissions) sont vérifiées **côté serveur**, avec l'horloge du serveur (`Clock`, injectée) : une heure envoyée par un client n'est jamais utilisée. Un tournoi **sans plage** n'a ni check-in ni remplacement : rien ne change pour lui (tous les tournois existants avant #32).

## Chronologie

```mermaid
timeline
  title Tournoi de 8 places, début 14:00, plage 12:00 → 13:30, délai de grâce 10 min
  12:00 : Ouverture du check-in (incluse)
        : Les inscrits acceptés confirment leur présence
  13:30 : Fermeture (exclue) et premier traitement
        : Absents → NO_SHOW (place libérée)
        : Équipes complètes de la file promues, échéance personnelle 13:40
        : Équipes incomplètes sautées (elles gardent leur rang)
  13:40 : Remplaçant pas confirmé → NO_SHOW
        : Place au suivant de la file, échéance 13:50
  13:50 : Cascade jusqu'à épuisement de la file
        : Une promotion à 13:55 a pour échéance 14:00 (bornée par le début)
  14:00 : Début du tournoi
        : Remplaçants non confirmés → NO_SHOW, plus aucune promotion
```

Exemple chiffré (8 places ; A à H acceptés ; file : W1 complète, W2 **incomplète**, W3 et W4 complètes) :

| Heure        | Événement                                                    | Résultat                                                           |
| ------------ | ------------------------------------------------------------ | ------------------------------------------------------------------ |
| 12:00–13:30  | A à F font leur check-in                                     | 6 confirmés                                                        |
| 13:30        | Traitement : G et H absents                                  | G, H → `no_show` ; W1 et W3 promues (échéance 13:40), W2 sautée    |
| 13:35        | W1 fait son check-in                                         | 7 confirmés                                                        |
| 13:40:00.000 | W3 tente son check-in : **refusé** (fin exclue) ; traitement | W3 → `no_show` ; W4 promue (échéance 13:50)                        |
| 13:45        | W2 se complète (un joueur rejoint par invitation)            | Reste en file : aucune place libre                                 |
| 13:50        | Traitement : W4 absente                                      | W4 → `no_show` ; W2, complète, promue (échéance min(14:00, 14:00)) |
| 14:00        | Début : W2 n'a pas confirmé                                  | W2 → `no_show` ; aucune promotion ; 7 participants                 |

Liens tracés (`replacesRegistrationId`) : W1 remplace G, W3 remplace H, W4 remplace W3, W2 remplace W4.

## Règles

**Plage** (`Tournament.checkInOpensAt`, `checkInClosesAt`) : ouverte quand `ouverture ≤ maintenant < fermeture`. Même convention que la fenêtre d'inscription de #30 et le verrou des pronostics de #54 : début inclus, fin exclue. Réglage par `PUT /tournaments/:id/check-in-settings` :

- `opensAt < closesAt ≤ startsAt`, fermeture **à venir** (409 `check_in_closes_in_past` sinon) ;
- délai de grâce `graceMinutes` de 1 à 120 minutes (10 par défaut), dans `check-in.limits.ts` ;
- refus 409 pour un tournoi importé (`imported`), une phase générée (`frozen`) ou une plage actuelle **déjà close** (`check_in_settings_locked` : elle a pu être traitée, on ne la rouvre jamais) ;
- le JSON `null` supprime la plage (avant sa fermeture seulement) ;
- la duplication d'un tournoi (#29) copie la plage, décalée comme les dates, et le délai de grâce ;
- il n'existe pas encore de route de mise à jour d'un tournoi : la revalidation `fermeture ≤ début` est prête dans `assertCheckInFitsStart()` (testée), à brancher avec cette route.

**Échéance** d'une inscription acceptée : `checkInDeadlineAt` si c'est un remplaçant promu, sinon la fermeture de la plage. Check-in possible si `maintenant < échéance` (et `maintenant ≥ ouverture` pour un inscrit d'origine). **Absent** : accepté, sans check-in, `maintenant ≥ échéance`.

**Éligibilité** au check-in (`POST /tournaments/:id/check-in`, dans cet ordre) :

| Condition                                          | Sinon                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Tournoi interne avec une plage                     | 409 `imported` ou `check_in_not_configured`                                          |
| Je suis inscrit (solo) ou dans une équipe inscrite | 404                                                                                  |
| Solo, ou **capitaine** de l'équipe                 | 403 (un simple membre ne fait pas le check-in de l'équipe)                           |
| Inscription `accepted`                             | 409 `not_accepted` avec `status` et un message par statut ; `no_show` pour un absent |
| Matchs pas générés                                 | 409 `frozen`                                                                         |
| Plage ouverte, ou échéance personnelle à venir     | 409 `check_in_not_open` (avec `opensAt`) ou `check_in_closed` (avec `deadline`)      |
| Équipe **complète** (`validateRoster` de #31)      | 409 `roster_incomplete` avec `missingStarters` et `issues`                           |

Le check-in est **idempotent** (un second appel renvoie l'état, sans nouvelle entrée d'audit). `DELETE /tournaments/:id/check-in` l'annule tant que l'échéance n'est pas atteinte (204, idempotent).

**Composition** : un départ, un retrait ou un changement de rôle (#31) qui rend une équipe confirmée **incomplète** annule son check-in dans la même transaction (audit `registration.checkInCancelled`, `cause: "roster_changed"`). La réponse le signale : champ `checkIn.cancelledByRosterChange` de la vue d'équipe (`PATCH …/members/:userId`), en-tête `Seedline-Check-In: cancelled` sur les réponses 204 (`DELETE …/members/me`, `DELETE …/members/:userId`). Le champ `checkIn` de la vue d'équipe n'existe que pour un tournoi avec plage.

## Remplacement et cascade

Le traitement est **une seule fonction** (`CheckInService.processIn`), dans **une** transaction qui prend d'abord le verrou du tournoi (`SELECT … FOR UPDATE`, le même que #30 et #31), puis lit l'heure :

1. chaque `accepted` sans check-in dont l'échéance est atteinte passe en `no_show` (`noShowAt`) ; la ligne, l'équipe et ses membres sont **conservés** (historique, lien de remplacement) ;
2. places libres = `capacity − accepted` ;
3. entre la fermeture et le début seulement : la file est parcourue dans l'ordre d'arrivée (`waitlistedAt`, puis identifiant) ; chaque équipe **complète** est promue tant qu'il reste une place ; une équipe incomplète est **sautée** et garde son rang ;
4. chaque promue reçoit l'échéance `min(maintenant + délai de grâce, startsAt)` et le lien vers la plus ancienne absence pas encore remplacée (`replacesRegistrationId`, ordre `noShowAt`, identifiant) ;
5. à partir de `startsAt`, plus aucune promotion ; les remplaçants non confirmés deviennent `no_show` à leur échéance (toujours ≤ `startsAt`).

La **cascade** ne boucle pas dans une passe : un remplaçant a une échéance future ; la passe suivante (tâche planifiée à cette échéance, génération ou administrateur) le trouve absent, et la place passe à la suivante.

**Une seule promotion** : les promotions passent par `RegistrationsService.promoteReplacements`, qui utilise le même `place()` que la promotion de #30. Pour un tournoi avec plage, la promotion de #30 suit la même règle selon l'heure :

| Moment             | Place libérée (annulation, refus, retrait, hausse des places, nouvelle inscription) |
| ------------------ | ----------------------------------------------------------------------------------- |
| Avant la fermeture | Promotion de #30 inchangée (le promu devient un inscrit d'origine)                  |
| Fermeture → début  | Promotion de remplacement : équipe complète, échéance personnelle                   |
| À partir du début  | Aucune promotion                                                                    |

Une équipe en attente qui **devient complète** après la fermeture (invitation acceptée, changement de rôle) est promue tout de suite s'il reste une place.

**Idempotence** : relancer le traitement à la même heure ne change rien. Seules les lignes encore dans l'état de départ sont touchées (accepté, sans check-in, échu ; place réellement libre), et l'index unique sur `replacesRegistrationId` empêche une absence d'être remplacée deux fois. Deux traitements simultanés passent l'un après l'autre derrière le verrou : le second ne trouve plus rien à faire. Un check-in et un traitement à l'instant exact de l'échéance : le check-in est refusé, quel que soit l'ordre (fin exclue, heure lue après le verrou).

**Places en nombre suffisant** (`capacity` ≥ inscrits ; il n'y a pas de capacité illimitée) : personne n'est promu, mais les absents sont exclus quand même.

## Déclencheurs

1. **Tâche planifiée** : le planificateur de #57 (`SyncScheduler`, BullMQ sur sa propre file `seedline-checkin`, ou en mémoire quand Redis est désactivé). Une tâche par tournoi, qui ne porte que son identifiant : première passe à la fermeture, puis à chaque échéance suivante (avec une passe de secours toutes les minutes) ; plus de tâche quand plus rien n'est attendu.
2. **Reprise au démarrage** de l'API (et à la reconnexion de Redis) : chaque tournoi interne non généré avec une plage, dont le début est à venir ou qui a encore un accepté sans check-in, reçoit une passe immédiate qui le replanifie.
3. **Avant la génération** de la première phase (#35 et #43) : traitement opportuniste. Si Redis est indisponible, la cohérence reste garantie.
4. **Administrateur** : `POST /tournaments/:id/check-in/process` (idempotent, renvoie les comptes).

## Interaction avec la génération

Pour un tournoi avec plage, `POST /stages/:id/matches/generate` (#35) et `POST /stages/:id/generate` (#43) commencent, **avant** leur transaction (verrou du tournoi puis de l'étape, jamais l'inverse : pas d'interblocage), par :

1. le traitement ;
2. un contrôle : tant qu'une inscription acceptée sans check-in a une échéance **à venir** (remplaçant promu, ou inscrit d'origine avant la fermeture), refus 409 `check_in_pending` avec `pending: [{ registrationId, teamId, deadline, isReplacement }]` (sans pseudo) ;
3. sauf confirmation explicite `confirmExcludeUnchecked: true` (corps des deux routes) : ces inscriptions passent en `no_show`, **sans promotion** (audit `registration.noShow`, `cause: "excluded_before_generation"`, acteur = l'administrateur).

La génération ne prend ensuite que les équipes **acceptées et confirmées** (`Team.checkedIn`), et le garde-fou des équipes incomplètes de #31 reste en place. Si la génération échoue après une exclusion confirmée, les `no_show` restent (l'administrateur les a confirmés).

## Administration

- `GET /tournaments/:id/check-in/report` : état de chaque inscription acceptée ou absente (`confirmed`, `awaiting`, `pending_replacement` avec son échéance, `absent` pas encore traité, `no_show`, `replaced` avec `replacedBy`), membres (pseudos), composition complète ou non. **Seule** vue du check-in avec des pseudos, réservée aux administrateurs.
- `POST /tournaments/:id/teams/:teamId/check-in` : check-in au nom d'une équipe (complète), avant la génération, même échéance passée ; une équipe `no_show` est remise en `accepted` et confirmée **seulement s'il reste une place** (sinon 409 `no_free_place`). Audit `registration.reinstated` et `registration.checkedIn` (`onBehalf`).
- **Équipes importées par fichier** (#47, sans inscription) : la même route `POST /tournaments/:id/teams/:teamId/check-in` les confirme (sans contrôle de composition, audit `team.checkedIn`), et `DELETE /tournaments/:id/teams/:teamId/check-in` annule leur check-in (équipes importées seulement, sinon 409 `not_imported_team` ; audit `team.checkInCancelled`). Le rapport les liste avec `registrationId: null` et `origin: "import"`. Elles n'ont pas d'échéance et ne sont jamais remplacées automatiquement ; tant qu'une d'elles n'est pas confirmée, la génération répond 409 `check_in_pending` (`registrationId` et `deadline` à null), sauf `confirmExcludeUnchecked`. Voir [import.md](import.md#participants-externes).
- Une inscription `no_show` ne peut ni se réinscrire, ni créer une équipe (409 `no_show`) ; `POST …/registrations/:rid/accept` la refuse aussi et renvoie vers la route ci-dessus.

## Ce que le front doit afficher (pas de notification)

Les promotions et échéances ne sont **notifiées** à personne dans cette issue. `GET /tournaments/:id/check-in/me` donne de quoi les afficher :

- `state` de la plage et `window` ;
- `status` de mon inscription, `checkedIn`, `deadline` (**mon échéance**, à afficher avec un compte à rebours pour un remplaçant), `isReplacement` ;
- `canCheckIn`, `canCancel`, `isCaptain` (un simple membre voit l'état de son équipe, sans bouton) ;
- `blockers` : ce qui empêche le check-in, dans l'ordre (`not_yet_open`, `deadline_passed`, `roster_incomplete` avec les titulaires manquants, `not_accepted`, `no_show`, `not_captain`, `frozen`).

Vue publique (`GET /tournaments/:id/check-in`) : état, fenêtre, `expected`, `checkedIn`, `pendingReplacements`, `noShow`, **sans aucun nom**.

## Journal d'audit

Cible `tournament:<id>` ; identifiants, statuts, dates et comptes seulement, **jamais de pseudo**. Acteur nul pour le traitement automatique.

| Action                                | Acteur          | Contenu de `after`                                                      |
| ------------------------------------- | --------------- | ----------------------------------------------------------------------- |
| `tournament.checkin.settings.changed` | admin           | `before` / `after` : plage et délai de grâce                            |
| `registration.checkedIn`              | joueur ou admin | `registrationId`, `userId`, `teamId`, `checkedInAt`, `onBehalf` (admin) |
| `registration.checkInCancelled`       | joueur          | `teamId`, `cause` (`self` ou `roster_changed`)                          |
| `registration.noShow`                 | nul ou admin    | `teamId`, `deadline`, `isReplacement`, `cause`                          |
| `registration.replaced`               | nul             | `replacesRegistrationId`, `checkInDeadlineAt`                           |
| `registration.reinstated`             | admin           | `teamId`, `status`                                                      |
| `tournament.checkin.processed`        | nul ou admin    | `noShow`, `promoted`, `skippedIncomplete`, `freePlaces`, `nextDeadline` |

Une passe sans effet n'écrit rien (la tâche périodique ne remplit pas le journal).

## Routes

| Route                                            | Accès             | Effet                                                   |
| ------------------------------------------------ | ----------------- | ------------------------------------------------------- |
| `PUT /tournaments/:id/check-in-settings`         | admin             | `{ opensAt, closesAt, graceMinutes? }` ou `null` → état |
| `GET /tournaments/:id/check-in`                  | public            | État, fenêtre, compteurs (sans nom)                     |
| `GET /tournaments/:id/check-in/me`               | connecté          | Mon état, mon échéance, mes blocages                    |
| `POST /tournaments/:id/check-in`                 | solo ou capitaine | Check-in (200, idempotent)                              |
| `DELETE /tournaments/:id/check-in`               | solo ou capitaine | Annulation (204, idempotente)                           |
| `GET /tournaments/:id/check-in/report`           | admin             | Rapport par équipe (pseudos)                            |
| `POST /tournaments/:id/check-in/process`         | admin             | Traitement immédiat (comptes)                           |
| `POST /tournaments/:id/teams/:teamId/check-in`   | admin             | Check-in au nom d'une équipe, remise d'un absent        |
| `DELETE /tournaments/:id/teams/:teamId/check-in` | admin             | Annule le check-in d'une équipe importée (#47)          |

Limite de débit : 10 requêtes par minute sur `POST` et `DELETE …/check-in` (`CHECK_IN_THROTTLE`), 120 ailleurs.

```http
PUT /tournaments/clx…/check-in-settings
{ "opensAt": "2027-01-23T08:00:00+01:00", "closesAt": "2027-01-23T09:30:00+01:00", "graceMinutes": 10 }

POST /tournaments/clx…/check-in
200 { "status": "accepted", "checkedIn": true, "deadline": "2027-01-23T08:30:00.000Z", … }

POST /stages/clx…/matches/generate
409 { "code": "check_in_pending", "pending": [{ "registrationId": "clx…", "teamId": "clx…", "deadline": "…", "isReplacement": true }] }
```

## Tests

- `src/check-in/check-in.rules.test.ts` : règles pures (bornes exactes, échéances, réglage).
- `test/check-in.service.test.ts` : critère 3 en temps virtuel (horloge et planificateur en mémoire, aucune attente réelle) : plage, éligibilité, remplacement, équipes incomplètes, cascade, début du tournoi, mode validation, historique, idempotence, concurrence, reprise, Redis indisponible, génération, vie privée.
- `test/check-in.e2e.test.ts` : routes HTTP, 401/403/429, en-tête de composition, génération #35 et #43, OpenAPI.
- `test/check-in.postgres.test.ts` : vrai PostgreSQL local (sauté sans `TEST_DATABASE_URL`) : traitements simultanés, check-in à l'échéance, index unique, filtre de génération, reprise.

## Limites et suites

- **Notifications** (promotion, échéance proche) : issue ultérieure ; le journal d'audit et `GET …/check-in/me` suffisent à les construire.
- **Forfaits et remplacements en cours de tournoi** : #45. Après la génération, le check-in est figé.
- Un membre d'une équipe `no_show` reste lié à cette équipe : il ne peut pas rejoindre une autre équipe du tournoi.
- Pas de capacité illimitée dans le modèle (2 à 1 024 places).

## Migration et retour arrière

Migration `20261219120000_check_in` : valeur `NO_SHOW` de l'enum `RegistrationStatus` (jamais utilisée dans la migration elle-même : PostgreSQL interdit d'utiliser une valeur ajoutée dans la transaction qui l'ajoute) ; colonnes `Tournament.checkInOpensAt`, `checkInClosesAt` (nulles : aucun tournoi existant n'a de check-in) et `replacementGraceMinutes` (défaut 10) ; colonnes `Registration.checkedInAt`, `checkInDeadlineAt`, `noShowAt`, `replacesRegistrationId` (index unique, clé étrangère `SET NULL`) ; index `Tournament.checkInClosesAt` (reprise). Aucune donnée existante n'est modifiée. `Team.checkedIn` reste et recopie `Registration.checkedInAt` dans la même transaction (filtre de génération, compatibilité). Le SQL de retour arrière (manuel, avec recréation de l'enum) est en tête du fichier.
