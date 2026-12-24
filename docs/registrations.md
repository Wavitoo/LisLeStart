# Inscriptions (#30)

Inscription d'un joueur **en solo** à un tournoi **interne** : mode ouvert, sur validation ou fermé ; nombre de places et liste d'attente ; champs personnalisés définis par l'administrateur. Code : [`apps/api/src/registrations/`](../apps/api/src/registrations). Contrat : OpenAPI (`/docs`, tag « inscriptions »).

Toutes les règles (fenêtre de dates, places, gel, permissions) sont vérifiées **côté serveur**, avec l'horloge du serveur (`Clock`, injectée) : une heure envoyée par un client n'est jamais utilisée.

## Modes et statuts

| Mode (`Tournament.registrationMode`) | Effet d'une demande                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `closed` (défaut)                    | Refusée (409 `closed`). Tous les tournois existants avant #30 sont fermés       |
| `open`                               | `accepted` s'il reste une place, sinon `waitlisted`                             |
| `validation`                         | `pending` : un administrateur décide. Obligatoire sur un tournoi sur invitation |

Fenêtre facultative : `registrationOpensAt` (incluse) et `registrationClosesAt` (exclue, au plus tard au début du tournoi). Une borne nulle n'a pas de limite. Hors fenêtre : 409 `not_yet_open` ou `ended`.

| Statut       | Sens                                                                           | Prend une place |
| ------------ | ------------------------------------------------------------------------------ | --------------- |
| `pending`    | En attente de la décision d'un administrateur                                  | non             |
| `accepted`   | Place obtenue ; une équipe d'un joueur est créée                               | **oui**         |
| `waitlisted` | Admis, en attente d'une place ; promu automatiquement dans l'ordre d'arrivée   | non             |
| `rejected`   | Refusé ou retiré par un administrateur ; pas de nouvelle demande possible      | non             |
| `cancelled`  | Annulé par son auteur ; réponses effacées ; peut se réinscrire (fin de file)   | non             |
| `no_show`    | Absent au check-in (#32) ; équipe gardée ; ni réinscription ni nouvelle équipe | non             |

```mermaid
stateDiagram-v2
  [*] --> pending : demande (mode validation)
  [*] --> accepted : demande (mode ouvert, place libre)
  [*] --> waitlisted : demande (mode ouvert, complet)
  pending --> accepted : accepter (place libre)
  pending --> waitlisted : accepter (complet)
  pending --> waitlisted : mettre en liste d'attente (admin, fin de file)
  waitlisted --> accepted : promotion automatique
  pending --> rejected : refuser / retirer
  waitlisted --> rejected : refuser / retirer
  accepted --> rejected : refuser / retirer (place libérée)
  pending --> cancelled : annuler
  waitlisted --> cancelled : annuler
  accepted --> cancelled : annuler (place libérée)
  cancelled --> pending : se réinscrire (fin de file)
  cancelled --> accepted : se réinscrire
  cancelled --> waitlisted : se réinscrire
  accepted --> no_show : check-in manqué (#32, place libérée)
  no_show --> accepted : remis par un administrateur (place libre)
```

Une seule ligne `Registration` par personne et par tournoi (unicité `tournamentId` + `userId`) : se réinscrire réactive la même ligne, avec une nouvelle date d'attente. Une deuxième demande d'une inscription active renvoie **200** avec l'état actuel (idempotence) ; une demande après un refus renvoie 409 `rejected`.

Changer de mode ne touche pas aux demandes existantes : un `pending` reste à décider, un `waitlisted` reste en attente. Le mode `closed` arrête les nouvelles demandes, pas les promotions.

## Places et liste d'attente

- **Places** = `Tournament.capacity` (2 à 1 024 par l'API ; pas de mode illimité). Seuls les `accepted` comptent, ainsi que les équipes importées par fichier (#47, `Team.origin = IMPORT`, sans inscription) : chacune occupe une place. Voir [import.md](import.md#participants-externes).
- **Ordre de la file** : `waitlistedAt`, puis l'identifiant de l'inscription (départage stable). Mon rang (`waitlistPosition`) = nombre de personnes en attente avant moi + 1.
- **Promotion automatique** : quand une place se libère (annulation, refus ou retrait d'un accepté, hausse du nombre de places), les premières personnes en attente deviennent `accepted`, autant que de places libres, **dans la même transaction** que l'action. Chaque promotion est tracée (`registration.promoted`, acteur nul).
- **Nombre de places** : réglé par `PUT …/registration-settings` (`capacity`, facultatif). Plus de places : promotions immédiates. Moins de places que d'acceptés : 409 `capacity_below_accepted` (personne n'est jamais retiré automatiquement). La capacité reste aussi au-dessus des qualifiés de la première étape (409 `capacity_below_qualifiers`).

### Concurrence

Chaque écriture (inscription, annulation, décision, réglages, champs) ouvre une transaction qui commence par :

1. `SELECT … FROM "Tournament" WHERE id = $1 FOR UPDATE` : verrou exclusif sur le tournoi. Deux demandes pour la dernière place passent **l'une après l'autre** : la seconde lit le compte à jour et part en liste d'attente.
2. `SELECT … FROM "Stage" WHERE "tournamentId" = $1 FOR SHARE` : la génération des matchs (#35), qui prend `FOR UPDATE` sur l'étape, attend la fin de l'inscription ; ou l'inscription attend la génération et voit alors les matchs (409 `frozen`). Ordre fixe (tournoi puis étapes) et la génération ne verrouille jamais le tournoi : pas d'interblocage.

Pourquoi pas `SERIALIZABLE` : il faudrait rejouer les transactions en échec de sérialisation ; un verrou explicite est plus simple et suit le modèle déjà utilisé par la saisie des résultats (`lockStage`).

Filets de sécurité en base :

- contrainte unique `(tournamentId, userId)` : deux demandes simultanées du même compte ne créent qu'une ligne ;
- trigger `registration_capacity` (contrainte différée, vérifiée à la validation) : refuse toute transaction qui laisserait plus d'acceptés que de places, même écrite hors de l'API. Il ne remplace pas le verrou (sans verrou, deux transactions concurrentes le passeraient toutes deux) ; il arrête un chemin de code qui l'oublierait ;
- `CHECK` : un `waitlisted` a toujours une date d'attente ; l'ouverture précède la fermeture.

Tests : `test/registrations.service.test.ts` (dépôt en mémoire, transactions sérialisées) et `test/registrations.postgres.test.ts` (vrai PostgreSQL local, sauté sans `TEST_DATABASE_URL` ; mode d'emploi en tête du fichier).

## Équipe solo, génération et seeding

Quand une inscription devient `accepted`, la même transaction crée une `Team` d'un joueur (nom = pseudo au moment de l'acceptation, `seed` nul, `checkedIn` faux) et son `TeamMember`, référencée par `Registration.teamId`. Quand un accepté annule ou est retiré **avant la génération**, cette équipe est supprimée.

- **Génération (#35)** : elle lit les `Team` dont l'inscription est **acceptée** (plus d'éventuelles équipes sans inscription : jeu de démonstration, import). Depuis #31, une équipe existe dès sa demande : le filtre écarte les équipes `pending` et `waitlisted`, et une équipe acceptée incomplète bloque la génération (409 `incomplete_teams`, voir [teams.md](teams.md#équipe-incomplète-et-génération)).
- **Promotion d'une équipe (#31)** : une inscription qui a déjà un `teamId` passe en `accepted` sans créer de seconde équipe.
- **Seeding (#43)** : les équipes créées ici ont `seed = null` (ordre d'inscription). Un seeding manuel écrira `Team.seed` ; un retrait avant la génération peut laisser un trou dans les seeds (le moteur vérifie l'unicité, pas la continuité) : #43 devra l'accepter ou renuméroter.
- Le nom d'équipe est une copie : un pseudo changé ensuite n'est pas répercuté.

## Gel après génération

Dès qu'une étape du tournoi a des matchs, les inscriptions sont **figées** (409 `frozen`) : nouvelle demande, annulation, modification des réponses, décisions de l'administrateur, réglages et champs. Le message renvoie à la déclaration de **forfait** (issue #45) pour se retirer. Une demande déjà active reste lisible.

## Champs personnalisés

`PUT /tournaments/:id/registration-fields` remplace la liste (ordre = ordre de la liste) ; `GET` (public) renvoie le formulaire (champs non archivés).

| Type              | Réponse               | `min` / `max`           | Défaut et plafond |
| ----------------- | --------------------- | ----------------------- | ----------------- |
| `short_text`      | texte sur une ligne   | longueur                | 200 caractères    |
| `long_text`       | texte, sauts de ligne | longueur                | 2 000 caractères  |
| `number`          | nombre entier         | valeur                  | ± 1 000 000 000   |
| `single_choice`   | clé d'un choix        | —                       | 2 à 30 choix      |
| `multiple_choice` | liste de clés         | nombre de cases cochées | 2 à 30 choix      |
| `boolean`         | `true` ou `false`     | —                       |                   |
| `url`             | lien `https://`       | longueur                | 2 048 caractères  |

Chaque champ : `key` (stable, `^[a-z][a-z0-9_]{0,39}$`, jamais modifiée), `label` (120), `helpText` (500), `required`, `choices` (`[{ key, label }]` : la réponse stocke la clé, un libellé peut changer). **20 champs au plus** par tournoi. Constantes dans [`registration.limits.ts`](../apps/api/src/registrations/registration.limits.ts).

### Évolution après la première inscription

Tant qu'aucune inscription (hors annulées) n'existe, tout est permis et un champ retiré est supprimé. Ensuite, une réponse déjà donnée doit rester valide :

| Permis                                    | Refusé (409 `fields_locked`, détail par champ)            |
| ----------------------------------------- | --------------------------------------------------------- |
| Ajouter un champ **facultatif**           | Ajouter un champ obligatoire, rendre un champ obligatoire |
| Changer libellé, aide, ordre              | Changer le type                                           |
| Ajouter des choix, changer leurs libellés | Retirer un choix                                          |
| Élargir les bornes, rendre facultatif     | Resserrer les bornes                                      |
| Retirer un champ : il est **archivé**     | Supprimer une clé (ses réponses restent, non modifiables) |

Un champ archivé peut revenir, facultatif et du même type.

### Validation des réponses

Un schéma zod est construit à partir des champs actifs (`buildAnswersSchema`) :

- champs inconnus (ou archivés) refusés ; types et bornes vérifiés ; champs obligatoires présents ;
- texte nettoyé avant contrôle : forme NFC, caractères de contrôle et forçages de sens d'écriture retirés, espaces de bord retirés ; le HTML est stocké **comme du texte**, jamais interprété ;
- lien : `https://` seulement, sans identifiant ni mot de passe ;
- une réponse vide à un champ facultatif est omise ;
- erreurs en français, une par champ (`answers.<clé>`), sans jamais recopier la valeur reçue.

`PUT …/registrations/me` revalide les réponses tant que les inscriptions sont ouvertes ; les réponses aux champs archivés restent.

## Vie privée

| Donnée                     | Qui la voit                                                              |
| -------------------------- | ------------------------------------------------------------------------ |
| Réponses, motif d'un refus | L'auteur (`…/registrations/me`) et les administrateurs (liste paginée)   |
| Statut, rang d'attente     | L'auteur et les administrateurs                                          |
| Synthèse (places, file)    | Tout le monde, **aucun nom** (`…/registrations/summary`)                 |
| Pseudos des acceptés       | Tout le monde, tournoi **public** seulement (`…/registrations/accepted`) |

- Les réponses n'apparaissent jamais dans le journal d'audit, les journaux techniques ou une réponse publique.
- Elles sont **effacées à l'annulation** et supprimées avec l'inscription (suppression du tournoi ou du compte : cascade en base).
- **Minimisation** : ne demander que ce qui sert à organiser le tournoi ; aucune donnée personnelle inutile (adresse, téléphone, date de naissance, santé…). Le rappel figure dans la description OpenAPI du `PUT` des champs ; l'interface d'administration devra l'afficher.

## Journal d'audit

Dans la même transaction que l'action, cible `tournament:<id>`, sans pseudo, réponse ni motif :

| Action                          | Acteur  | Contenu de `after`                                                 |
| ------------------------------- | ------- | ------------------------------------------------------------------ |
| `registration.accepted`         | admin   | `registrationId`, `userId`, `from`, `status` (accepted/waitlisted) |
| `registration.rejected`         | admin   | `registrationId`, `userId`, `from`, `status`                       |
| `registration.removed`          | admin   | idem                                                               |
| `registration.waitlisted`       | admin   | idem (`pending` mis en liste d'attente)                            |
| `registration.reopened`         | admin   | idem (refusée ou en attente remise à `pending`)                    |
| `registration.promoted`         | **nul** | idem (promotion automatique)                                       |
| `registration.settings.changed` | admin   | `before` / `after` : mode, fenêtre, places                         |
| `registration.fields.changed`   | admin   | clés ajoutées, gardées, archivées, supprimées                      |

Les promotions et décisions y sont identifiables : une future issue de notifications pourra s'appuyer dessus.

## Duplication et modèles (#29)

- **Duplication** : la copie reprend le mode, la fenêtre (décalée d'autant que le début du tournoi) et les champs actifs ; **jamais** les inscriptions ni les réponses. La copie d'un tournoi importé est fermée.
- **Modèles** : inchangés. Un modèle n'a pas de dates ; un tournoi créé depuis un modèle part fermé, sans champ.

## Frontières

- **Équipes (#31)** : livrées, voir [teams.md](teams.md). Un tournoi par équipe (taille maximale > 1) refuse toujours l'inscription solo (409 `team_tournament`, code et message inchangés) ; la réponse indique l'alternative dans un champ ajouté, `alternative` (`POST /tournaments/{id}/teams`). L'inscription d'une équipe est une ligne `Registration` (auteur = capitaine, `teamId` renseigné dès la demande) : `Registration.teamId` est **unique**, donc les places se comptent en équipes. Annuler l'inscription d'une équipe (`DELETE …/registrations/me` par le capitaine) la dissout (journal `team.disbanded`), et c'est refusé dès le début du tournoi (409 `roster_locked`).
- **Check-in (#32)** : livré, voir [check-in.md](check-in.md). Statut `no_show` ajouté ; `Registration.checkedInAt` fait foi et `Team.checkedIn` le recopie. Sur un tournoi avec plage de check-in, la promotion de cette page suit l'heure : inchangée avant la fermeture, promotion de remplacement (équipe complète, échéance personnelle) entre la fermeture et le début, aucune promotion ensuite. Sans plage : rien ne change.
- **Forfaits (#45)** : seule sortie possible après la génération.
- Hors périmètre : notifications, import CSV (#47), interface web ou mobile.

## Routes

| Route                                               | Accès    | Effet                                                                                                                                                                                                                    |
| --------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUT /tournaments/:id/registration-settings`        | admin    | `{ mode, opensAt?, closesAt?, capacity? }` → synthèse                                                                                                                                                                    |
| `GET /tournaments/:id/registration-fields`          | public   | Formulaire                                                                                                                                                                                                               |
| `PUT /tournaments/:id/registration-fields`          | admin    | `{ fields: [...] }` → champs actifs                                                                                                                                                                                      |
| `POST /tournaments/:id/registrations`               | connecté | `{ answers }` → 201 (nouvelle) ou 200 (déjà inscrit)                                                                                                                                                                     |
| `GET /tournaments/:id/registrations/me`             | connecté | Mon inscription, mon rang                                                                                                                                                                                                |
| `PUT /tournaments/:id/registrations/me`             | connecté | `{ answers }`                                                                                                                                                                                                            |
| `DELETE /tournaments/:id/registrations/me`          | connecté | Annulation (204, idempotente)                                                                                                                                                                                            |
| `GET /tournaments/:id/registrations`                | admin    | `?status=&cursor=&limit=` (50 par défaut, 100 au plus)                                                                                                                                                                   |
| `GET /tournaments/:id/registrations/summary`        | public   | Synthèse, sans nom                                                                                                                                                                                                       |
| `GET /tournaments/:id/registrations/accepted`       | public   | Pseudos des acceptés (tournoi public)                                                                                                                                                                                    |
| `POST /tournaments/:id/registrations/:rid/accept`   | admin    | Accepte (ou met en attente si complet). Depuis la liste d'attente : acceptée sur une place libre, sinon 409 `full`                                                                                                       |
| `POST /tournaments/:id/registrations/:rid/waitlist` | admin    | `pending` → `waitlisted` en fin de file, seulement quand c'est complet (sinon 409 `places_available` : la file n'avance que quand une place se libère) ; déjà en attente : 200 sans changement ; sinon 409 `not_pending` |
| `POST /tournaments/:id/registrations/:rid/reopen`   | admin    | `rejected` ou `waitlisted` → `pending` (décision et motif effacés) ; déjà `pending` : 200 ; sinon 409 `not_reopenable`                                                                                                   |
| `POST /tournaments/:id/registrations/:rid/reject`   | admin    | `{ reason? }` (500 caractères)                                                                                                                                                                                           |
| `DELETE /tournaments/:id/registrations/:rid`        | admin    | Retrait (statut `rejected`), 204                                                                                                                                                                                         |

Codes 409 : corps `{ statusCode, code, message }` (plus `alternative` pour `team_tournament`) ; `code` parmi `imported`, `team_tournament`, `frozen`, `closed`, `not_yet_open`, `ended`, `rejected`, `cancelled`, `not_active`, `invite_only`, `capacity_below_accepted`, `capacity_below_qualifiers`, `fields_locked`, `no_show` (#32 : absent au check-in, pas de nouvelle demande), et `roster_locked` (annulation de l'inscription d'une équipe après le début du tournoi). Limite de débit : 10 requêtes par minute sur `POST …/registrations` et `PUT …/registrations/me`, 120 ailleurs.

Les réponses d'un tournoi (`TournamentDto`) incluent `registration: { mode, opensAt, closesAt }` (ajout rétrocompatible) ; l'état et les places sont dans la synthèse.

Exemple :

```http
PUT /tournaments/clx…/registration-settings
{ "mode": "open", "closesAt": "2027-01-20T18:00:00+01:00", "capacity": 16 }

POST /tournaments/clx…/registrations
{ "answers": { "poste": "attaque", "pseudo_jeu": "Joueur Fictif 7" } }

201 { "id": "clx…", "status": "waitlisted", "waitlistPosition": 3, "answers": { … }, … }
```

## Migration et retour arrière

Migration `20261217120000_registrations` : enums `RegistrationMode`, `RegistrationStatus`, `RegistrationFieldType` ; colonnes `Tournament.registrationMode` (NOT NULL, défaut `CLOSED`), `registrationOpensAt`, `registrationClosesAt` ; tables `Registration` et `RegistrationField` ; contraintes `CHECK` et trigger de capacité. Aucune donnée existante n'est modifiée. Le SQL de retour arrière (manuel) est en tête du fichier de migration ; il efface les inscriptions et les réponses, les équipes déjà créées restent.
