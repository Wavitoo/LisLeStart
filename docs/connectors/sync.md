# Synchronisation start.gg (#57)

Un tournoi importé depuis start.gg ([guide des connecteurs](guide.md)) reste à jour **pendant qu'il se joue** : une tâche planifiée relit régulièrement la source et applique les nouveaux résultats, corrections, horaires, seeds, pseudos et suppressions. Elle passe par le **même chemin d'écriture** que l'import (`ResultEvent` puis recalcul, ADR 0005). Le cache, l'attente exponentielle et le disjoncteur protègent à la fois start.gg (C5, C6) et la plateforme (une panne de la source ne casse rien).

Code : `apps/api/src/sync/` (tâche, routes, application) et `apps/api/src/connectors/` (client, cache, limiteur). Tests : `apps/api/test/sync/`, 100 % hors ligne.

## Architecture

```mermaid
flowchart LR
  ADM[Admin<br/>PUT /tournaments/:id/sync] --> SVC[SyncService]
  SVC -->|tâche répétable<br/>données = id du tournoi| Q[(BullMQ<br/>Redis)]
  Q -->|worker, concurrence 1| PASS[Passe]
  PASS -->|verrou du tournoi| LOCK[(Redis SET NX PX)]
  PASS --> CONN[Connecteur start.gg]
  CONN --> CACHE[(Cache Redis<br/>TTL par type)]
  CONN --> LIM[Limiteur partagé<br/>60/min : 40 synchro + 20 admin]
  LIM --> SGG{{API start.gg}}
  PASS --> APPLY[SyncApplier<br/>1 transaction]
  APPLY --> RE[(ResultEvent SYNCED / VOIDED)]
  RE --> REC[Recalcul habituel<br/>arbre, points]
  PASS --> STATE[(TournamentSync<br/>état persistant)]
```

Une **passe** suit toujours le même ordre :

1. **Verrou** du tournoi (`SET NX PX`, bail de 5 min). Une passe qui chevauche la précédente est **ignorée**, jamais mise en attente.
2. **Fenêtre** (ci-dessous). Avant l'ouverture, on replanifie à l'ouverture. Après la fermeture, c'est la fin.
3. **Passe légère** : uniquement les sets modifiés depuis le curseur (`EventSetsUpdatedSince`, filtre `updatedAfter`), en général 1 requête. Si elle voit un set ou un inscrit inconnu, elle laisse la place à une **passe complète**.
4. **Passe complète** (`fetchEvent`, comme l'import), toutes les 15 min et à la première passe. C'est elle qui voit les **suppressions**, les nouvelles phases et les nouveaux inscrits.
5. **Application** en une transaction (`SyncApplier`) : rien n'est écrit si rien n'a changé.
6. **État** (`TournamentSync`) et nouvel intervalle. Après une erreur : classement, attente allongée, puis disjoncteur.

La tâche BullMQ ne contient **que l'identifiant du tournoi**. Le jeton, l'URL et les pseudos n'y figurent jamais. Le worker a une **concurrence de 1** : toutes les requêtes passent par le même limiteur, donc deux passes en parallèle n'iraient pas plus vite. Elles se partageraient la même part du budget et multiplieraient les transactions. Le worker ne démarre qu'à la première synchronisation activée. Il lit la file toutes les 30 s au plus, parce que Redis gratuit (Upstash) facture chaque commande.

## Fenêtre et arrêt automatique

| Moment                                            | Comportement                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------------- |
| Avant `début − 30 min`                            | Aucune requête ; première passe planifiée à l'ouverture                          |
| `début − 30 min` → `fin + 2 h`                    | Synchronisation normale                                                          |
| Après `fin + 2 h`                                 | On continue **seulement si des matchs ne sont pas finis** (finale en retard)     |
| `fin + 24 h`                                      | Arrêt dans tous les cas                                                          |
| Tous les matchs finis                             | **Dernière passe complète** (classement final, corrections tardives), puis arrêt |
| `forceWindow: true` (dates de la source faussées) | Ouverte tout de suite, l'arrêt automatique quand tout est fini est conservé      |

À l'arrêt, le statut passe à `finished`, la tâche est retirée et le **cache du tournoi est vidé**. Une entrée d'audit `sync.finished` est écrite. On ne synchronise jamais un tournoi interne, ni un tournoi déjà terminé (409).

## Intervalle adaptatif

- **60 s** s'il y a un match en cours ou appelé, sinon l'intervalle de base (300 s par défaut, réglable de 30 à 900 s par l'administrateur).
- **Doublé à chaque échec consécutif** (×2, ×4…), avec une gigue de ±10 %, et toujours compris entre 30 s et 900 s.
- **Reprise au démarrage étalée** : la n-ième synchronisation active repart à `n × 10 s`, ou à sa prochaine échéance si elle est plus tardive. Après un redéploiement, il n'y a donc pas de rafale de requêtes.

## Budget de requêtes

start.gg documente **80 requêtes par 60 s** en moyenne. Notre limiteur (déjà en place dans #56) en autorise **60 par 60 s** (75 %). Il est désormais **partagé en deux parts** :

| Part             | Requêtes / 60 s | Règle                                                                                       |
| ---------------- | --------------- | ------------------------------------------------------------------------------------------- |
| Synchronisation  | **40**          | Ne dépasse jamais sa part, même si l'admin n'utilise pas la sienne                          |
| Admin (réservée) | **20**          | Recherche, aperçu, import : jamais bloqués par une synchronisation en attente               |
| Total            | **60**          | Fenêtre glissante dans Redis (script Lua, horloge de Redis), commune à toutes les instances |

Si Redis est injoignable, l'admin passe par un limiteur local réduit à **20/min**. Même avec deux instances pendant un déploiement, on reste sous la limite. La synchronisation, elle, est suspendue.

**Coût d'une passe** (tailles de page de #56 : sets 9, inscrits 88, classement 400, groupes 800 par page) :

- passe légère = **2** requêtes (une page de sets modifiés, une de plus en plein direct) ;
- passe complète = `1 (tournoi) + 1 (phases) + 1 par phase + ⌈inscrits / 88⌉ + ⌈sets / 9⌉ + ⌈inscrits / 400⌉` ;
- par minute en direct = `légère × 60 / 60 s + complète / 15 min`.

Exemple : 64 inscrits, 126 sets, 2 phases → complète = 1 + 1 + 2 + 1 + 14 + 1 = 20 ; par minute = 2 + 20/15 ≈ **3,3**.

**Capacité** (vérifiée à l'activation, **409** sinon) :

- `tournament_too_large` : une seule passe complète dépasse la part de la synchronisation (> 40 requêtes, soit plus de ~300 sets) ;
- `too_many_tournaments` : plus de **5** tournois synchronisés en même temps ;
- `budget_exceeded` : la somme des coûts par minute dépasse `0,66 × 40 ≈ 26`. Les 34 % restants absorbent les nouvelles tentatives et les passes manuelles.

Avec les valeurs par défaut, 5 tournois tiennent toujours (une passe complète ≤ 40 requêtes, soit ≤ 4,7 par minute chacun). C'est la limite du nombre de tournois qui joue la première.

## Cache des réponses

Le cache sert **uniquement à la synchronisation**. Les actions de l'administrateur de #56 (recherche, aperçu, import) ne l'utilisent pas, pour garder leur comportement.

| Type (`CacheClass`) | Réponses                           | Fraîcheur | Pourquoi                           |
| ------------------- | ---------------------------------- | --------- | ---------------------------------- |
| `structure`         | Tournoi, phases, groupes, inscrits | 10 min    | Change rarement pendant un tournoi |
| `settled`           | Réponses d'un événement terminé    | 30 min    | Ne change presque plus             |
| `live`              | Sets, classement en cours          | 20 s      | Doit suivre le direct              |
| `preview`           | (réservé à un aperçu)              | 60 s      |                                    |
| `not_found`         | Événement introuvable              | 15 s      | Cache négatif court                |

- **Toujours redemandés** : les sets (`EventSets`, `EventSetsUpdatedSince`). Le cache ne sert alors qu'en cas de panne de la source.
- **Copie périmée en cas d'erreur** (stale-if-error) : si start.gg limite, renvoie une erreur 5xx, met trop de temps ou est injoignable, on sert la dernière copie si elle a moins de **fraîcheur + 10 min**. L'âge servi apparaît dans le statut (`cache.staleAgeSeconds`). Sur des données en partie périmées, **aucun retrait n'est appliqué**.
- **Jamais masqué** : un jeton refusé, une réponse illisible ou un changement de format remontent toujours, même si le cache a une copie.
- **Requêtes identiques regroupées** : deux demandes simultanées de la même page ne partent qu'une fois.
- **Borné** : au plus 2000 entrées de 1 Mio chacune. Chaque entrée a une expiration (`PX`), jamais d'entrée éternelle.
- **Clés** : empreinte SHA-256 de l'opération et des variables, jamais le jeton ni une variable en clair. Le cache ne stocke que `data`, jamais les en-têtes.
- **Recherche par nom jamais mise en cache** (C3, option la plus stricte).
- **Invalidation** : à la fin de la synchronisation, à la **purge** et à l'**anonymisation** (`SOURCE_DATA_HOOKS`) : la copie d'un pseudo anonymisé ne survit pas dans le cache.

## Erreurs, attente exponentielle et disjoncteur

Chaque requête est d'abord retentée **dans la passe**. L'attente est exponentielle avec gigue : `d = min(30 s, 2 s × 2^(n−1))`, puis un tirage entre `d/2` et `d`. Un `Retry-After` plus long l'emporte, plafonné à 60 s. Il y a 4 essais au plus, et chaque essai repasse par le limiteur. Si la passe échoue quand même :

| Erreur de la source                   | Code                 | Réaction                                                                   |
| ------------------------------------- | -------------------- | -------------------------------------------------------------------------- |
| Limite dépassée (429)                 | `rate_limited`       | Nouvel essai à l'intervalle allongé (×2 par échec)                         |
| Erreur 5xx                            | `server`             | Idem                                                                       |
| Délai dépassé / réseau                | `timeout`, `network` | Idem                                                                       |
| Jeton refusé (401/403)                | `token_rejected`     | **Arrêt immédiat**, aucune nouvelle tentative, audit `sync.token_rejected` |
| Erreur GraphQL, réponse illisible     | `schema_changed`     | **Pause sans sonde** : la source a changé, reprise manuelle                |
| Événement introuvable ou devenu privé | `source_not_found`   | Pause, sonde après 15 min                                                  |
| Événement trop grand                  | `too_large`          | Pause sans sonde                                                           |
| Erreur interne                        | `internal`           | Nouvel essai                                                               |

**Disjoncteur** : il s'ouvre au **5e échec consécutif** (statut `paused`, audit `sync.paused`). Après **15 min** il est semi-ouvert : une seule passe d'essai (sonde). Si elle réussit, la synchronisation repart (`sync.resumed`) ; si elle échoue, on rouvre pour 15 min. L'administrateur peut toujours **reprendre à la main** avec `POST /tournaments/:id/sync/run` ou en réactivant.

Les messages d'erreur exposés sont **écrits par la plateforme** (`SYNC_ERROR_MESSAGES`), jamais recopiés de la source.

## Règles d'application

Tout passe par la même transaction que l'import : ajout d'un `ResultEvent`, puis `recompute` (arbre, statuts, points des pronostics).

- **Résultat nouveau ou modifié** : `ResultEvent` `SYNCED` (`actorId` vide, `source = STARTGG`). Une correction qui change un vainqueur invalide les pronostics et matchs suivants comme une correction interne (#49). Un avertissement `result_invalidated` est ajouté.
- **Résultat retiré par la source** (set repassé « en cours ») : `ResultEvent` `VOIDED`. Le match n'a plus de résultat, ses points repassent à `null` et il reste **au moins en cours**.
- **Jamais rouvert** (#54) : un match commencé ne revient jamais à « à venir », même si la source le dit. `startedAt` n'est jamais effacé. Un match commencé sans heure de début reçoit **l'heure du serveur**. Si une nouvelle heure prévue rouvrait des pronostics déjà verrouillés, `startedAt` est fixé à l'heure du serveur.
- **Nouveaux sets, phases, inscrits** : créés (une nouvelle phase est ajoutée **après** les existantes).
- **Statut, horaires, BO, seeds, emplacements, manches, personnages et cartes** : mis à jour. Les choix de statistiques ne sont ajoutés que s'ils manquent.
- **Pseudo modifié** : mis à jour, sauf pour un participant **anonymisé**, qui n'est jamais renommé.
- **Suppressions** (vues seulement par une passe complète) :
  - set sans pronostic ni historique : supprimé ;
  - set avec pronostics ou historique : **conservé**, marqué `sourceRemovedAt`, fermé aux pronostics, mis à l'écart (numéro négatif). Son résultat est retiré (`VOIDED`, points `null`) ;
  - inscrit retiré : renommé « Participant retiré n », `sourceRemovedAt` ;
  - toujours signalé (`set_removed`, `participant_removed`), **jamais silencieux**.
- **Garde-fou** : si plus de la moitié des sets ou des inscrits disparaissent d'un coup, rien n'est retiré et l'alerte `suspicious_removal` est levée. C'est plus probablement une réponse partielle qu'une vraie suppression.
- **Aucun changement** : aucune écriture de domaine. Seule la ligne `TournamentSync` (dernier succès, compteurs) est mise à jour.
- **Audit** : uniquement les **changements d'état** (`sync.enabled`, `sync.disabled`, `sync.paused`, `sync.resumed`, `sync.token_rejected`, `sync.finished`), jamais chaque passe. Les entrées automatiques ont un `actorId` vide.

## Routes (administrateurs)

| Route                            | Rôle                                                                                                                             | Codes                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `GET /tournaments/:id/sync`      | Statut : état, fenêtre, dernier succès, prochaine passe, échecs, disjoncteur, requêtes, cache, avertissements, mention d'origine | 200, 401, 403, 404, 429                |
| `PUT /tournaments/:id/sync`      | `{ enabled, forceWindow?, intervalSeconds? }` : activer, régler, arrêter (idempotent)                                            | 200, 400, 401, 403, 404, 409, 429, 503 |
| `POST /tournaments/:id/sync/run` | Passe immédiate (une par minute au plus), reprise manuelle                                                                       | 202, 401, 403, 404, 409, 429, 503      |

Exemple de statut :

```json
{
  "tournamentId": "cm…",
  "enabled": true,
  "status": "running",
  "scheduler": "available",
  "circuit": "closed",
  "intervalSeconds": 60,
  "window": {
    "opensAt": "2026-11-28T08:30:00.000Z",
    "closesAt": "2026-11-28T20:00:00.000Z",
    "hardStopAt": "2026-11-29T18:00:00.000Z"
  },
  "lastSuccessAt": "2026-11-28T12:01:00.000Z",
  "nextRunAt": "2026-11-28T12:02:00.000Z",
  "consecutiveFailures": 0,
  "lastError": null,
  "requests": {
    "lastRun": 2,
    "total": 41,
    "syncBudgetPerMinute": 40,
    "adminReservedPerMinute": 20,
    "estimatedPerMinute": 2.5
  },
  "cache": { "hitsLastRun": 0, "staleServedAt": null, "staleAgeSeconds": null },
  "warnings": [],
  "source": "startgg",
  "sourceUrl": "https://www.start.gg/tournament/…/event/…",
  "attribution": "Données provenant de start.gg"
}
```

Statuts : `inactive`, `running`, `waiting_retry`, `paused`, `token_rejected`, `finished`. **503** veut dire que le connecteur n'est pas configuré (pas de jeton) ou que le planificateur (Redis) est injoignable. Le reste de l'API fonctionne, et le statut reste lisible (`scheduler: "unavailable"`).

## Configuration

Toutes les variables sont **facultatives** et non secrètes ; elles sont validées par zod au démarrage, et une valeur invalide arrête l'API avec un message qui nomme la variable. Elles sont listées, commentées, dans `.env.example`.

| Variable                        | Défaut                    | Rôle                                                           |
| ------------------------------- | ------------------------- | -------------------------------------------------------------- |
| `SYNC_WINDOW_BEFORE_MINUTES`    | 30                        | Ouverture avant le début prévu                                 |
| `SYNC_WINDOW_AFTER_MINUTES`     | 120                       | Fermeture après la fin prévue                                  |
| `SYNC_MAX_OVERRUN_HOURS`        | 24                        | Arrêt dans tous les cas après la fin prévue                    |
| `SYNC_INTERVAL_LIVE_SECONDS`    | 60                        | Intervalle avec un match en cours                              |
| `SYNC_INTERVAL_IDLE_SECONDS`    | 300                       | Intervalle de base par défaut                                  |
| `SYNC_INTERVAL_MIN_SECONDS`     | 30                        | Borne basse                                                    |
| `SYNC_INTERVAL_MAX_SECONDS`     | 900                       | Borne haute (aussi après des échecs)                           |
| `SYNC_FULL_PASS_MINUTES`        | 15                        | Période des passes complètes                                   |
| `SYNC_INCREMENTAL`              | true                      | Passes légères (false : toujours complètes)                    |
| `SYNC_CURSOR_OVERLAP_SECONDS`   | 120                       | Recouvrement du curseur (horloges décalées)                    |
| `SYNC_BUDGET_PER_MINUTE`        | 40                        | Part de la synchronisation (le reste des 60 : admin)           |
| `SYNC_CAPACITY_RATIO`           | 0.66                      | Part de ce budget planifiable                                  |
| `SYNC_MAX_TOURNAMENTS`          | 5                         | Tournois synchronisés en même temps                            |
| `SYNC_MANUAL_RUN_MIN_SECONDS`   | 60                        | Délai entre deux passes manuelles                              |
| `SYNC_STARTUP_STAGGER_SECONDS`  | 10                        | Étalement de la reprise au démarrage                           |
| `SYNC_LOCK_TTL_SECONDS`         | 300                       | Bail du verrou d'un tournoi                                    |
| `SYNC_BACKOFF_BASE_MS`          | 2000                      | Attente de base                                                |
| `SYNC_BACKOFF_FACTOR`           | 2                         | Facteur                                                        |
| `SYNC_BACKOFF_MAX_MS`           | 30000                     | Plafond                                                        |
| `SYNC_BACKOFF_JITTER`           | 0.5                       | Part aléatoire de l'attente                                    |
| `SYNC_BACKOFF_MAX_ATTEMPTS`     | 4                         | Essais par requête                                             |
| `SYNC_RETRY_AFTER_MAX_MS`       | 60000                     | Plafond d'un `Retry-After`                                     |
| `SYNC_CIRCUIT_FAILURES`         | 5                         | Échecs avant l'ouverture du disjoncteur                        |
| `SYNC_CIRCUIT_COOLDOWN_MINUTES` | 15                        | Délai avant la sonde                                           |
| `SYNC_CACHE_*_SECONDS`          | 600 / 1800 / 20 / 60 / 15 | Fraîcheur : structure / settled / live / preview / not_found   |
| `SYNC_CACHE_STALE_MAX_SECONDS`  | 600                       | Âge maximal d'une copie périmée servie en plus de la fraîcheur |
| `SYNC_CACHE_MAX_ENTRIES`        | 2000                      | Nombre d'entrées                                               |
| `SYNC_CACHE_MAX_ENTRY_BYTES`    | 1048576                   | Taille d'une entrée                                            |

Le jeton reste celui de #56 (`STARTGG_API_TOKEN`, lu par `loadStartggConfig`). Aucune nouvelle variable secrète.

## Exploitation

- **Redis est nécessaire à la tâche** (BullMQ, verrou, cache, limiteur partagé). S'il est injoignable, l'API démarre et répond, et les routes de lecture fonctionnent. L'activation et la passe manuelle répondent 503, et le statut affiche `scheduler: "unavailable"`. À la reconnexion, les synchronisations actives reprennent toutes seules, avec un démarrage étalé. Note : aujourd'hui, `main.ts` attend Redis pour l'adaptateur Socket.IO (#45). Ce point est antérieur à #57 et à revoir avec le pôle temps réel.
- **Sans Redis configuré** (URL vide ou domaine `.invalid`, comme dans les tests) : versions en mémoire, un seul processus.
- **Journaux** structurés (`StartggSync`) : identifiant du tournoi, mode (léger/complet), durée, requêtes, cache, âge de la copie périmée, résultat et code d'erreur. Ils ne contiennent **jamais** de jeton, de pseudo ni de corps de réponse.
- **Upstash gratuit** (500 000 commandes par mois) : le worker lit la file toutes les 30 s au plus, et ne tourne que s'il y a une synchronisation active. À surveiller pendant la démo. Constantes à régler avec le pôle hébergement.
- **Render gratuit** : une instance qui s'endort suspend les tâches. La reprise au réveil est automatique et étalée.
- **Staging** : recommandation, ne pas y fournir de jeton start.gg (un seul jeton par produit, C5). Les routes répondent alors 503.

## Lien avec les conditions de start.gg

| Point                   | Ce que fait la synchronisation                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| C2                      | Mêmes requêtes en liste blanche que l'import, plus `EventSetsUpdatedSince` (mêmes champs) ; seulement les sets modifiés : moins de données        |
| C3                      | Uniquement les événements **déjà importés** par un administrateur, pendant leur fenêtre ; aucun parcours du catalogue ; recherche jamais en cache |
| C5                      | Un seul jeton ; limiteur partagé par toutes les instances, sous 75 % de la limite ; part admin réservée ; jamais de contournement                 |
| C6                      | Passes légères, cache, regroupement, intervalle allongé après échec, disjoncteur, arrêt automatique ; aucun test n'appelle le réseau              |
| C10                     | Mention d'origine et lien dans le statut et sur chaque lecture                                                                                    |
| C11                     | Jeton jamais dans les journaux, les tâches, le cache ni les réponses (test dédié)                                                                 |
| C12                     | **Données tenues à jour** : corrections, suppressions et retraits répercutés ; cache vidé à la purge et à l'anonymisation                         |
| C1, C4, C7, C8, C9, C13 | Inchangés par rapport à l'import ([guide](guide.md#conditions-dutilisation-de-startgg-c1-à-c13))                                                  |

## Tests

`apps/api/test/sync/` (Vitest, hors ligne, temps virtuel, `useNoNetwork`) :

- `sync.units.test.ts` : configuration, fenêtre, intervalle, coût et capacité, classement des erreurs, disjoncteur, limiteur à deux parts, attente avec gigue et `Retry-After`, planificateur et verrou en mémoire, cache borné et invalidable, cache du client (fraîcheur, regroupement, copie périmée, jeton jamais masqué, recherche jamais en cache) ;
- `sync.e2e.test.ts` : routes (401, 403, 404, 400, 409, 429, 503, OpenAPI), passe identique sans écriture, passe légère puis passe finale et arrêt, set inconnu vers passe complète, `VOIDED`, suppressions conservées ou retirées, garde-fou, pseudos et anonymisation, jamais de réouverture, jeton refusé, disjoncteur et sonde, pause sans sonde et reprise manuelle, chevauchement, reprise étalée, purge, secrets (journaux espionnés, tâches, cache, réponses).

Les tests de #35, #49, #52, #54, #55, #56 et #58 passent **sans modification**.
