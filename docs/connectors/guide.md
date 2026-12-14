# Écrire un connecteur

Un connecteur branche une source externe de tournois sans toucher au cœur du produit. start.gg est le seul connecteur livré (issue #56). Ce guide décrit son fonctionnement et permet d'en écrire un autre. La synchronisation régulière, le cache et la reprise automatique arriveront avec #57. Le tutoriel complet d'un connecteur minimal reste à écrire.

## Vue d'ensemble

```text
Administrateur ──► /connectors/:id/search | resolve | import     (admin seulement)
                        │
                ConnectorRegistry ──► TournamentConnector  (start.gg, ou un autre)
                        │                    │
                        │             client + limiteur ──► transport HTTP ──► api.start.gg
                        ▼
                  ImportService ──► une transaction : jeu, équipes, étapes, matchs,
                                    ResultEvent IMPORTED, recalcul habituel, audit
```

- **Le cœur ne connaît pas start.gg.** `ImportService` reçoit un `ImportedTournament`, c'est-à-dire un modèle normalisé, et l'écrit dans la base. Tout ce qui est propre à start.gg (URL, GraphQL, pagination, limites, correspondance des champs) reste dans `apps/api/src/connectors/startgg/`.
- **Un connecteur s'enregistre** dans `ConnectorRegistry` (`connector.registry.ts`). Les routes prennent son identifiant (`/connectors/startgg/...`). Ajouter une source revient à écrire une classe et à l'enregistrer. Un test le fait avec un faux connecteur défini dans le test (`import.e2e.test.ts`, « architecture en connecteurs »).
- **Un seul chemin d'écriture.** Les résultats importés deviennent des `ResultEvent` de type `IMPORTED`. L'état des matchs, le vainqueur et les points des pronostics sont ensuite calculés par `StageRecomputeService.recompute`, le même chemin qu'une saisie interne ([ADR 0005](../adr/0005-recalcul-par-evenements.md)).

## Interface et modèle normalisé

Code : `apps/api/src/connectors/connector.types.ts`.

```ts
export interface TournamentConnector {
  readonly id: string; // "startgg", utilisé dans les routes
  readonly label: string; // "start.gg", affiché dans la mention d'origine
  readonly source: "STARTGG" | "FILE_IMPORT"; // valeur de l'enum Source en base
  readonly homepage: string; // page d'accueil publique de la source
  isConfigured(): boolean; // jeton présent ; ne révèle jamais le jeton
  search(name: string, page: number): Promise<ConnectorSearchPage>;
  resolve(input: { url: string } | { reference: string }): Promise<ConnectorPreview>;
  fetchEvent(reference: string, options?: FetchEventOptions): Promise<ImportedTournament>;
  sourceUrl(sourceSlug: string | null): string | null; // lien public vers la source
}
```

| Méthode      | Rôle                                                                                                                                                                    | Écrit en base ? |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `search`     | Recherche par nom, paginée. Les résultats sont renvoyés tels quels et ne sont jamais stockés                                                                            | Non             |
| `resolve`    | Aperçu d'une URL collée ou d'une référence : tournoi, événements, phases prises en charge ou ignorées, taille, déjà importé ?                                           | Non             |
| `fetchEvent` | Télécharge **un** événement et le traduit en `ImportedTournament`. `options.onIdentified(externalId)` permet au service de refuser un doublon avant de tout télécharger | Non             |

Modèle normalisé (`ImportedTournament`) :

- `source`, `externalId`, identifiant stable de l'événement à la source, et `sourceSlug`, chemin public qui sert à calculer le lien ;
- `tournamentName`, `eventName`, `startsAt`, `endsAt`, `location`, `teamSize` ;
- `game` : nom du jeu, listes des personnages et des cartes vus dans les manches ;
- `participants` : identifiant externe, nom affiché et seed ;
- `stages[]` : format, nom, ordre, groupes, et `matches[]`. Chaque match porte son tour, son numéro, son côté (`winners`, `losers`, `grand_final`), son BO, son statut, ses dates, ses emplacements (`from`, `fromResult`, comme le moteur), son vainqueur, son score et ses manches (scores, statistiques) ;
- `standings` : classement final s'il existe ;
- `warnings[]` : avertissements `{ code, message }` en français (phase ignorée, champ manquant, nom tronqué…), renvoyés à l'administrateur.

Les matchs importés ont **la même forme** que ceux générés par le moteur : mêmes clés d'emplacement, mêmes numéros (tour, numéro) et mêmes liens dans l'arbre. Le web et le mobile les affichent donc avec le même code. C'est vérifié par `test/connectors/engine-compat.test.ts`.

## Routes (OpenAPI, tag `connecteurs`)

Toutes ces routes sont réservées aux administrateurs : 401 sans session, 403 pour un joueur ou un spectateur.

| Route                                                       | Rôle                                                                       | Codes d'erreur                              |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------- |
| `GET /connectors`                                           | Connecteurs disponibles et état de leur configuration (jamais le jeton)    |                                             |
| `GET /connectors/:id/search?name=&page=`                    | Recherche par nom (2 à 60 caractères, page 1 à 50), 20 requêtes par minute | 400, 404, 502, 503                          |
| `POST /connectors/:id/resolve` `{ url }` ou `{ reference }` | Aperçu, rien n'est écrit, 20 requêtes par minute                           | 400, 404, 502, 503                          |
| `POST /connectors/:id/import` `{ reference }`               | Import d'un événement, 5 requêtes par minute                               | 400, 404, 409 (déjà importé), 413, 502, 503 |
| `GET /imported-tournaments/:id`                             | Tournoi importé, phases et classement, avec la mention d'origine           | 404                                         |
| `DELETE /imported-tournaments/:id`                          | Purge complète d'un tournoi importé                                        | 404, 409 (tournoi interne)                  |
| `POST /imported-tournaments/:id/teams/:teamId/anonymize`    | Remplace le nom d'un participant importé                                   | 404, 409                                    |

`503` : le connecteur n'est pas configuré (jeton absent). Les autres routes de la plateforme fonctionnent normalement. `502` : la source a refusé ou n'a pas répondu, avec un message générique en français, sans détail technique ni jeton. Exemples complets : `/docs` (Swagger).

## Correspondance start.gg → modèle de données

| start.gg (GraphQL)                                               | Plateforme                                                                                                                 |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `Tournament.name` + `Event.name`                                 | `Tournament.name` = « Tournoi – Événement »                                                                                |
| `Event.id`                                                       | `Tournament.externalId` (unique avec `source = STARTGG`) : un import = un événement                                        |
| `Event.slug` (`tournament/x/event/y`)                            | `Tournament.sourceSlug` ; lien `https://www.start.gg/<slug>`                                                               |
| `Event.startAt` (sinon `Tournament.startAt`), `Tournament.endAt` | `startsAt`, `endsAt` (heure de l'import si la source n'en donne pas)                                                       |
| `Tournament.isOnline`                                            | `location` : `ONLINE` ou `ONSITE` (`ONLINE` par défaut, avec un avertissement)                                             |
| `Event.teamRosterSize.maxPlayers`                                | `teamSize` (1 en solo)                                                                                                     |
| `Event.videogame.displayName`                                    | `Game` retrouvé par nom (casse ignorée) ou créé                                                                            |
| Personnages et carte des manches                                 | `StatDefinition` `CHOICE` : `personnage_1`, `personnage_2`, `carte` ; seuls les choix manquants sont ajoutés (200 au plus) |
| `Phase` (`bracketType`)                                          | `Stage` (`externalId` = id de la phase, `format`)                                                                          |
| `PhaseGroup`                                                     | `Stage.settings.groups` (libellé, équipes, matchs)                                                                         |
| `Entrant` (`name`, `initialSeedNum`)                             | `Team` (`externalId`, `name`, `seed`) **sans aucun membre**                                                                |
| `Set`                                                            | `Match` (`externalId` = id du set), tour et numéro recalculés, `slots` au format du moteur                                 |
| `Set.state` 1/4/7, 2, 3, 6                                       | `SCHEDULED`, `LIVE`, `DONE` (`FORFEIT` si un score vaut -1), `CALLED`                                                      |
| `Set.startAt` / `startedAt`                                      | `scheduledAt` / `startedAt` (verrou des pronostics)                                                                        |
| `Set.winnerId`, scores des emplacements                          | `ResultEvent` `IMPORTED` (`winnerId`, `gamesWon`, `games`, `participants`)                                                 |
| `Game` (manche) : vainqueur, sélections, `stage`                 | `MatchGame` : scores, statistiques                                                                                         |
| `Set.totalGames`                                                 | `bestOf` du match ; `Stage.settings.bestOf` = le plus fréquent                                                             |
| `Standing.placement`                                             | `Stage.settings.standings` (dernière étape)                                                                                |

Numérotation : pour une élimination simple, tours 1..k. Pour une élimination double à k tours de gagnants : gagnants 1..k, perdants k+1..3k−2, grande finale 3k−1, reset 3k. Dans un tour, le match n reçoit les matchs 2n−1 et 2n, comme dans le moteur. La grande finale est reconnue comme le set de round positif alimenté par le bracket des perdants ; le reset est le set alimenté par la grande finale.

Ce qui n'est **jamais** demandé ni stocké : comptes utilisateurs start.gg, joueurs (`participants`), e-mails, préfixes de sponsor, avatars, images, réseaux sociaux, lieux et adresses, et les identifiants de joueurs.

## Formats pris en charge et ignorés

| Format start.gg                                                                     | Import                                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `SINGLE_ELIMINATION`                                                                | Oui, arbre gardé tel quel                               |
| `DOUBLE_ELIMINATION`                                                                | Oui, avec grande finale et reset s'il existe            |
| `ROUND_ROBIN`                                                                       | Oui, matchs numérotés par tour, classement de la source |
| `SWISS`                                                                             | Oui, comme les poules                                   |
| `MATCHMAKING`, `CUSTOM_SCHEDULE`, `ELIMINATION_ROUNDS`, `RACE`, `CIRCUIT` et autres | Phase ignorée, avertissement `phase_unsupported`        |
| Groupe dont l'arbre n'est pas reconnu                                               | Groupe ignoré, avertissement `group_unsupported`        |

Un événement sans aucune phase prise en charge n'est pas importable (avertissement `no_supported_phase` dans l'aperçu). Le **FFA** n'est pas importé : start.gg ne le présente pas comme un format de phase standard.

L'arbre importé n'est **jamais régénéré** par le moteur. `resolveImportedStage` (`apps/api/src/matches/imported-bracket.ts`) rejoue les `ResultEvent` sur la structure reçue, alors que `rebuild()` refuserait un arbre que le moteur n'a pas produit.

## Limites de l'API et notre limiteur

D'après la documentation publique de start.gg (relue le 14/12/2026) : 80 requêtes par 60 secondes **en moyenne**, et 1000 objets au plus par requête, **objets imbriqués compris**. Un dépassement renvoie `success: false` avec un message (« Rate limit exceeded », « query complexity »). Le statut HTTP n'est pas documenté, d'où un classement sur le statut **et** sur le message.

| Mécanisme                            | Valeur                                                                                              | Code                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Fenêtre glissante, sérialisée        | **60 requêtes / 60 s** (75 % de la limite) pour tout le produit                                     | `rate-limiter.ts` (`STARTGG_RATE_LIMIT`) |
| Nouvel essai après refus             | 2 s, 4 s, 8 s (plafond 30 s), ou `retry-after` s'il est plus long (plafond 60 s) ; 4 essais au plus | `backoffDelay`, `DEFAULT_BACKOFF`        |
| Chaque essai repasse par le limiteur | Oui : un nouvel essai ne contourne jamais la fenêtre                                                | `StartggClient.query`                    |
| Taille de page                       | `⌊0,8 × 1000 / objets par nœud⌋` : sets 9, inscrits 88, classement 400, groupes 800                 | `pageSizeFor`, `OBJECTS_PER_NODE`        |
| Requête trop complexe                | Page divisée par deux, 3 fois au plus                                                               | `paginate`                               |
| Délai d'une requête                  | 15 s, corps de 5 Mio au plus, aucune redirection suivie                                             | `startgg.http-transport.ts`              |
| Débit côté plateforme                | Recherche et aperçu : 20 par minute ; import : 5 par minute (par client)                            | `@Throttle` du contrôleur                |
| Parts du limiteur (#57)              | 40 / 60 s pour la synchronisation, 20 / 60 s réservées à l'admin ; fenêtre partagée dans Redis      | `BudgetLimiter`, `RedisBudgetLimiter`    |
| Synchronisation (#57)                | Gigue sur l'attente, cache, disjoncteur : voir [sync.md](sync.md)                                   | `jitteredBackoff`, `src/sync/`           |

Un import moyen (8 à 64 inscrits) coûte une dizaine de requêtes. Le plafond d'import (ci-dessous) garantit qu'aucun import ne monopolise la fenêtre.

## Plafonds d'import

| Plafond  | Valeur | Au-delà                                                                        |
| -------- | ------ | ------------------------------------------------------------------------------ |
| Inscrits | 1024   | Aperçu : avertissement `too_large`. Import : **413** avant tout téléchargement |
| Sets     | 4096   | **413** dès que le total est connu (première page), rien n'est écrit           |

Valeurs dans `apps/api/src/connectors/import.limits.ts` (`DEFAULT_IMPORT_LIMITS`).

## Comportement d'un tournoi importé

- `readOnly = true`, `isPublic = true`, `source = STARTGG`. Les écritures de résultat (saisie, correction, génération, lancement d'un match) répondent **409**. Les résultats ne viennent que de la source.
- L'import est **atomique** : jeu, statistiques, tournoi, équipes, étapes, matchs, événements et recalcul sont écrits dans une seule transaction, et une panne n'écrit rien. Il est **idempotent** : un deuxième import du même événement répond **409** avec l'identifiant du tournoi existant. Deux imports simultanés donnent un 201 et un 409 (contrainte unique `Tournament(source, externalId)`).
- **Pronostics** : ouverts sur un match importé qui n'a pas commencé, verrouillés exactement comme un match interne ([predictions.md](../predictions.md#matchs-importés-56)). Un match en cours, terminé ou forfait à la source reçoit `startedAt` = l'heure du serveur s'il n'a pas de date : il est fermé aux pronostics.
- Les points sont attribués par le recalcul habituel.
- **Mention d'origine** : chaque lecture d'un contenu importé (`/stages/:id/matches`, `/matches/:id`, `/imported-tournaments/:id`, tournoi, phases, classement) porte `source`, `sourceUrl` et `attribution` (« Données provenant de start.gg »). Une lecture interne ne porte aucun de ces champs. Le web et le mobile doivent **afficher** cette mention et le lien.
- **Audit** : `tournament.imported` (comptes, identifiant externe), `tournament.purged` (comptes supprimés) et `participant.anonymized`. Aucun pseudo n'est écrit dans le journal.
- La **duplication** d'un tournoi importé reste possible : seuls les réglages sont copiés, sans équipes ni résultats. La copie est un tournoi interne.

## Conditions d'utilisation de start.gg (C1 à C13)

Version lue : conditions de l'API start.gg, **dernière mise à jour du 14/02/2025**, relues le **14/12/2026**. **Relire la page publique (www.start.gg/about/apitos) avant chaque version livrée** (tag de fin de sprint, déploiement de production) et mettre à jour cette date. Le texte des conditions n'est pas recopié ici : chaque point est paraphrasé.

| Point                                                                                         | Comment nous le respectons                                                                                                                                                                                                                                                                                                      | Preuve                                                                   |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| C1. Licence limitée, révocable, modifiable sans préavis                                       | Version et date de relecture notées ci-dessus ; relecture à chaque version livrée                                                                                                                                                                                                                                               | Cette section                                                            |
| C2. Minimum de données **et** de permissions                                                  | Liste blanche de champs, aucun champ personnel ; lecture de données publiques uniquement, aucune mutation GraphQL ni permission supplémentaire                                                                                                                                                                                  | `startgg-queries.test.ts`, `startgg-mapper.test.ts` (PII injectées)      |
| C3. Pas d'aspiration ni de copie hors usage prévu                                             | Import à la demande d'un administrateur, un événement à la fois ; aucun parcours du catalogue ; résultats de recherche jamais stockés ni mis en cache ; aucune tâche planifiée dans `src/connectors`. La synchro de #57 (`src/sync`) est limitée aux événements déjà importés, pendant leur fenêtre, et sert à les tenir à jour | `import.e2e.test.ts` (« aucune tâche planifiée »), `sync.e2e.test.ts`    |
| C4. Ni revente, ni redistribution, ni sous-licence                                            | Aucune route d'export en masse ; affichage tournoi par tournoi dans l'application, avec la mention d'origine : c'est l'usage prévu                                                                                                                                                                                              | `import.e2e.test.ts` (« aucune route d'export »)                         |
| C5. Pas de contournement des limites ; un jeton par produit ; pas d'ingénierie inverse        | Un seul jeton pour tout le produit ; limiteur à 75 %, partagé par toutes les instances (#57) ; nouvel essai toujours sous le limiteur ; uniquement l'API publique documentée. Si la limite ne suffit pas : hello@start.gg                                                                                                       | `rate-limiter.test.ts`                                                   |
| C6. Pas de bande passante déraisonnable ni de test de charge sur l'API                        | Pages calculées sous la limite de complexité ; plafonds d'import ; les tests de charge (k6) visent **notre** API, jamais start.gg ; aucun test n'appelle le réseau                                                                                                                                                              | `useNoNetwork` dans chaque test                                          |
| C7. Ni publicité ni marketing avec les données                                                | Aucune publicité ; aucune notification, invitation ni message aux participants importés (ils n'ont pas de compte)                                                                                                                                                                                                               | Aucun `TeamMember` ni `User` créé (`import.e2e.test.ts`)                 |
| C8. Pas de migration d'utilisateurs hors de start.gg                                          | Tournoi importé en lecture seule, uniquement pour les pronostics, avec un lien vers la source ; aucun compte créé ni rattaché à une équipe importée                                                                                                                                                                             | `import.e2e.test.ts` (lecture seule, aucun membre)                       |
| C9. Respect de la loi, pas de risque pour la vie privée, ne pas exploiter de failles          | Pas de jeu d'argent (points, badges, titres) ; minimisation ; purge et anonymisation ; aucune recherche ni exploitation de faille de l'API                                                                                                                                                                                      | Sections « Minimisation » et « Vie privée »                              |
| C10. Attribution ; ne pas retirer ni modifier marques, logos, liens et mentions de start.gg   | Mention « Données provenant de start.gg » + lien sur chaque lecture ; noms reçus conservés (seuls les espaces superflus et caractères de contrôle sont retirés)                                                                                                                                                                 | `import.e2e.test.ts` (« lien vers la source »), `startgg-mapper.test.ts` |
| C11. Sécurité, failles, fuites, audits                                                        | Jeton masqué partout ; procédure ci-dessous ; jusqu'à 2 instances complètes de l'application fournies sur demande d'audit                                                                                                                                                                                                       | `http-transport.test.ts`, « configuration et secrets »                   |
| C12. Vie privée : consentements, données à jour, conservation, déclaration de confidentialité | Conservation 6 mois, purge, anonymisation ; paragraphe prêt pour la déclaration ; la synchro (#57) répercute corrections et suppressions et vide le cache à la purge et à l'anonymisation                                                                                                                                       | Section « Vie privée et conservation », [sync.md](sync.md)               |
| C13. Confidentialité : documentation publique uniquement                                      | Seules la documentation publique et les conditions publiques ont été lues ; aucune information non publique dans le dépôt                                                                                                                                                                                                       | Fixtures synthétiques (#58)                                              |

Deux règles du projet sont **plus strictes** que les conditions, et on les garde. C7 : aucune notification aux participants importés. C13 : seulement la documentation publique. Les obligations de **sécurité** (section 3 des conditions) **survivent 5 ans** après la fin de l'usage ; la confidentialité relève de la section 7.

## Minimisation

1. **Requêtes** : 8 opérations GraphQL fixes (dont `EventSetsUpdatedSince`, ajoutée par #57 avec les mêmes champs que `EventSets`) (`startgg.queries.ts`). Leurs champs sont vérifiés contre une liste blanche (`STARTGG_ALLOWED_FIELDS`), et aucune ne demande `participants`, `user`, `email`, `prefix`, `images`, `location`… Un test analyse chaque requête et échoue si un champ personnel apparaît.
2. **Lecture** : le mapper ne lit que les champs dont il a besoin. Des données personnelles injectées dans les réponses d'un test (e-mail, adresse, téléphone, pseudo réel fictif) ne se retrouvent dans aucun objet produit.
3. **Stockage** : seuls le nom affiché de l'inscrit (nom d'équipe ou pseudo), sa seed et ses résultats sont conservés. Il n'y a ni compte, ni membre d'équipe, ni identifiant de joueur.
4. **Recherche** : les résultats sont renvoyés tels quels et ne sont jamais écrits.
5. **Journaux** : opération, statut et numéro d'essai seulement. Jamais de corps de réponse, de variable ni de jeton.

## Vie privée et conservation

Responsabilité : start.gg et nous ne sommes **pas** responsables conjoints du traitement. Pour les données importées, **le projet est responsable de traitement** au sens du RGPD. Les conditions renvoient à la loi du pays de l'utilisateur de l'API.

- **Conservation** : 6 mois après la fin du tournoi (`endsAt`), puis purge manuelle (`DELETE /imported-tournaments/:id`). La purge supprime en cascade, dans une transaction, les étapes, les équipes, les matchs, les manches, les `ResultEvent` et les pronostics. C'est une **exception documentée** au principe d'ajout seul de `ResultEvent` : la cascade est faite par la base, pas par l'application. Le journal d'audit garde une entrée `tournament.purged` avec des **comptes** seulement. Un tournoi purgé peut être réimporté.
- **Anonymisation** : à la demande d'une personne, `POST /imported-tournaments/:id/teams/:teamId/anonymize` remplace le nom de l'équipe par « Participant anonymisé n ». Seul `Team.name` contient un pseudo ; les matchs et événements ne référencent que l'identifiant d'équipe. L'opération est idempotente et n'écrit aucun nom dans l'audit.
- **Données à jour** : la synchronisation (#57, [sync.md](sync.md)) **répercute les corrections et les suppressions** faites à la source : résultat corrigé ou retiré, set supprimé, inscrit retiré, pseudo modifié. Un événement supprimé ou rendu privé met la synchronisation en pause (`source_not_found`) ; l'administrateur décide alors de purger.
- **Fin de licence ou abandon du projet** : purge de tous les tournois `STARTGG`, puis révocation du jeton sur start.gg.

Paragraphe prêt à publier dans la déclaration de confidentialité (la **base légale** reste à décider par l'équipe, par exemple l'intérêt légitime) :

> Seedline peut afficher des tournois publics importés depuis start.gg, avec un lien vers leur page d'origine. Pour ces tournois, nous conservons uniquement le nom du tournoi, les noms affichés des participants (pseudo ou nom d'équipe), leur tête de série et les résultats des matchs. Nous ne créons aucun compte pour ces participants et ne les contactons jamais. Ces données servent uniquement à afficher le tournoi et à permettre des pronostics sans enjeu (points, badges, titres). Elles sont supprimées 6 mois après la fin du tournoi. Base légale : [à compléter par l'équipe]. Vous pouvez demander l'anonymisation de votre nom ou la suppression d'un tournoi en écrivant au compte du projet : [adresse du projet, à compléter].

## Procédure en cas de faille ou de fuite

1. Une **faille** liée à la connexion à l'API (jeton exposé, contournement possible des limites, données importées accessibles sans droit) est **signalée à legal@start.gg**. On ne cherche pas à l'exploiter, ni à en trouver d'autres côté start.gg.
2. En cas de **fuite de données** importées : on prévient legal@start.gg **rapidement**, avec la nature des données, la période, le nombre de tournois et les mesures prises.
3. **Aucune déclaration publique** (issue, PR, README, réseaux) sans l'**accord écrit** de start.gg. Comme le dépôt est public, on ouvre une issue privée ou un avis de sécurité GitHub restreint, jamais une issue publique.
4. Le jeton est **révoqué** sur start.gg, un nouveau est créé et remplacé dans les secrets de l'hébergeur et de GitHub, puis on purge si nécessaire.
5. Contact : le **compte du projet**, jamais l'adresse personnelle d'un membre. On répond aux questions de conformité de start.gg et on donne accès à l'application sur demande (C11).

## Gestion du jeton

- Le jeton est lu **uniquement** dans la variable d'environnement `STARTGG_API_TOKEN`, une seule fois au démarrage (`loadStartggConfig`, `apps/api/src/config.ts`). `.env.example` contient le nom de la variable seulement, sans valeur.
- En local, on peut s'en passer : sans jeton, la recherche, l'aperçu et l'import répondent **503** et tout le reste fonctionne. En staging et en production, il est fourni par les **secrets de l'hébergeur** (Render) ; dans GitHub Secrets seulement si un workflow en a besoin (ce n'est pas le cas aujourd'hui).
- Le jeton est enveloppé dans `SecretToken` : `toString`, `toJSON` et `inspect` renvoient « [jeton masqué] ». Seul le transport HTTP appelle `reveal()`, pour l'en-tête `Authorization: Bearer`. Les erreurs du transport sont remplacées par des messages génériques, et un test vérifie que le jeton n'apparaît dans aucune réponse, erreur ni journal.
- **Un seul jeton pour tout le produit** (C5). Les jetons start.gg **expirent au bout d'un an** : noter la date de création et le renouveler avant expiration.

## Procédure manuelle avec un vrai jeton (facultative)

Elle n'est jamais lancée en CI ni par un assistant de code. Chaque membre peut l'utiliser pour vérifier l'import sur un vrai événement **public** :

```bash
docker compose up -d db redis
export STARTGG_API_TOKEN=…   # dans le terminal uniquement, jamais dans un fichier
pnpm --filter @lislestart/api dev
# Dans un autre terminal, connecté en administrateur (cookie sid) :
curl -s -b "sid=…" "http://localhost:4000/connectors/startgg/search?name=<nom>"
curl -s -b "sid=…" -X POST -H 'content-type: application/json' \
  -d '{"url":"https://www.start.gg/tournament/<tournoi>/event/<evenement>"}' \
  http://localhost:4000/connectors/startgg/resolve
curl -s -b "sid=…" -X POST -H 'content-type: application/json' \
  -d '{"reference":"tournament/<tournoi>/event/<evenement>"}' \
  http://localhost:4000/connectors/startgg/import
unset STARTGG_API_TOKEN
```

Sur la base locale uniquement. On purge le tournoi importé après la vérification, et on ne commite aucune réponse réelle (voir « Enregistrer de vraies réponses » pour le nettoyage).

## Écrire un autre connecteur (résumé)

1. Implémenter `TournamentConnector` dans `apps/api/src/connectors/<source>/`. Le connecteur traduit la source en `ImportedTournament`, sans aucune écriture en base.
2. L'enregistrer dans `ConnectorRegistry` depuis le module (voir la fabrique de `StartggConnector` dans `connectors.module.ts`).
3. Choisir la valeur de l'enum `Source` (`FILE_IMPORT` ou une nouvelle valeur, ce qui demande une migration) et fournir `sourceUrl` pour la mention d'origine.
4. Tester hors ligne : un faux transport, aucun appel réseau, des fixtures synthétiques.

Le tutoriel complet d'un connecteur minimal reste à écrire (hors #56).

## Tests hors ligne et mocks start.gg

Issue #58. Les tests du connecteur start.gg tournent **sans aucune connexion** : ils rejouent des réponses enregistrées. Le connecteur (#56) les réutilise ; la synchronisation et le cache arrivent avec #57.

### Où sont les fichiers

| Chemin                                                 | Rôle                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `apps/api/test/startgg/fixtures/*.json`                | Réponses GraphQL (corps exact renvoyé par start.gg), une par fichier               |
| `apps/api/test/startgg/fixtures/manifest.json`         | Manifeste : version, et pour chaque fichier l'opération, les variables, le statut… |
| `apps/api/test/startgg/queries.ts`                     | Requêtes GraphQL de référence (forme des fixtures)                                 |
| `apps/api/test/startgg/fake-transport.ts`              | Faux transport qui rejoue les fixtures                                             |
| `apps/api/src/connectors/startgg/startgg.transport.ts` | Interface de transport (types seuls), utilisée par le connecteur                   |
| `apps/api/test/startgg/sanitize.ts`                    | Module de nettoyage des vraies réponses                                            |
| `apps/api/test/startgg/secret-scan.ts`                 | Détecteur de jetons et de données personnelles                                     |
| `apps/api/test/startgg/record.ts`, `record-cli.ts`     | Script d'enregistrement facultatif                                                 |
| `apps/api/test/startgg/raw/`                           | Réponses brutes locales, **ignorées par Git**                                      |

Les fixtures livrées sont **synthétiques** : elles reproduisent la forme de l'[API GraphQL publique de start.gg](https://developer.start.gg/docs/intro) avec des données entièrement fictives (« Joueur 1 », « Tournoi Exemple », « Carte Nord »), des identifiants entiers courts (≤ 9 999) et aucune URL d'avatar. Elles forment un jeu cohérent :

- le **tournoi 1** (`tournament/tournoi-exemple`) et son événement 10, une **double élimination à 8**. Il comprend 14 sets sur deux pages de 8 et 6 sets, avec manches, personnages, cartes, scores et vainqueurs, ainsi que les inscrits et leurs seeds, la phase 100 et son groupe 1000, et le classement final ;
- des **cas limites** : set non joué (scores nuls), disqualification (`DQ`, score -1), set sans manches, tournoi introuvable (`data.tournament` à `null`), phase vide, tournoi aux champs facultatifs absents, classement indisponible ;
- des **erreurs** : limite de requêtes (429 + `retry-after`), jeton refusé (401, sans jeton), erreur GraphQL (`errors`), réponse mal formée.

Hypothèses, à vérifier avec de vraies réponses dans #56 :

- Pour un champ demandé mais vide, GraphQL renvoie `null` : les « champs absents » sont donc à `null`.
- Le corps exact des réponses 429 et 401 de start.gg n'est pas documenté. On suppose `{ success: false, message }`.
- La présence de l'en-tête `retry-after` dans les réponses 429 n'est pas garantie : le connecteur doit prévoir un délai par défaut.

### Manifeste et version des fixtures

```json
{
  "version": 1,
  "documentation": "https://developer.start.gg/docs/intro",
  "notice": "Réponses synthétiques : données entièrement fictives…",
  "fixtures": [
    {
      "file": "event-sets-page-1.json",
      "operationName": "EventSets",
      "variables": { "eventId": 10, "page": 1, "perPage": 8 },
      "status": 200,
      "headers": {},
      "kind": "data",
      "recordedAt": "2026-12-01T00:00:00.000Z",
      "source": "synthétique",
      "anonymized": true,
      "description": "Sets de la double élimination à 8, page 1 sur 2."
    }
  ]
}
```

- `kind` vaut `data`, `errors` (tableau GraphQL), `http-error` (statut ≥ 400) ou `malformed`.
- `recordedAt` est une **date fixe**, jamais la date du jour : les tests restent reproductibles.
- **Règle d'évolution** : un changement **incompatible** incrémente `version` dans le manifeste **et** `FIXTURES_FORMAT_VERSION` dans `fake-transport.ts`. Est incompatible un champ du manifeste retiré, renommé ou de sens modifié, une forme de corps modifiée, ou une règle de correspondance changée. Ajouter une fixture ou corriger une description ne change pas la version. Si les deux numéros diffèrent, le faux transport refuse de démarrer avec un message explicite, et la CI échoue.
- Les tests vérifient que le manifeste liste exactement les fichiers présents, que chaque fichier est du JSON valide, que les dates sont fixes, que tout est anonymisé, que les formes sont conformes et que le tournoi à 8 est cohérent : seeds, vainqueurs repris par les sets suivants, deux défaites par joueur sauf le champion, classement.

### Utiliser le faux transport dans un test de connecteur

Le connecteur ne parle jamais directement au réseau : il reçoit un `StartggTransport` (opération + variables → statut, en-têtes, corps, durée). Le transport réel est `StartggHttpTransport` ; les tests injectent le faux transport via `STARTGG_RUNTIME`.

```ts
import { FakeClock, FakeStartggTransport, simulate } from "../test/startgg/fake-transport";
import { useNoNetwork } from "../test/startgg/no-network";
import { STARTGG_QUERIES } from "../test/startgg/queries";

useNoNetwork(); // fetch, http et https font échouer le test s'ils sont appelés

it("reprend après une limite de requêtes", async () => {
  const clock = new FakeClock();
  const transport = new FakeStartggTransport({ clock });
  transport.queue("TournamentBySlug", simulate.rateLimited(30)); // 1er appel : 429, puis rejeu normal

  const request = {
    operationName: "TournamentBySlug",
    query: STARTGG_QUERIES.TournamentBySlug,
    variables: { slug: "tournament/tournoi-exemple" },
  };
  expect((await transport.execute(request)).status).toBe(429);
  clock.advance(30_000); // le temps passe sans attendre réellement
  expect((await transport.execute(request)).status).toBe(200);
});
```

La correspondance porte sur l'opération et l'**égalité exacte des variables** (l'ordre des clés est ignoré, mais `10` ≠ `"10"`). Sans correspondance, le faux transport lève une erreur en français qui liste les variables connues pour cette opération. Chaque réponse est une copie : un test ne peut pas en modifier un autre. `transport.calls` garde l'historique des appels.

### Pannes simulables

| Simulation                  | Effet                                                             |
| --------------------------- | ----------------------------------------------------------------- |
| `simulate.rateLimited(s)`   | statut 429, en-tête `retry-after: s`                              |
| `simulate.unauthorized()`   | statut 401 (jeton refusé), aucun jeton dans la réponse            |
| `simulate.graphqlError()`   | statut 200 avec un tableau `errors`                               |
| `simulate.malformed()`      | JSON valide mais types inattendus                                 |
| `simulate.malformed(texte)` | corps qui n'est pas du JSON (page HTML d'une passerelle…)         |
| `simulate.slow(ms)`         | réponse normale, `latencyMs` renseigné et horloge simulée avancée |
| `simulate.file(nom)`        | rejoue une fixture précise                                        |
| `simulate.fixture()`        | rejeu normal (utile pour alterner succès et erreurs)              |

`transport.queue(opération, ...simulations)` consomme les simulations dans l'ordre, pour cette opération seulement, puis revient au rejeu normal. On peut ainsi enchaîner limite de requêtes puis succès, alterner succès et erreurs, ou couper au milieu d'une pagination. Il n'y a **jamais de vraie attente** : aucun `setTimeout` ni lecture de l'horloge système, ce qui est vérifié par les tests. Cela permettra à #57 de tester la reprise automatique.

### Enregistrer de vraies réponses (facultatif)

Lors de #56, on peut compléter les fixtures synthétiques par de vraies réponses **nettoyées** :

```bash
export STARTGG_API_TOKEN=…   # dans le terminal uniquement : jamais dans un fichier commité
pnpm --filter @lislestart/api startgg:record EventPhases event-phases-reel.json '{"eventId": 123}' 2026-12-20 "Phases d'un vrai événement public"
unset STARTGG_API_TOKEN
```

1. Le jeton est lu **uniquement** dans `STARTGG_API_TOKEN`. `.env.example` le laisse vide. Il n'est écrit nulle part : ni dans les fichiers, ni dans les journaux, ni dans les messages d'erreur.
2. La réponse brute, débarrassée du jeton, va dans `apps/api/test/startgg/raw/`, qui est ignoré par Git.
3. Le **module de nettoyage** fait le reste :
   - il supprime les en-têtes d'authentification, les e-mails, les utilisateurs, les joueurs, les avatars, les adresses et les préfixes de sponsor ;
   - il remplace les pseudos par « Joueur N », les équipes par « Équipe N », les tournois par « Tournoi Exemple N » et les slugs par `tournoi-exemple-N` ;
   - il renumérote les identifiants en entiers courts en gardant les références ;
   - il remplace par `[retiré]` toute chaîne qui ressemble à un jeton, un e-mail ou une URL.

   Il est **déterministe** et **idempotent**.

4. Le détecteur repasse sur le résultat. **S'il reste un motif sensible, rien n'est écrit** et le script s'arrête.
5. La fixture est écrite, et le manifeste est mis à jour avec `source: "enregistré puis nettoyé"` et la date passée en argument.

Relisez toujours le fichier produit avant de le commiter. Gitleaks tourne aussi en pre-commit et en CI.

### Règles

- Uniquement des **données publiques** de start.gg, conformément à ses conditions d'utilisation, avec un lien vers la source : le champ `documentation` du manifeste.
- **Aucune donnée personnelle réelle** : pseudos, e-mails, avatars et identifiants sont fictifs ou nettoyés.
- **Aucun jeton** dans le dépôt. Un test parcourt toutes les fixtures et le manifeste et échoue s'il trouve :
  - un en-tête `Authorization` ou `Bearer` ;
  - une chaîne hexadécimale ou opaque longue, ou une clé d'API ;
  - un e-mail, une URL d'image ou une URL non autorisée ;
  - un identifiant de plus de 4 chiffres, une clé interdite ou un pseudo non fictif.
- **Aucun appel réseau** dans les tests : `fetch`, `http` et `https` sont bloqués et la suite vérifie qu'ils n'ont jamais été appelés.
