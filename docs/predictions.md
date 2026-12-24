# Pronostics et Pick'em

## Pronostics

| Sorte de pronostic | Contenu                          | Verrouillage                                            |
| ------------------ | -------------------------------- | ------------------------------------------------------- |
| Match par match    | Vainqueur, score exact en option | Au plus tôt de `Match.startedAt` et `Match.scheduledAt` |
| Arbre complet      | Tous les vainqueurs d'une phase  | Au début de la phase (verrou de phase, #54)             |

L'administrateur choisit, phase par phase, laquelle est acceptée : voir « Mode de pronostic d'une phase (#53) ».

Le verrouillage est vérifié par l'API sur l'horloge du serveur : un pronostic envoyé après le début est refusé, quel que soit l'affichage côté client. Un résultat importé par fichier (#47) passe par la même saisie (#35) : il pose le même verrou et résout les pronostics de la même façon (voir [import.md](import.md#résultats--même-mécanique-que-la-saisie)) ; un tournoi créé depuis un fichier est interne.

### Pronostic match par match (#52)

Tout utilisateur connecté (administrateur, joueur ou spectateur) pronostique un match en duel : le **vainqueur** (identifiant d'un des deux participants de `Match.slots`) et, s'il le veut, le **score exact**. Le pronostic est **modifiable jusqu'au début du match** ; il y a une seule ligne `Prediction` par utilisateur et par match.

**Score** : une paire de manches **dans l'ordre des emplacements** (`[2, 1]` : l'emplacement 0 gagne 2 manches à 1 ; `[0, 2]` : l'emplacement 1 gagne 2-0), stockée `"2-1"` (voir « Ce que contient un pronostic » plus bas). Elle doit être possible pour le BO (`parsePredictedScore`) et donner la victoire au vainqueur choisi. Absente ou `null` : pas de score. En BO1, `[1, 0]` ou `[0, 1]` est accepté mais ne rapporte pas de bonus.

**Règle de verrouillage** : voir « Verrouillage des pronostics (#54) » plus bas. En bref, un match est **ouvert** si ses deux participants sont connus, si ce n'est pas un exempt, si son statut est `scheduled` ou `called`, et si l'heure du serveur est **strictement avant** le plus tôt de `startedAt` et `scheduledAt`.

**Tournoi importé** (start.gg, `readOnly`) : ses résultats viennent de la source, mais il est **pronostiquable** comme un tournoi interne. **Tournoi sur invitation** (`isPublic` faux) : 404, comme un match inexistant, pour ne rien divulguer (même règle que la répartition du public et le temps réel). **Visibilité** : chaque route ne lit et n'écrit que les pronostics de l'utilisateur de la session ; ceux des autres ne sont visibles qu'après verrouillage, par la répartition du public et les pronostics des amis.

| Route                                  | Rôle                                                                        | Codes                        |
| -------------------------------------- | --------------------------------------------------------------------------- | ---------------------------- |
| `PUT /matches/:id/prediction`          | Crée ou remplace mon pronostic                                              | 200, 400, 401, 404, 409      |
| `GET /matches/:id/prediction`          | Mon pronostic, avec l'état du match (ouvert ou non, raison, verrouillage)   | 200, 401, 404                |
| `GET /predictions/me?tournamentId=`    | Mes pronostics, triés par date du match (début réel, sinon heure planifiée) | 200, 400, 401                |
| `GET /stages/:stageId/prediction-lock` | État de verrouillage d'une phase (#54)                                      | 200, 401, 404                |
| `POST /matches/:id/start`              | Lance un match (administrateur, #54)                                        | 200, 400, 401, 403, 404, 409 |

```http
PUT /matches/clxmatch1/prediction
{ "winnerId": "clxequipe1", "score": [2, 1] }

200
{
  "matchId": "clxmatch1",
  "winnerId": "clxequipe1",
  "score": [2, 1],
  "points": null,
  "createdAt": "2026-12-14T17:02:11.000Z",
  "updatedAt": "2026-12-14T17:40:05.000Z",
  "lock": {
    "open": true,
    "reason": null,
    "locksAt": null,
    "code": "OUVERT",
    "lockAt": "2026-12-14T18:30:00.000Z"
  }
}
```

| Code | Cas                                                                                                   | Message (exemple)                                                            |
| ---- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 400  | `winnerId` absent ou hors du match, score mal formé, impossible pour le BO ou qui fait gagner l'autre | `{ "field": "winnerId", "message": "Ce participant ne joue pas ce match." }` |
| 401  | Pas de session                                                                                        | « Connecte-toi pour continuer. »                                             |
| 404  | Match inconnu, tournoi sur invitation (ou, en `GET`, aucun pronostic de ma part)                      | « Match introuvable. »                                                       |
| 409  | Fermé : `code` donne la raison détaillée (table plus bas), `lockAt` l'instant du verrouillage         | « Pronostic fermé : le match a commencé. »                                   |

Renvoyer le même corps ne change que `updatedAt` ; `createdAt` ne change jamais. Code : `apps/api/src/predictions/match-predictions.*.ts`. Tests : `apps/api/test/match-predictions.e2e.test.ts` (dépôt en mémoire, horloge fixée) et `predictions.postgres.test.ts` (vrai PostgreSQL, concurrence).

### Verrouillage des pronostics (#54)

**Une seule règle.** `getPredictionLock` (`packages/engine/src/prediction-lock.ts`) est une fonction pure : elle reçoit le match (ou les matchs d'une phase) et l'heure du serveur `now`, et elle renvoie `{ open, reason, lockAt }`. Dans l'API, `lockOf()` (`match-predictions.service.ts`) est le **seul endroit** qui l'appelle pour un pronostic. Il sert à accepter une écriture et à afficher l'état d'un match. Les anciennes fonctions `predictionAvailability` et `isPredictionLocked` sont devenues de simples adaptateurs de cette règle.

**Match.** Le pronostic se verrouille au **plus tôt** de `startedAt` (début réel) et de `scheduledAt` (début prévu), en ne gardant que les dates renseignées. Exemple : un match prévu à 18 h 00 et lancé en avance à 17 h 55 ferme à 17 h 55 ; un match prévu à 18 h 00 mais en retard ferme quand même à 18 h 00. À l'instant exact c'est **fermé** (`now >= lockAt`) ; une milliseconde avant c'est ouvert. Les raisons sont testées dans cet ordre :

1. exempt ;
2. participant inconnu ;
3. statut : un match en direct, en litige, terminé ou forfait est fermé, même s'il n'a aucune date ;
4. date atteinte.

**Phase** (`GET /stages/:stageId/prediction-lock`, utilisé par l'arbre complet, #53). La phase commence au plus tôt de **toutes** les dates de ses matchs. Elle est fermée à cet instant, ou dès qu'un de ses matchs n'est plus planifié (en direct ou après), même sans date. Sans date et sans match commencé, elle est ouverte. Les **exempts sont ignorés**, leur date comme leur statut : un exempt est marqué « terminé » dès la génération de l'arbre, et sinon toute phase avec un exempt serait fermée d'avance.

| `code` (détaillé)         | `reason` (#52)         | Cas                                                | Message du 409                                                     |
| ------------------------- | ---------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `OUVERT`                  | `null`                 | Pronostic accepté                                  | —                                                                  |
| `DEBUT_REEL`              | `started`              | `startedAt` atteint (et c'est la date la plus tôt) | « Pronostic fermé : le match a commencé. »                         |
| `HEURE_PREVUE_ATTEINTE`   | `started`              | `scheduledAt` atteint (match en retard compris)    | « Pronostic fermé : l'heure prévue du début du match est passée. » |
| `MATCH_EN_DIRECT`         | `status`               | Statut `live`                                      | « Pronostic fermé : le match est en cours, en litige ou terminé. » |
| `MATCH_EN_LITIGE`         | `status`               | Statut `disputed`                                  | idem                                                               |
| `MATCH_TERMINE`           | `status`               | Statut `done`                                      | idem                                                               |
| `MATCH_ANNULE_OU_FORFAIT` | `status`               | Statut `forfeit`                                   | idem                                                               |
| `PARTICIPANTS_INCONNUS`   | `participants_unknown` | Un emplacement est vide                            | « Pronostic impossible : l'adversaire n'est pas encore connu… »    |
| `EXEMPT`                  | `bye`                  | Le match ne se joue pas                            | « Pronostic impossible : ce match est un exempt… »                 |
| `PHASE_COMMENCEE`         | —                      | Phase fermée (route de phase seulement)            | —                                                                  |

L'objet `lock` des routes de #52 contient `open`, `reason` et `locksAt` (contrat de #52, inchangé : `locksAt` est le début réel `startedAt`), plus `code` (raison détaillée) et `lockAt` (instant du verrouillage, le plus tôt des deux dates). Le corps du 409 contient `message`, `code` et `lockAt`. Une entrée invalide (date invalide, portée inconnue) lève `PredictionLockError`, avec un message en français : c'est un bogue de l'appelant, jamais une décision « fermé ».

**Horloge du serveur.** L'heure vient de `Clock` (`apps/api/src/common/clock.ts`), injectée : l'heure système en production, une heure fixée à la milliseconde dans les tests. La logique métier n'appelle jamais `new Date()` ni `Date.now()`, et le moteur ne lit aucune horloge. La règle ne compare que des instants (`getTime()`) : elle ne dépend ni du fuseau horaire du processus ni de l'heure d'été. C'est testé avec `TZ` à UTC, Europe/Paris et Pacific/Auckland, et autour des changements d'heure du 28/03/2027 et du 31/10/2027.

**Aucune confiance dans le client.** L'heure ne vient **jamais** de la requête. Sont ignorés pour toute décision de temps :

- les en-têtes `Date`, `X-Request-Time` et `X-Forwarded-*` ;
- les paramètres de requête (`?time=`, `?now=`) ;
- les cookies.

Le corps de `PUT /matches/:id/prediction` et de `POST /matches/:id/start` est strict : un champ inconnu (`now`, `submittedAt`, `clientTime`, `timestamp`, `startedAt`…) est **refusé** (400, « Champ inconnu. ») et rien n'est écrit. Aucune de ces valeurs, passée, future ou invalide, n'ouvre un pronostic fermé ni ne ferme un pronostic ouvert. L'heure affichée par le client sert seulement à l'affichage. Les réponses renvoient `serverTime` pour que le client corrige un éventuel décalage.

**Atomicité : transaction et verrou de ligne.**

- **Pronostic** : une seule transaction relit le match sous verrou partagé (`SELECT … FOR SHARE`), puis lit l'heure du serveur **après** l'obtention du verrou, applique la règle et écrit (upsert). Les pronostics d'un même match ne s'attendent pas entre eux.
- **Lancement** : `POST /matches/:id/start` verrouille l'étape puis le match en exclusif (`FOR UPDATE`), dans le même ordre que la saisie d'un résultat, ce qui évite tout interblocage. Il attend donc la fin des pronostics en cours, et les pronostics suivants attendent sa validation, puis relisent un match « en direct » et sont refusés.
- **Invariant garanti** : aucun pronostic n'a un `updatedAt` postérieur ou égal au `startedAt` du match. Pour couvrir le cas où les deux tombent dans la même milliseconde, `startedAt` vaut `max(heure du serveur, dernier updatedAt du match + 1 ms)`.

**Garde-fou structurel.** Le test `apps/api/test/prediction-writes.guard.test.ts` lit le code de l'API et échoue s'il trouve une écriture dans `Prediction` hors des deux chemins permis :

- l'upsert du service de pronostics, sous la règle ;
- la mise à jour des **points** par le recalcul.

Il détecte les appels Prisma (`create`, `update`, `upsert`, `delete`…, accès par crochets compris) et le SQL brut, et il compte les appels exactement, si bien qu'un futur endpoint ne peut pas contourner le verrouillage sans le faire échouer. Un test plutôt qu'une règle ESLint : il tourne dans `pnpm test`, avec un auto-test qui prouve qu'un faux `prediction.update` est bien détecté.

**Lancement d'un match.** `POST /matches/:id/start` est réservé aux administrateurs, avec un corps vide. La route passe le statut à `live`, renseigne `startedAt` avec l'horloge du serveur et écrit une entrée « match.started » au journal d'audit (acteur, avant, après), le tout dans une seule transaction. Réponses :

- **409** si le match est déjà commencé, en litige ou terminé, s'il attend un participant, si c'est un exempt, ou s'il appartient à un tournoi importé en lecture seule ;
- **404** si le match est inconnu ;
- **401 / 403** sans session ou sans les droits.

Un second appel renvoie 409 et ne modifie pas `startedAt`.

**Pas de tâche planifiée.** Le verrouillage est **calculé à chaque requête** à partir de l'état du match et de l'heure du serveur. Aucun job (BullMQ ou autre) ne « ferme » les pronostics à l'heure dite. Il n'y a donc aucun état à rattraper après un redémarrage ou une panne de Redis, et un changement de `scheduledAt` prend effet immédiatement.

**Limites connues.**

- **Décalage d'horloge entre instances.** Chaque instance de l'API lit sa propre horloge système, synchronisée par NTP (écart habituel : quelques millisecondes). Avec plusieurs instances, deux requêtes à la même milliseconde peuvent être jugées un peu différemment aux bornes. Le lancement d'un match reste protégé par le verrou de ligne. Lire l'heure de PostgreSQL (`clock_timestamp()`) dans la transaction supprimerait ce décalage, mais il faudrait une horloge asynchrone et un aller-retour SQL de plus à chaque écriture, et les tests ne pourraient plus fixer l'heure. Ce n'est pas retenu tant que l'API tourne sur une seule instance (Render, ADR 0004).
- La saisie d'un résultat (#35) date encore `startedAt` avec l'heure système directement, et non avec `Clock` : c'est la même horloge en production.
- La répartition du public et les pronostics des amis jugent encore « verrouillé » sur `startedAt` et le statut seulement : un match fermé par `scheduledAt` n'y apparaît qu'à son lancement. Rien n'est révélé trop tôt.
- Le test de concurrence sur un vrai PostgreSQL (`prediction-lock.postgres.test.ts`) est sauté sans `TEST_DATABASE_URL` : la CI n'a pas de service PostgreSQL.

Code : `packages/engine/src/prediction-lock.ts`, `apps/api/src/predictions/match-predictions.service.ts`, `apps/api/src/matches/match-start.*.ts`. Tests : `packages/engine/src/prediction-lock.test.ts`, `apps/api/test/prediction-lock.e2e.test.ts`, `prediction-lock.postgres.test.ts`, `prediction-writes.guard.test.ts`.

### Planification et verrou (#46)

**Invariant : un changement d'horaire ne rouvre jamais un pronostic verrouillé.** Sans précaution, reculer un match de 14:00 à 16:00 à 14:10 rouvrirait ses pronostics alors que le public a pu voir le début du match. #46 ajoute donc une colonne **`Match.lockedAt`**, un verrou **figé** et monotone :

- le verrou effectif devient `min(startedAt, scheduledAt, lockedAt)` (moteur : `predictionLockOf`) ;
- **avant** toute écriture de `scheduledAt` (match, tour, décalage, lot), le serveur appelle `freezePredictionLock({ now, match })` (moteur, pur) : si le verrou actuel est **déjà atteint**, il est recopié dans `lockedAt`, qui ne recule plus jamais.

| Heure du serveur | Action de l'admin | `scheduledAt` | `lockedAt` | Pronostics                          |
| ---------------- | ----------------- | ------------- | ---------- | ----------------------------------- |
| 13:00            | fixe 14:00        | 14:00         | —          | ouverts jusqu'à 14:00               |
| 13:30            | recule à 16:00    | 16:00         | —          | ouverts jusqu'à 16:00 (pas atteint) |
| 13:40            | avance à 14:00    | 14:00         | —          | ouverts jusqu'à 14:00               |
| 14:10            | recule à 16:00    | 16:00         | **14:00**  | **fermés** (figé à 14:00)           |
| 14:20            | retire l'horaire  | null          | 14:00      | fermés                              |

Un horaire **avancé** avance le verrou (c'est `scheduledAt`, toujours lu). Les pronostics d'arbre (#53) suivent la même règle : la phase se verrouille au plus tôt des verrous de ses matchs. L'appel d'un match ([schedule.md](schedule.md)) ne change rien au verrou ; seul le lancement (#54) fixe `startedAt`. Les matchs existants ont `lockedAt` null : leur verrou est exactement celui de #54.

Tests : `packages/engine/src/prediction-lock-frozen.test.ts`, `apps/api/test/notifications.e2e.test.ts` (« invariant »).

### Matchs importés (#56)

Un tournoi importé depuis start.gg est en **lecture seule**, mais on peut pronostiquer dessus ([guide des connecteurs](connectors/guide.md#comportement-dun-tournoi-importé)).

- Même règle de verrouillage : `getPredictionLock` sur `startedAt` et `scheduledAt`, comparés à l'horloge du serveur. `scheduledAt` vient de l'heure prévue à la source (`Set.startAt`), `startedAt` de son heure de début réelle.
- Un match **en cours, terminé ou forfait** à la source sans heure de début reçoit `startedAt` = l'heure du serveur à l'import : il est fermé aux pronostics. On ne peut donc jamais pronostiquer un résultat déjà connu.
- Un match qui n'a pas commencé reste ouvert jusqu'à son heure prévue ou son début.
- Les résultats importés deviennent des `ResultEvent` `IMPORTED`, et les points sont attribués par le **même recalcul** que pour une saisie interne. Pour ces événements seulement (`IMPORTED`, `SYNCED`), la liste des manches peut être vide : start.gg donne parfois le score sans détailler les manches.
- **Synchronisation (#57)** : les nouveaux résultats et les corrections de la source deviennent des événements `SYNCED`. Le recalcul met à jour les points, comme après une correction (#49). Un résultat retiré par la source (set repassé « en cours ») ou un set supprimé à la source alors qu'il a des pronostics donne un événement `VOIDED` : le match n'a plus de résultat, et les points de ses pronostics repassent à `null`. Un set supprimé est conservé s'il a des pronostics, fermé aux pronostics, et jamais supprimé en silence.
- **Jamais rouvert** : un match commencé ne revient jamais « à venir », même si la source le dit. `startedAt` n'est jamais effacé, et un match commencé sans heure de début reçoit l'heure du serveur. Voir [connectors/sync.md](connectors/sync.md#règles-dapplication).

### Attribution des points (recalcul)

Les points ne sont pas écrits par une route à part : ils font partie de l'**état dérivé**, réécrit par l'unique chemin du recalcul (`StageRecomputeService.recompute`, [ADR 0005](adr/0005-recalcul-par-evenements.md)), dans la même transaction que la saisie ou la correction. Pour chaque match réécrit, `planPredictionPoints` (`apps/api/src/matches/prediction-points.ts`) calcule `Prediction.points` avec `scorePrediction` et le barème de l'étape (`Stage.settings.predictionScoring`, défaut sinon). Un match qui n'est plus résolu (résultat invalidé par une correction) remet ses points à `null` ; un pronostic jamais résolu garde `null`, jamais 0. Seuls les points qui changent sont écrits. Un barème invalide dans les réglages fait échouer la saisie (409) plutôt que d'appliquer le barème par défaut en silence.

Exemple, 4 équipes, BO3, barème par défaut. Demi-finale A contre B, A gagne 2-1 :

| Pronostic                 | Points          |
| ------------------------- | --------------- |
| A, score `[2, 1]`         | 10 + 5 = **15** |
| A, sans score             | **10**          |
| B, score `[1, 2]`         | **0**           |
| Finale (pas encore jouée) | `null`          |

La finale est jouée ; un pronostic juste sans score y vaut **15** (tour 2 : 10 + 5). Puis l'administrateur corrige la demie : B gagne 2-1. Le recalcul donne 0, 0 et **15** aux trois pronostics de la demie, et la finale, qui n'oppose plus les participants qui l'ont jouée, est invalidée : ses pronostics repassent à `null`.

Limite : seuls les matchs réécrits par un recalcul sont recomptés. Un pronostic ajouté directement en base sur un match déjà terminé (données de démonstration) n'est compté qu'au prochain changement de ce match.

### Mode de pronostic d'une phase (#53)

Chaque phase (`Stage.predictionMode`) a un mode, choisi par un administrateur **avant son début** :

| Mode      | Pronostic match par match (#52)  | Pronostic d'arbre complet | Points de la phase                   |
| --------- | -------------------------------- | ------------------------- | ------------------------------------ |
| `MATCH`   | accepté (verrou de chaque match) | refusé (409 `MODE_MATCH`) | points de match                      |
| `BRACKET` | refusé (409 `MODE_ARBRE`)        | accepté (verrou de phase) | points d'arbre                       |
| `BOTH`    | accepté (verrou de chaque match) | accepté (verrou de phase) | points de match **+** points d'arbre |

- `MATCH` est le **défaut** (valeur par défaut de la colonne) : sans action de l'administrateur, tout se comporte comme avant #53.
- `GET /stages/:stageId/prediction-mode` (public) : mode, format, `bracketAvailable` et verrou de la phase. Le mode figure aussi dans les phases d'un tournoi et dans `GET /stages/:stageId/matches` (`predictionMode`).
- `PUT /stages/:stageId/prediction-mode { "mode": "BOTH" }` (administrateur). Refus **409** :
  - `PHASE_COMMENCEE` : la phase est verrouillée (`getPredictionLock`, portée phase) : le mode est **figé** ;
  - `FORMAT_SANS_ARBRE` : `BRACKET` ou `BOTH` sur des poules, une ronde suisse ou un FFA ;
  - `PHASE_NON_GENEREE` : `BRACKET` ou `BOTH` avant la génération des matchs (participants inconnus) ; c'est le cas des phases suivantes tant qu'elles ne sont pas générées depuis leurs qualifiés (`POST /stages/{stageId}/generate`, #43) ;
  - `PRONOSTICS_EXISTANTS` : le nouveau mode exclut une source qui a déjà des pronostics sur la phase (passer en `BOTH` les garde). Aucun pronostic n'est jamais supprimé ni ignoré en silence.
- Renvoyer le mode déjà en place ne change rien. Chaque changement est inscrit au journal d'audit : `stage.predictionMode.changed` (acteur, `stage:<id>`, ancien et nouveau mode), dans la même transaction.
- **Tournoi importé** (lecture seule) : changement **autorisé**, car c'est un réglage de la plateforme, pas une donnée de la source.
- Concurrence : le changement de mode verrouille la phase en écriture ; les pronostics (de match comme d'arbre) la verrouillent en lecture partagée. Un pronostic ne peut donc pas se glisser entre le comptage et le changement.

### Pronostic d'arbre complet (#53)

Avant le début d'une phase à élimination (simple ou double), l'utilisateur choisit **le vainqueur de chaque match**, de la première ronde à la finale. Un seul pronostic par utilisateur et par phase (`BracketPrediction`, unique sur utilisateur + phase).

**Saisie de toute la phase** : `PUT /stages/:stageId/bracket-prediction { "picks": [{ "matchId", "winnerTeamId" }, …] }` remplace **d'un coup** tous mes choix (idempotent ; `createdAt` ne change jamais). Conditions, toutes vérifiées par le serveur dans une transaction qui relit la phase sous verrou :

1. phase visible (tournoi sur invitation : 404) ;
2. phase **strictement avant son verrou** (#54, portée phase, horloge du serveur : à l'instant exact, c'est fermé ; un match lancé ferme aussi la phase) : sinon 409 `PHASE_COMMENCEE` ;
3. mode `BRACKET` ou `BOTH` : sinon 409 `MODE_MATCH` ;
4. phase à élimination avec matchs générés : sinon 409 `FORMAT_SANS_ARBRE` ou `PHASE_NON_GENEREE` ;
5. choix valides d'après la simulation (ci-dessous) : sinon **400** avec la liste `picks` des choix refusés, rien n'est enregistré.

**Saisie partielle** : acceptée. La réponse donne `completeness` (`picked`, `expected`, `complete`, `missingMatchIds`) ; une case vide rapporte 0 point.

`GET /stages/:stageId/bracket-prediction` : mes choix, l'arbre simulé (participants hypothétiques, tour effectif et valeur de chaque match), le champion pronostiqué, la complétude, les points d'arbre détaillés une fois les résultats connus, le résumé par source (`summary`) et les avertissements. `DELETE` le supprime, seulement avant le verrou (204, puis 409). Toutes les routes ne lisent et n'écrivent que le pronostic de l'utilisateur de la session : **aucune route de #53 ne montre le pronostic d'un autre**.

#### Simulation et validation (moteur)

`simulateBracketPicks` (`packages/engine/src/bracket-prediction.ts`, pur) rejoue mes choix **comme s'ils étaient des résultats** :

- étape interne : l'arbre du moteur reconstruit depuis la base (`rebuild`), puis **`applyResults` / `applyDoubleResults`**, les mêmes fonctions que pour les vrais résultats. Les exempts avancent seuls, le perdant choisi d'un match des gagnants descend dans l'arbre des perdants, la grande finale et le reset suivent les règles du format ;
- étape importée : la structure de la source n'est jamais régénérée ; la simulation suit les liens des emplacements (`from` = match d'origine, `fromResult` = son vainqueur ou son perdant). Un test vérifie qu'elle donne **exactement** le même arbre que le moteur sur les arbres internes.

Validation : chaque choix est vérifié sur l'arbre simulé par les choix **précédents** (dans l'ordre de l'arbre, pas de la liste). Une erreur par choix, code et message en français :

| Code                   | Cas                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `unknown_match`        | match absent de la phase                                                                       |
| `bye_match`            | choix sur un exempt (il ne se joue pas)                                                        |
| `duplicate_pick`       | deuxième choix sur un même match                                                               |
| `team_not_in_match`    | l'équipe ne joue pas ce match d'après mes choix (choix contradictoires), ou plus dans la phase |
| `participants_unknown` | un emplacement attend le vainqueur d'un match que je n'ai pas (validement) choisi              |
| `reset_not_reached`    | choix sur le reset alors qu'il n'a pas lieu d'après mes choix                                  |

Un choix refusé ne propage rien : les choix qui en dépendent reçoivent `participants_unknown`.

Exemple, élimination simple à 4 (demies t1–t4 et t2–t3) : `[t4 gagne demie 1, t2 gagne demie 2, t1 gagne la finale]` → la finale simulée est t4–t2, le troisième choix est refusé (`team_not_in_match`).

Exemple, élimination double à 4 : si je fais gagner t4 contre t1 et t2 contre t3, le tour 1 des perdants simulé est t1–t3. **Reset** : attendu (et compté dans la complétude) seulement si le vainqueur que j'ai choisi pour la grande finale vient de l'arbre des perdants ; sinon il est `skipped` et un choix dessus est refusé (`reset_not_reached`).

#### Règle de notation

`scoreBracketPrediction` (moteur, pur) :

- **un choix est juste si l'équipe choisie est le vainqueur réel de CE match**, quel que soit son adversaire réel. Si l'équipe a été éliminée avant, elle ne peut pas gagner ce match : 0 ;
- un choix juste vaut les **points du tour** du barème de l'étape (#55, `predictionRoundPoints` sur `predictionRoundIndex`), sans bonus de score (un arbre ne contient que des vainqueurs). Même échelle que le pronostic match par match ;
- statut par choix : `correct` (points du tour), `wrong` (0), `pending` (pas encore joué, ou résultat invalidé par une correction : 0), `void` (forfait, set retiré de la source, reset qui n'a pas lieu, exempt : 0) ;
- total : somme des points, **`null` tant qu'aucun match choisi n'est résolu** (comme #55 : `null` ≠ 0). `max` : total si tous mes choix étaient justes.

Exemple chiffré, 8 équipes, barème par défaut (10 au tour 1, 15 au tour 2, 20 en finale), favoris partout (t1 champion), arbre complet : maximum 4 × 10 + 2 × 15 + 20 = **90**. Résultats : t1, t5 (surprise contre t4), t2, t3 au tour 1 ; t1 bat t5 et t2 bat t3 en demies ; t2 bat t1 en finale.

| Choix                   | Réel                     | Statut           | Points |
| ----------------------- | ------------------------ | ---------------- | ------ |
| Tour 1 : t1, t4, t2, t3 | t1, t5, t2, t3           | 3 justes, 1 faux | 30     |
| Demie 1 : t1            | t1 (contre t5 et non t4) | juste            | 15     |
| Demie 2 : t2            | t2                       | juste            | 15     |
| Finale : t1             | t2                       | faux             | 0      |
| **Total**               |                          |                  | **60** |

#### Attribution des points

Pas de route d'écriture des points : ils font partie de l'état dérivé, réécrit par l'**unique chemin** du recalcul (`StageRecomputeService.recompute`, ADR 0005), dans la **même transaction** que la saisie, la correction, l'import (#56) ou la synchronisation (#57). Après les points de match, `planBracketPoints` (`apps/api/src/matches/bracket-structure.ts`) recalcule tous les pronostics d'arbre de la phase depuis la **liste complète** des résultats appliqués et n'écrit que ceux qui changent (`points`, `pointsBreakdown`). Une correction recalcule, une invalidation remet le match à `pending` ; une erreur à mi-parcours annule tout.

#### Cumul en mode « les deux »

Les deux sources restent **indépendantes** : le pronostic de match garde son verrou par match, celui d'arbre le verrou de phase. Les points s'**additionnent**, avec le détail par source : `summary = { matchPoints, bracketPoints, total }`. Un même match bien vu rapporte donc des points dans chaque source : ce sont deux pronostics distincts, faits à des moments différents (avant la phase, puis avant le match).

#### Tournois importés et synchronisés

Pronostiquables en arbre comme un tournoi interne (simulation par les liens). Si la synchronisation change la structure (set retiré, inscrit remplacé, nouveau set), les choix devenus invalides sont **signalés** dans `warnings` (`match_removed`, `team_not_in_match`, `participants_unknown`…) à chaque lecture, **jamais supprimés** ; un choix sur un set retiré vaut `void` (0). Un nouveau set apparaît dans `missingMatchIds`. Un set retiré sans pronostic de match ni résultat est supprimé par la synchronisation même si un pronostic d'arbre le désignait : le choix devient `match_removed`.

#### Limites et points à valider avec l'équipe

- Formats sans arbre (poules, suisse, FFA) : pas de pronostic d'arbre ; pas de pronostic de classement final (hors périmètre).
- Phases non générées : refus 409 tant que la phase n'est pas générée depuis ses qualifiés (#43).
- Regénération d'une phase ou nouveau seeding (#43) : les identifiants de match sont conservés ; si des choix deviennent invalides, refus 409 `invalidation_required` (comptes de pronostics d'arbre et de match touchés) tant que `confirmInvalidation` n'est pas fourni ; avec, les choix sont signalés dans `warnings`, jamais supprimés. Voir [tournament-formats.md](tournament-formats.md#interactions-avec-les-corrections-49-et-les-pronostics-darbre-53).
- Points à valider : règle « juste si l'équipe gagne ce match » ; cumul par addition en mode `BOTH` (double comptage assumé) ; forfait importé = 0 (forfait interne et victoire d'office : voir [#45](#forfaits-et-disqualifications-45)) ; refus `PRONOSTICS_EXISTANTS` plutôt que pronostics ignorés.

### Saisie d'un arbre complet (web)

L'onglet « Pronostiquer » de l'arbre d'un tournoi (élimination simple) propose un groupe de boutons radio par match, tour après tour. Au clavier, Tab passe au match suivant et les flèches choisissent le vainqueur. Chaque vainqueur choisi remplit le match du tour suivant. Si on change d'avis, les pronostics des tours suivants qui dépendaient de l'ancien choix sont effacés. Le lecteur d'écran annonce chaque choix, ce qui a été effacé et la progression (`aria-live="polite"`). La logique est dans `apps/web/lib/tournament/bracket-picks.ts`. L'endpoint est désormais disponible : `PUT /stages/:stageId/bracket-prediction` (contrat `{ matchId, winnerTeamId }`, voir ci-dessus).

### Forfaits et disqualifications (#45)

- **Pronostic de match** : un forfait interne ou une victoire d'office (adversaire disqualifié) se note comme un match joué : le bon vainqueur gagne les **points du tour**, **jamais** le bonus de score exact (le score est une convention, pas un résultat). Un double forfait et les forfaits **importés** (start.gg) restent `cancelled` : aucun point.
- **Pronostic d'arbre** : un match gagné d'office est noté comme un match joué (issue `walkover`) ; un choix qui désigne une équipe disqualifiée reste enregistré, marqué `disqualified: true` dans le détail, et ne rapporte plus rien sur les matchs qu'elle ne joue pas.
- **Verrou** : un match qui passe au statut `forfeit` reçoit `startedAt` (horloge du serveur) s'il n'en avait pas : ses pronostics sont verrouillés.
- L'aperçu de disqualification compte les pronostics de match et d'arbre concernés.

## Répartition du public et pronostics des amis

Visibles **seulement après le verrouillage** du match, pour ne pas influencer les pronostics. La règle est appliquée par l'API (`isPredictionLocked` dans `packages/engine`, adaptateur de `getPredictionLock` sur `startedAt` et le statut) : un match encore ouvert n'apparaît tout simplement pas dans les réponses.

- `GET /tournaments/:id/predictions/crowd` (public) : pour chaque match verrouillé, le nombre de pronostics, la part de chaque participant (« 72 % voient Les Hiboux gagner ») et la répartition des scores exacts. Les pourcentages sont des entiers dont la somme fait 100 (`sharePercents`, méthode du plus fort reste). Les comptes sont agrégés par PostgreSQL (`groupBy`), ce qui tient avec des milliers de spectateurs sur un même match.
- `GET /tournaments/:id/predictions/friends` (connecté) : mon pronostic et ceux des membres de mes groupes d'amis (`FriendGroup`), avec les noms de mes groupes.

## Barème (configurable par l'administrateur)

Points par bonne réponse, bonus pour le score exact, points croissants à mesure qu'on avance dans l'arbre. Code : `packages/engine/src/prediction-scoring.ts` (fonctions pures, sans I/O). Tests : `prediction-scoring.test.ts`. Ce barème concerne les pronostics **match par match** ; celui de l'arbre complet viendra avec #53.

### Ce que contient un pronostic

| Colonne  | Sens                                                                                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `winner` | Identifiant du participant (joueur ou équipe) pronostiqué vainqueur, comme `PredictionInput.winnerId`                                                                                     |
| `score`  | Score exact facultatif « A-B » **dans l'ordre des emplacements** du match : A = manches de l'emplacement 0, B = manches de l'emplacement 1. `"1-2"` : l'emplacement 1 gagne 2 manches à 1 |

L'ordre des emplacements (et non « vainqueur en premier ») est celui du schéma, de `PredictionInput.score` dans `@lislestart/shared`, du mobile (`toSlotScore`) et du résultat réel (`gamesWon` de `ResultPayload`). Il évite aussi de confondre « A gagne 2-1 » et « B gagne 2-1 » dans la répartition du public par score exact, qui regroupe les pronostics sur la seule colonne `score`.

`parsePredictedScore(score, bestOf)` valide un score : deux entiers séparés par un tiret, un côté exactement à la majorité (⌈BO/2⌉ manches), l'autre en dessous. BO1 : `1-0` ou `0-1` ; BO3 : `2-0`, `2-1`, `1-2`, `0-2` ; BO5 : `3-0` à `3-2` et leurs symétriques. `3-0` en BO3, `1-1`, `2-2`, un texte libre ou une chaîne vide sont refusés avec un message en français.

### Calcul des points (`scorePrediction`)

| Situation                                           | Points                     |
| --------------------------------------------------- | -------------------------- |
| Mauvais vainqueur (même avec le score réel annoncé) | 0                          |
| Bon vainqueur                                       | points du tour             |
| Bon vainqueur et score exact (hors BO1)             | points du tour + bonus     |
| Match pas encore résolu                             | `null`, statut `pending`   |
| Match annulé ou gagné par forfait                   | `null`, statut `cancelled` |

- Il n'y a pas d'autre bonus : le total vaut toujours les points du tour, plus le bonus éventuel. Le détail (`breakdown`) donne le tour effectif, les points du tour, les points du vainqueur et le bonus obtenus.
- **BO1 : pas de bonus.** Le score s'y déduit du vainqueur, le bonus reviendrait à doubler les points du vainqueur.
- Le bonus exige un score valide pour le BO, qui donne la victoire au vainqueur pronostiqué et qui est égal au score réel. Un score incohérent (`3-0` en BO3, ou `1-2` avec l'emplacement 0 pronostiqué vainqueur) prive seulement du bonus, pas des points du vainqueur.
- Un pronostic sur un participant qui ne joue plus le match (après une correction en cascade) est un mauvais vainqueur : 0.
- `null` n'est jamais 0 : un pronostic non résolu ou annulé ne compte ni comme juste ni comme faux (badges, séries).

### Points croissants selon le tour

Le tour effectif vaut 1 au premier tour de l'arbre. Points d'un bon vainqueur au tour `t` :

| `progression.type` | Points du tour `t`              |
| ------------------ | ------------------------------- |
| `none`             | `winnerPoints`                  |
| `linear`           | `winnerPoints + step × (t − 1)` |
| `multiplier`       | `winnerPoints × factor^(t − 1)` |

Exemple chiffré, **8 participants** en élimination simple, BO3, barème par défaut (10 points, bonus 5, +5 par tour) :

| Tour                 | Matchs | Bon vainqueur | Avec score exact | Maximum du tour |
| -------------------- | ------ | ------------- | ---------------- | --------------- |
| 1 (quarts de finale) | 4      | 10            | 15               | 60              |
| 2 (demi-finales)     | 2      | 15            | 20               | 40              |
| 3 (finale)           | 1      | 20            | 25               | 25              |
| **Total de l'arbre** | 7      |               |                  | **125**         |

Avec `multiplier` de facteur 2, le même arbre donne 10, 20 et 40 points. `maxPredictionPoints(settings, tour, bestOf)` donne le maximum d'un match, `maxStagePredictionPoints` la somme sur une liste de matchs.

### Tour effectif (`predictionRoundIndex`)

Calculé à partir de ce que l'API a en base : le format de l'étape, `Match.round` et le nombre de tours `k` du bracket des gagnants (2^k places).

| Format              | Match                                | Tour effectif |
| ------------------- | ------------------------------------ | ------------- |
| Élimination simple  | tour `r`                             | `r`           |
| Élimination double  | gagnants, tour `r` (`round` = r)     | `r`           |
| Élimination double  | perdants, tour `j` (`round` = k + j) | ⌈j/2⌉ + 1     |
| Élimination double  | grande finale et reset               | k + 1         |
| Poules, suisse, FFA | tout match                           | 1             |

**Règle des perdants** : un match du bracket des perdants vaut le tour des gagnants qui a **le même nombre de participants encore en lice**. Le tour `j` des perdants en réunit taille / 2^⌈j/2⌉ ; le tour `r` des gagnants taille / 2^(r−1) ; l'égalité donne r = ⌈j/2⌉ + 1. Les tours des perdants vont donc par paires : chaque paire vaut un tour des gagnants.

Exemple, 8 participants (k = 3, numérotation de [tournament-formats.md](tournament-formats.md#numérotation-des-tours)) :

| Match                  | `round` | Tour effectif | Points (défaut) |
| ---------------------- | ------- | ------------- | --------------- |
| Gagnants T1, T2, T3    | 1, 2, 3 | 1, 2, 3       | 10, 15, 20      |
| Perdants T1, T2        | 4, 5    | 2             | 15              |
| Perdants T3, T4        | 6, 7    | 3             | 20              |
| Grande finale et reset | 8, 9    | 4             | 25              |

Propriété testée sur tous les matchs des arbres de 2 à 64 participants : **les points ne baissent jamais en avançant**, ni pour le vainqueur qui monte, ni pour le perdant qui descend (le perdant du tour `r` des gagnants tombe au tour 2r − 2 des perdants, de tour effectif `r`). La grande finale vaut un tour de plus que la finale des gagnants, et le reset la même valeur que la grande finale : c'est le même titre qui se joue.

Les poules, la ronde suisse et le FFA n'ont pas d'arbre : leurs matchs valent tous `winnerPoints`.

### Format JSON dans `Stage.settings`

Le barème est rangé sous la clé `predictionScoring` des réglages de l'étape :

```json
{
  "bestOf": 3,
  "predictionScoring": {
    "winnerPoints": 10,
    "exactScoreBonus": 5,
    "progression": { "type": "linear", "step": 5 }
  }
}
```

| Champ             | Valeurs                                                                                                  | Défaut                            |
| ----------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `winnerPoints`    | entier ≥ 0                                                                                               | 10                                |
| `exactScoreBonus` | entier ≥ 0                                                                                               | 5                                 |
| `progression`     | `{ "type": "none" }`, `{ "type": "linear", "step": n ≥ 0 }`, `{ "type": "multiplier", "factor": n ≥ 1 }` | `{ "type": "linear", "step": 5 }` |

`parsePredictionScoring(raw)` valide cette valeur et complète les champs absents (`predictionScoring` absent : barème par défaut). `step` et `factor` sont obligatoires avec leur type. Erreurs refusées, en français, avec le champ en cause (`PredictionScoringError`, `code` et `field`) :

- champ inconnu, à tous les niveaux : comme pour les autres réglages d'étape, une faute de frappe (`exactScoreBonnus`) ne doit pas appliquer en silence la valeur par défaut ;
- type de progression inconnu, valeur non numérique, non entière ou négative, facteur inférieur à 1 ;
- **dépassement** : un match du tour 11 (arbre de 1024 places, capacité maximale, avec grande finale) ne doit pas dépasser `Number.MAX_SAFE_INTEGER` points, bonus compris (exemple refusé : facteur 1000).

Les valeurs par défaut gardent des nombres lisibles (de 10 à 25 points sur un arbre de 8) et font compter une finale deux fois plus qu'un premier tour. Le bonus (5) reste inférieur au vainqueur : trouver le vainqueur compte plus que le score.

L'administrateur règle le barème d'une phase par `PUT /stages/:stageId/prediction-scoring` (#175, back-office « Pronostics et Pick'em ») avec le même objet (`winnerPoints`, `exactScoreBonus`, `progression`). Le corps passe par `parsePredictionScoring` : erreur **400** avec le message ci-dessus. Le barème est figé dès que la phase a commencé (premier match lancé ou verrouillé) : **409** `PHASE_COMMENCEE`, sous le même verrou de ligne que le mode, pour que des points déjà calculés ne changent pas d'échelle. Chaque changement est inscrit au journal d'audit (`stage.predictionScoring.changed`, avant et après). Le back-office envoie `progression` linéaire de 5 quand « Points croissants dans l'arbre » est coché, `none` sinon.

## Pick'em

| Modèle                          | Exemple                                | Données nécessaires                                |
| ------------------------------- | -------------------------------------- | -------------------------------------------------- |
| Le plus choisi                  | Carte la plus jouée                    | Statistique de type choix, relevée à chaque manche |
| Le meilleur sur une statistique | Le plus de kills, MVP                  | Statistique numérique ou joueur                    |
| Un total ou un nombre           | Matchs en manche décisive              | Résultats des matchs                               |
| Classement                      | Vainqueur, top 8, plus grosse surprise | Classement final et seeds                          |
| Oui / non                       | Un 3-0 en finale ?                     | Résultats des matchs                               |

Le constructeur ne propose que les questions réellement résolubles avec les données du tournoi. Si une donnée manque à la fin, la question est annulée et les participants sont prévenus.

### Questions, sujets et résolution (#62, #63, #64)

Le moteur pur (`packages/engine/src/pickem.ts`) décide de tout ; l'API ne fait que lire et écrire. Une question stocke dans `PickemQuestion.config` son titre, ses options (figées à la création), son sujet et sa portée (`stageId`, null = tout le tournoi).

| Modèle         | Sujets (`subject`)                       | Options                     | Bonne réponse                                                                                                                               |
| -------------- | ---------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `most_picked`  | clé d'une statistique à choix            | les choix de la statistique | valeur la plus fréquente sur les manches ; ex æquo : toutes sont justes                                                                     |
| `best_on_stat` | clé d'une statistique joueur ou chiffrée | joueurs (joueur) ou équipes | joueur le plus souvent désigné ; chiffrée : total des manches **gagnées** par équipe                                                        |
| `total`        | `decider_matches`                        | 4 tranches (`b0`…`b3`)      | nombre de matchs allés jusqu'à la manche décisive, d'après le score en manches (ou le détail des manches) ; annulée si aucun n'a été relevé |
| `ranking`      | `winner`, `top4`, `upset`                | les équipes                 | vainqueur de la finale, demi-finalistes, vainqueur au plus grand écart de seed                                                              |
| `yes_no`       | `final_sweep`, `top_seed_wins`           | `yes`, `no`                 | finale sans manche perdue ; tête de série n°1 vainqueur                                                                                     |

**Refus à la création** (400, message par champ `subject`) : statistique non relevée pour le jeu (ou tournoi importé, sans statistiques), phase sans finale pour `ranking` et `yes_no` (poules, suisse, FFA), tournoi sans match à plusieurs manches pour `total`, moins de deux choix.

**Résolution automatique** : à chaque recalcul d'une étape (saisie, correction, litige, synchro, import), dans la **même transaction** (`resolveTournamentPickem`, ADR 0005), chaque question non brouillon est recalculée :

- tous les matchs de la portée ne sont pas terminés → rien ne change (en attente) ;
- portée jouée → `RESOLVED`, `answer.correctOptionIds`, points de chaque réponse (`points` de la question si juste, 0 sinon), clôture ramenée à cet instant, entrée d'audit `pickem.resolved` (acteur null) ;
- donnée manquante (statistique jamais relevée, finale sans vainqueur, aucune surprise) → `CANCELLED` avec le motif dans `cancelReason`, points effacés, audit `pickem.cancelled` ;
- une correction qui rouvre la portée → la question redevient ouverte (ou verrouillée si la clôture est passée), points effacés ; une correction qui change la bonne réponse recalcule les points.

Une annulation par un administrateur (`POST /admin/pickem/:id/cancel { reason }`) est définitive : le recalcul n'y touche plus. Les participants voient le motif dans `GET /pickem/feed` (`cancelReason`).

### Routes

| Route                                | Accès        | Rôle                                                                                                                                 |
| ------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /pickem/feed`                   | public       | Questions publiées des tournois publics ; `myAnswer` avec session ; répartition après la clôture                                     |
| `PUT /pickem/questions/:id/answer`   | connecté     | `{ optionId }` ; 400 option inconnue, 404 inconnue/brouillon, 409 « Pick'em fermé : les réponses sont closes. » (horloge du serveur) |
| `GET /admin/tournaments/:id/pickem`  | admin        | Questions, statistiques relevées, pronostiqueurs                                                                                     |
| `POST /admin/tournaments/:id/pickem` | admin, audit | Crée (publiée ou brouillon) ; `closesAt` null : premier match planifié de la portée                                                  |
| `POST /admin/pickem/:id/publish`     | admin, audit | Publie un brouillon                                                                                                                  |
| `POST /admin/pickem/:id/cancel`      | admin, audit | Annule avec un motif                                                                                                                 |

## Classements (#66)

`GET /leaderboards?scope=global|tournament|group&id=…` : les 10 premiers, `me` (ma ligne, même hors du top) et `participantCount`. Les points sont la somme des pronostics de match, des pronostics d'arbre et des Pick'em résolus ; ils sont recalculés par la cascade, donc une correction de résultat met le classement à jour. `global` et `tournament` sont publics (404 pour un tournoi inconnu ou sur invitation) ; `group` demande une session et l'appartenance au groupe (401/403). `season` classe une année civile (`id=2027`, défaut : l'année en cours) d'après la date de début des tournois : le modèle de données n'a pas d'entité saison. Pagination : `limit` (1 à 50, 10 par défaut) et `offset` ; `nextOffset` est null en fin de classement. Un résultat diffuse `standings:updated` (voir [notifications.md](notifications.md)).

## Badges et titres

Les badges sont **calculés** à chaque lecture depuis les pronostics et Pick'em résolus (`points` renseignés) : rien n'est stocké, donc une correction de résultat (recalcul en cascade) les met à jour d'elle-même. Règles pures et testées dans `apps/api/src/badges/badges.rules.ts`.

| Badge                  | Condition                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| Meilleur pronostiqueur | 1er (ex æquo compris) du total pronostics + Pick'em d'un tournoi terminé ; un badge par tournoi gagné |
| En feu / Inarrêtable   | Série de 5 / 10 pronostics justes d'affilée, dans l'ordre des matchs                                  |
| Oracle du Pick'em      | 20 Pick'em justes                                                                                     |
| Marathonien            | Pronostics résolus dans 5 tournois différents                                                         |
| Œil de lynx            | 5 scores exacts (manches de chaque camp)                                                              |
| Arbre parfait          | Pronostic d'arbre complet entièrement juste sur une phase terminée                                    |
| Rassembleur            | Membre d'un groupe d'amis d'au moins 5 membres                                                        |

Un pronostic est « juste » quand il a rapporté des points (`points > 0`). La date d'obtention est celle du match (ou de la clôture du Pick'em) qui atteint le seuil.

**Titre** : l'utilisateur choisit un badge obtenu à afficher à côté de son pseudo (`User.titleBadgeId`). L'API refuse un badge non obtenu ; un titre perdu après une correction n'est plus affiché.

## Recalcul en cascade

Voir [ADR 0005](adr/0005-recalcul-par-evenements.md).
