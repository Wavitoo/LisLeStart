# Équipes, capitaine et invitations (#31)

Dans un tournoi **par équipes** (`teamSize` > 1), un joueur crée une équipe et en devient le **capitaine**. Il invite ses coéquipiers par **lien à usage limité**. L'équipe s'inscrit au tournoi comme un joueur solo : mêmes modes, même fenêtre de dates, mêmes places et même liste d'attente qu'en [#30](registrations.md). Les places se comptent **en équipes**.

Code : `apps/api/src/teams/` ; règle de composition partagée : `packages/shared/src/roster.ts`. Routes dans OpenAPI (`/docs`, tag « équipes »).

## Cycle de vie d'une équipe

```mermaid
stateDiagram-v2
  [*] --> Créée : POST /tournaments/{id}/teams (capitaine titulaire)
  Créée --> Pending : mode validation
  Créée --> Accepted : mode open, place libre
  Créée --> Waitlisted : mode open, complet
  Pending --> Accepted : un admin accepte (place libre)
  Pending --> Waitlisted : un admin accepte (complet)
  Waitlisted --> Accepted : place libérée (promotion automatique, même équipe)
  Pending --> Dissoute : refus, dissolution, annulation
  Accepted --> Dissoute : retrait, dissolution, annulation (place donnée à la file)
  Waitlisted --> Dissoute : dissolution, annulation
  Accepted --> Verrouillée : première phase générée ou début du tournoi
  Verrouillée --> [*] : forfaits et remplacements : #45
  Dissoute --> [*]
```

Pendant toute la phase d'inscription (en attente, acceptée ou en liste d'attente), l'équipe recrute et s'organise : invitations, rôles, départs, transfert de capitanat. Une équipe **dissoute** est supprimée (`Team` et ses membres) ; son inscription passe en `cancelled` (dissolution, annulation) ou `rejected` (refus, retrait par un administrateur). Ses liens d'invitation restent connus, sans équipe, et répondent **410**.

## Création et inscription

`POST /tournaments/{id}/teams { name, answers? }` crée **en une transaction** :

1. l'équipe (nom nettoyé, clé normalisée `nameKey`) ;
2. le membre capitaine, **titulaire** ;
3. l'inscription de l'équipe (`Registration` avec `teamId`, `userId` = capitaine), qui passe par le service de #30 : `open` → `accepted` s'il reste une place, sinon `waitlisted` ; `validation` → `pending` ; `closed` ou hors fenêtre (horloge du serveur) → 409.

Les réponses aux **champs personnalisés** du tournoi sont remplies par le capitaine **pour l'équipe** et validées comme en #30.

Règles :

- **Tournoi solo** (`teamSize` = 1 et `maxSubs` = 0) : 409 `solo_tournament`, avec `alternative` qui pointe vers `POST /tournaments/{id}/registrations`.
- **Tournoi importé** : 409 `imported`.
- **Un joueur, une équipe par tournoi** : garanti en base par l'unicité `TeamMember (tournamentId, userId)` → 409 `already_in_team`. Il n'est donc inscrit qu'une fois.
- **Nom unique dans le tournoi**, sans tenir compte des majuscules ni des accents. « Les Écureuils » et « les ECUREUILS » ont la même clé `les ecureuils` : 409 `team_name_taken`. Le nom fait 2 à 40 caractères ; les caractères de contrôle et invisibles sont retirés et les espaces réduits (texte brut).
- **Capitaine refusé** (ligne d'inscription `rejected`) : il ne peut plus créer d'équipe dans ce tournoi (409 `rejected`, comme en #30), mais il peut **rejoindre** une autre équipe par un lien. Le refus vise l'équipe, et l'administrateur peut retirer un membre.
- Après une dissolution ou une annulation, le capitaine peut recréer une équipe : sa ligne d'inscription est réutilisée et repart en fin de file.

`POST /tournaments/{id}/registrations` (#30) sur un tournoi par équipes garde son 409 `team_tournament`, **même code et même message**. Un champ est ajouté :

```json
{
  "statusCode": 409,
  "code": "team_tournament",
  "message": "Ce tournoi se joue par équipe : …",
  "alternative": {
    "action": "create_team",
    "method": "POST",
    "path": "/tournaments/{id}/teams",
    "message": "Crée une équipe (tu en deviens capitaine), ou rejoins-en une par un lien d'invitation."
  }
}
```

### Participants externes importés (#47)

Une équipe importée par fichier (`Team.origin = IMPORT`) n'a ni capitaine, ni membre, ni inscription, ni invitation : c'est un nom affiché et une référence (`externalId`). Les routes de ce document ne s'y appliquent pas ; elle occupe une place, entre dans la génération et son check-in est fait par l'administrateur. Voir [import.md](import.md#participants-externes).

### Lien avec les inscriptions (#30)

- **Places et file** : une inscription par équipe (`Registration.teamId` unique), donc `capacity` compte des équipes. La promotion automatique de #30 s'applique telle quelle. Une inscription qui a déjà un `teamId` passe simplement en `accepted` : **jamais de seconde équipe**.
- **Décisions de l'administrateur** (accepter, refuser, retirer) : routes de #30, inchangées. Refuser ou retirer une équipe la supprime (comme l'équipe solo de #30) et donne sa place à la file.
- **`DELETE /tournaments/{id}/registrations/me`** par le capitaine : équivaut à une dissolution (journalisée `team.disbanded`). Un simple membre n'a pas de ligne d'inscription : il quitte l'équipe avec `DELETE /teams/{id}/members/me`.

## Capitaine et permissions

| Action                                                         | Capitaine | Membre | Administrateur | Autre connecté |
| -------------------------------------------------------------- | :-------: | :----: | :------------: | :------------: |
| Voir l'équipe (membres, rôles, état, statut) `GET /teams/{id}` |    oui    |  oui   |      oui       |      403       |
| Voir les réponses aux champs                                   |    oui    |  non   |      oui       |      non       |
| Renommer, modifier les réponses `PATCH /teams/{id}`            |    oui    |  403   |      oui       |      403       |
| Changer un rôle `PATCH /teams/{id}/members/{userId}`           |    oui    |  403   |      oui       |      403       |
| Retirer un membre `DELETE /teams/{id}/members/{userId}`        |    oui    |  403   |      oui       |      403       |
| Quitter `DELETE /teams/{id}/members/me`                        |  non (1)  |  oui   |       —        |      404       |
| Transférer le capitanat `POST /teams/{id}/captain`             |    oui    |  403   |      oui       |      403       |
| Dissoudre `DELETE /teams/{id}`                                 |    oui    |  403   |      oui       |      403       |
| Créer, lister, révoquer les liens `…/invitations`              |    oui    |  403   |      403       |      403       |

(1) Le capitaine ne peut ni quitter ni être retiré (409 `captain_must_transfer`) : il transfère d'abord le capitanat à un membre, ou dissout l'équipe.

**Transfert de capitanat** : `Team.captainId` **et** `Registration.userId` passent au nouveau capitaine, qui lit et modifie alors les réponses. L'ancien capitaine reste membre et peut partir. Si le nouveau capitaine a une ancienne ligne d'inscription annulée (vide), elle est supprimée. S'il a une ligne refusée : 409 `new_captain_rejected`.

## Invitations par lien

### Sécurité du jeton

- **Génération** : `crypto.randomBytes(32)`, soit 256 bits aléatoires, encodés en base64url (43 caractères).
- **Stockage** : seul `SHA-256(jeton)` est en base (`TeamInvite.tokenHash`, unique). Une fuite de la base ne donne donc aucun lien utilisable. Un sel n'est pas nécessaire : 256 bits ne se devinent pas par dictionnaire, et le lien doit être retrouvé par égalité, via l'index.
- **Une seule fois** : le jeton n'est renvoyé que dans la réponse 201 de `POST /teams/{id}/invitations`, avec `Cache-Control: no-store`. Ensuite, il n'apparaît dans **aucune** réponse (liste, mon équipe), **aucun** message d'erreur, **aucune** entrée d'audit et **aucun** journal. Des tests le vérifient, dont un espion des journaux.
- **Jamais dans l'URL d'une requête à l'API** : l'aperçu et l'acceptation reçoivent `{ token }` dans le **corps** (`POST /invitations/preview`, `POST /invitations/accept`), parce que les journaux d'accès des proxys (Render) enregistrent les chemins.
- **Jeton inconnu ou mal formé** : 404 uniforme (« Lien d'invitation inconnu. »), sans le reprendre.
- **Limitation de débit stricte** : 10 requêtes par minute et par client sur l'aperçu et sur l'acceptation (429 au-delà).

> **Pour le front (Enzo)** : le lien partagé contient le jeton. Il est préférable de le placer **après `#`** (`/invitations#<jeton>`) : le fragment n'est jamais envoyé au serveur web, puis la page l'envoie dans le corps des requêtes ci-dessus. La page d'invitation doit poser une politique de référent stricte (`Referrer-Policy: no-referrer`) pour que le jeton ne parte pas vers un autre site, et ne charger aucune ressource tierce. Le jeton ne doit pas être stocké (ni `localStorage` ni analytics).

### Usage limité, expiration, révocation

| Réglage                 | Valeur                                                                  |
| ----------------------- | ----------------------------------------------------------------------- |
| `role`                  | `starter` (titulaire) ou `substitute` (remplaçant), donné à qui accepte |
| `maxUses`               | 1 à 10 (1 par défaut), et **au plus les places libres du rôle**         |
| `expiresInHours`        | 1 à 168 (72 par défaut)                                                 |
| Liens actifs par équipe | 5 au plus (ni révoqués, ni expirés, ni épuisés)                         |

Ces limites sont dans `apps/api/src/teams/teams.limits.ts`. Plus aucune place pour le rôle donne 409 `no_free_slot` ; `maxUses` au-delà des places libres donne 409 `uses_above_free_slots` ; trop de liens actifs donne 409 `invitation_limit`.

Un lien devient inutilisable (**410**, avec un `code` et un message clair) quand il est :

| `code`                  | Cause                                                                      |
| ----------------------- | -------------------------------------------------------------------------- |
| `invitation_expired`    | `maintenant ≥ expiresAt` (horloge du serveur, borne exacte)                |
| `invitation_revoked`    | révoqué par le capitaine (`DELETE /teams/{id}/invitations/{invitationId}`) |
| `invitation_exhausted`  | `usesCount = maxUses`                                                      |
| `team_disbanded`        | équipe dissoute, refusée ou retirée (`TeamInvite.teamId` passé à null)     |
| `roster_locked`         | composition verrouillée (voir plus bas)                                    |
| `registration_inactive` | inscription de l'équipe ni `pending`, ni `accepted`, ni `waitlisted`       |

L'aperçu public (`POST /invitations/preview`) ne montre que le nom de l'équipe et du tournoi, le rôle proposé, les places libres par rôle, les usages restants et l'expiration. Il ne montre **aucun membre** et aucune donnée personnelle.

### Acceptation atomique

`POST /invitations/accept { token }` (connecté), **en une transaction** :

1. hachage du jeton et lecture du lien (404 s'il est inconnu) ;
2. verrou du tournoi (`SELECT … FOR UPDATE`, le même que les inscriptions de #30), puis de l'équipe ;
3. contrôles 410 (ci-dessus), puis 409 `already_in_team` si le joueur est déjà dans une équipe du tournoi ;
4. **usage consommé par une mise à jour conditionnelle**, en une seule requête :
   `UPDATE "TeamInvite" SET "usesCount" = "usesCount" + 1 WHERE id = $1 AND "teamId" IS NOT NULL AND "revokedAt" IS NULL AND "expiresAt" > $now AND "usesCount" < "maxUses"`. Zéro ligne modifiée donne 410 `invitation_exhausted` ;
5. composition revalidée avec `validateRoster` pour le rôle du lien. Plus de place : 409 `roster_full`, et le **ROLLBACK** rend l'usage ;
6. ajout du membre (unicité en base en dernier recours) et entrée d'audit.

Deux acceptations simultanées pour la dernière place passent l'une après l'autre derrière le verrou : la seconde voit l'équipe pleine (409) ou le lien épuisé (410). Il y a **exactement autant de réussites que de places ou d'usages**. C'est vérifié avec N acceptations lancées en même temps (`test/teams.service.test.ts` et `test/teams.postgres.test.ts`). Filets de sécurité en base : `CHECK (0 ≤ usesCount ≤ maxUses)` et le trigger de composition.

## Règles de taille

La règle est **partagée** entre l'API, le web et le mobile, dans `packages/shared` (seul paquet que les trois importent) :

```ts
validateRoster({ starters, substitutes }, { teamSizeMin, teamSize, maxSubs });
// → { valid, complete, issues: [{ code, message }], starters, substitutes, missingStarters }
```

- `too_many_starters` : titulaires > `teamSize` ;
- `too_many_substitutes` : remplaçants > `maxSubs` (« Ce tournoi n'accepte aucun remplaçant. » si `maxSubs` = 0) ;
- `duplicate_member` : un même joueur à deux places ;
- `complete` = `valid` et au moins `teamSizeMin` titulaires. Une équipe incomplète reste **valide** : c'est un état, pas une erreur.

`rosterSlots` donne les places libres par rôle. Chaque ajout, changement de rôle et acceptation d'invitation passe par `validateRoster` ; un refus donne 409 `roster_full`, avec la liste précise dans `issues`.

**Exemple, 3 contre 3 avec 1 remplaçant** (`teamSizeMin` 2, `teamSize` 3, `maxSubs` 1) :

| Composition                                                           | Valide | Complète | Places libres                                                            |
| --------------------------------------------------------------------- | :----: | :------: | ------------------------------------------------------------------------ |
| capitaine seul                                                        |  oui   |   non    | 2 titulaires, 1 remplaçant                                               |
| capitaine + 1 titulaire                                               |  oui   |   oui    | 1 titulaire, 1 remplaçant                                                |
| 3 titulaires + 1 remplaçant                                           |  oui   |   oui    | aucune                                                                   |
| 3 titulaires, un 4e invité titulaire                                  |  non   |   non    | 409 « Titulaires au maximum : 3 titulaires autorisés, 4 dans l'équipe. » |
| 3 titulaires, 1 titulaire passé remplaçant alors qu'il y en a déjà un |  non   |   non    | 409 « Remplaçants au maximum : 1 remplaçant autorisé, 2 dans l'équipe. » |

**Changer les tailles d'un tournoi (#29)** : il n'existe pas encore de route de mise à jour. La règle est prête dans `checkRosterSettingsChange(équipes, avant, après)` (shared, testée). Réduire `teamSize` ou `maxSubs` sous une composition existante est **bloquant** (`blocked` : 409 à renvoyer avec la liste). Relever `teamSizeMin` est permis, mais rend des équipes complètes incomplètes (`becameIncomplete` : à signaler dans la réponse). À brancher quand la mise à jour d'un tournoi existera.

## Équipe incomplète et génération

La génération de la **première phase** (`POST /stages/{id}/matches/generate`, #35, et `POST /stages/{id}/generate`, #43) :

- ne prend que les équipes dont l'inscription est **acceptée**, plus les équipes sans inscription (importées, jeu de démonstration). Les équipes `pending` ou `waitlisted` n'entrent jamais dans l'arbre ;
- est **refusée** (409 `incomplete_teams`) si une équipe acceptée a moins de `teamSizeMin` titulaires, avec la liste `teams: [{ id, name, starters, required }]`. L'administrateur décide : laisser l'équipe se compléter, la refuser ou la retirer (routes de #30). Rien n'est retiré automatiquement ;
- avec une plage de check-in (#32) : traite d'abord le check-in, refuse (409 `check_in_pending`) tant qu'une échéance court, sauf `confirmExcludeUnchecked: true`, puis ne prend que les équipes **confirmées**. Voir [check-in.md](check-in.md#interaction-avec-la-génération).

## Verrou de composition

Dès que **la première phase a des matchs** ou que **le tournoi a commencé** (`maintenant ≥ startsAt`, horloge du serveur, borne exacte), toute modification est refusée avec 409 `roster_locked`. Cela couvre le nom, les rôles, les ajouts, les départs, les retraits, le transfert, la dissolution, la création et la révocation de liens, la création d'une équipe, et l'annulation de l'inscription d'une équipe par `DELETE …/registrations/me` (qui la dissoudrait). Le message renvoie aux **remplacements en cours de tournoi (#45)**. Les liens répondent 410 `roster_locked`.

La réponse 409 `roster_locked` porte aussi un champ `hint` (`{ action: "swap", method: "POST", path: "/teams/{id}/members/swap" }`) : le message ne change pas.

### Échange titulaire / remplaçant (#45)

`POST /teams/:id/members/swap` `{ starterUserId, substituteUserId }`, par le **capitaine** ou un **administrateur** : le titulaire devient remplaçant et inversement. Seul changement permis **après** le verrou (aussi permis avant), puisque les effectifs ne bougent pas. Refus : 400 si les rôles ne correspondent pas, 404 si un des deux n'est pas membre, 409 `match_in_progress` si l'équipe joue un match en cours ou en litige, 409 `tournament_finished` si toutes les phases sont terminées. Journal : `team.members.swapped` (identifiants et rôles seulement).

## Vie privée : qui voit quoi

| Donnée                                       | Qui la voit                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| Composition (pseudos, rôles, capitaine)      | membres de l'équipe et administrateurs (`GET /teams/{id}`)                          |
| Réponses aux champs personnalisés            | **capitaine et administrateurs seulement**                                          |
| Liste publique `GET /tournaments/{id}/teams` | tout le monde, **tournoi public seulement** : équipes **acceptées**, nom et pseudos |
| Liste complète (statuts, identifiants)       | administrateurs (même route, session reconnue)                                      |
| Aperçu d'une invitation                      | qui a le lien : équipe, tournoi, places, expiration ; **aucun membre**              |
| Liens d'invitation (sans jeton)              | capitaine                                                                           |

Les autres membres ne voient pas les réponses : le capitaine les remplit, et elles peuvent contenir ses propres données (contact…). C'est le principe de minimisation de #30. Tournoi sur invitation : la liste publique répond 404.

## Journal d'audit

Cible `team:<id>` ; `after` porte l'équipe, le tournoi et des identifiants, rôles ou statuts. **Jamais** de jeton, de hachage, de pseudo, de nom d'équipe ni de réponse.

| Action                     | Détail (`after`)                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `team.created`             | `registrationId`, `status`                                                                                         |
| `team.disbanded`           | `registrationId`, `cause` (`disbanded`, `registration.cancelled`, `registration.rejected`, `registration.removed`) |
| `team.member.joined`       | `userId`, `role`, `invitationId`                                                                                   |
| `team.member.left`         | `userId`                                                                                                           |
| `team.member.removed`      | `userId` (acteur : capitaine ou administrateur)                                                                    |
| `team.member.roleChanged`  | `userId`, `from`, `to`                                                                                             |
| `team.captain.transferred` | `from`, `to`                                                                                                       |
| `team.invitation.created`  | `invitationId`, `role`, `maxUses`, `expiresAt`                                                                     |
| `team.invitation.revoked`  | `invitationId`                                                                                                     |

## Routes

| Route                                         | Accès            | Effet                                                               |
| --------------------------------------------- | ---------------- | ------------------------------------------------------------------- |
| `POST /tournaments/:id/teams`                 | connecté         | `{ name, answers? }` → 201 `{ team, registration }`                 |
| `GET /tournaments/:id/teams/me`               | connecté         | `{ team, invitations }` (liens : capitaine, sinon null)             |
| `GET /tournaments/:id/teams`                  | public / admin   | équipes acceptées (public) ou toutes (admin)                        |
| `GET /teams/:id`                              | membre, admin    | détail, état de composition                                         |
| `PATCH /teams/:id`                            | capitaine, admin | `{ name?, answers? }`                                               |
| `DELETE /teams/:id`                           | capitaine, admin | dissolution, 204                                                    |
| `PATCH /teams/:id/members/:userId`            | capitaine, admin | `{ role }`                                                          |
| `DELETE /teams/:id/members/:userId`           | capitaine, admin | retrait, 204                                                        |
| `DELETE /teams/:id/members/me`                | membre           | départ, 204                                                         |
| `POST /teams/:id/captain`                     | capitaine, admin | `{ userId }`                                                        |
| `POST /teams/:id/invitations`                 | capitaine        | `{ role, maxUses?, expiresInHours? }` → 201 avec `token` (une fois) |
| `GET /teams/:id/invitations`                  | capitaine        | liens, sans jeton                                                   |
| `DELETE /teams/:id/invitations/:invitationId` | capitaine        | révocation, 204 (idempotente)                                       |
| `POST /invitations/preview`                   | public           | `{ token }` → aperçu                                                |
| `POST /invitations/accept`                    | connecté         | `{ token }` → équipe rejointe                                       |

Codes 409 : `imported`, `solo_tournament`, `frozen`, `closed`, `not_yet_open`, `ended`, `rejected`, `not_active`, `roster_locked`, `team_name_taken`, `already_in_team`, `already_registered`, `roster_full` (avec `issues`), `captain_must_transfer`, `already_captain`, `new_captain_rejected`, `no_free_slot`, `uses_above_free_slots`, `invitation_limit`. Codes 410 : voir plus haut. Limites de débit : 20 écritures par minute sur les routes d'équipe, 10 par minute sur l'aperçu et l'acceptation, 120 ailleurs.

Exemple :

```http
POST /tournaments/clx…/teams
{ "name": "Les Écureuils Fictifs", "answers": { "niveau": "intermediaire" } }
201 { "team": { "id": "clx…", "captainId": "clx…", "roster": { "complete": false, "missingStarters": 1, … }, … },
      "registration": { "status": "accepted", … } }

POST /teams/clx…/invitations
{ "role": "starter", "maxUses": 2, "expiresInHours": 48 }
201 (Cache-Control: no-store) { "id": "clx…", "token": "<renvoyé une seule fois>", "maxUses": 2, "usesCount": 0, … }

POST /invitations/accept
{ "token": "<jeton du lien>" }
200 { "id": "clx…", "members": [ … ], "roster": { "complete": true, … }, … }
```

## Liens avec les autres issues

- **#30 Inscriptions** : places, file, promotions, champs et décisions réutilisés tels quels (voir plus haut).
- **#32 Check-in** : livré, voir [check-in.md](check-in.md). Seul le capitaine fait le check-in de l'équipe (un simple membre : 403), et l'équipe doit être **complète** (`validateRoster`). Un changement de composition qui la rend incomplète annule son check-in (champ `checkIn.cancelledByRosterChange`, ou en-tête `Seedline-Check-In: cancelled` sur une réponse 204). Après la fermeture, une équipe en attente incomplète est sautée par le remplacement et garde son rang ; devenue complète, elle est promue tout de suite s'il reste une place. Une équipe absente (`no_show`) est gardée avec ses membres.
- **#45 Forfaits et remplacements** : seule façon de changer une composition verrouillée.
- **#29 Tournois** : règle de changement des tailles prête (`checkRosterSettingsChange`), à brancher sur la future route de mise à jour.

Hors périmètre : e-mails et notifications, invitation par recherche de pseudo, logo d'équipe, interfaces web et mobile, import CSV (#47).

## Migration et retour arrière

Migration `20261218120000_teams` (détail dans [data-model.md](data-model.md#migrations)) : enum `TeamMemberRole`, colonnes `Team.captainId` et `Team.nameKey`, colonnes `TeamMember.tournamentId`, `role` et `joinedAt` (suppression de `isCaptain` et `isSub`, jamais utilisés par le code), table `TeamInvite`, contraintes d'unicité, clé étrangère composite, `CHECK` et trigger de composition. Le rattrapage des équipes existantes est fait dans la migration. Le SQL de retour arrière (manuel) est en tête du fichier.
