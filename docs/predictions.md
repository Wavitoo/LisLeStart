# Pronostics et Pick'em

## Pronostics

| Mode            | Contenu                          | Verrouillage                          |
| --------------- | -------------------------------- | ------------------------------------- |
| Match par match | Vainqueur, score exact en option | Au début du match (`Match.startedAt`) |
| Arbre complet   | Tous les vainqueurs d'une phase  | Au début de la phase                  |

Le verrouillage est vérifié par l'API sur l'horloge du serveur : un pronostic envoyé après le début est refusé, quel que soit l'affichage côté client.

### Pronostic match par match (#52)

Tout utilisateur connecté (administrateur, joueur ou spectateur) pronostique un match en duel : le **vainqueur** (identifiant d'un des deux participants de `Match.slots`) et, s'il le veut, le **score exact**. Le pronostic est **modifiable jusqu'au début du match** ; il y a une seule ligne `Prediction` par utilisateur et par match.

**Score** : une paire de manches **dans l'ordre des emplacements** (`[2, 1]` : l'emplacement 0 gagne 2 manches à 1 ; `[0, 2]` : l'emplacement 1 gagne 2-0), stockée `"2-1"` (voir « Ce que contient un pronostic » plus bas). Elle doit être possible pour le BO (`parsePredictedScore`) et donner la victoire au vainqueur choisi. Absente ou `null` : pas de score. En BO1, `[1, 0]` ou `[0, 1]` est accepté mais ne rapporte pas de bonus.

**Règle de verrouillage** : une seule fonction, `predictionAvailability` (`packages/engine/src/predictions.ts`), utilisée par l'API pour accepter un pronostic et pour afficher l'état d'un match. Un match est **ouvert** si et seulement si :

1. ses deux participants sont connus (un match dont l'adversaire est à déterminer est refusé : pronostiquer d'avance tout l'arbre, c'est le mode « arbre complet », #53) ;
2. ce n'est pas un exempt ;
3. son statut est `scheduled` ou `called` (pas en direct, en litige, terminé ni forfait) ;
4. `Match.startedAt` est vide, ou **strictement après** l'heure du serveur. À l'instant exact de `startedAt`, c'est verrouillé.

L'heure vient de l'horloge du serveur (`Clock`, injectable dans l'API, fixée dans les tests). Le client n'envoie aucune heure : un champ inconnu dans le corps est refusé (400) et les en-têtes ne sont pas lus. Le match est **relu sous un verrou partagé** (`SELECT … FOR SHARE`) dans la même transaction que l'écriture, et l'heure est lue **après** ce verrou : un pronostic ne peut pas se glisser après une saisie de résultat. Les pronostics d'un même match ne s'attendent pas entre eux (verrou partagé) ; l'écriture est un upsert sur la clé unique (utilisateur, match), rejoué une fois si deux premiers pronostics arrivent en même temps.

**Limite actuelle, levée par #54** : `Match.startedAt` n'est renseigné aujourd'hui qu'à la saisie du résultat, et aucune route ne passe encore un match en direct. Tant qu'un administrateur ne lance pas le match, il reste donc pronostiquable jusqu'à la saisie de son résultat. #54 ajoutera le verrouillage automatique (heure planifiée `scheduledAt`, lancement du match, verrouillage d'une phase) et ses cas limites, dans cette même fonction.

**Tournoi importé** (start.gg, fichier, `readOnly`) : ses résultats viennent de la source, mais il est **pronostiquable** comme un tournoi interne. **Tournoi sur invitation** (`isPublic` faux) : 404, comme un match inexistant, pour ne rien divulguer (même règle que la répartition du public et le temps réel). **Visibilité** : chaque route ne lit et n'écrit que les pronostics de l'utilisateur de la session ; ceux des autres ne sont visibles qu'après verrouillage, par la répartition du public et les pronostics des amis.

| Route                               | Rôle                                                                        | Codes                   |
| ----------------------------------- | --------------------------------------------------------------------------- | ----------------------- |
| `PUT /matches/:id/prediction`       | Crée ou remplace mon pronostic                                              | 200, 400, 401, 404, 409 |
| `GET /matches/:id/prediction`       | Mon pronostic, avec l'état du match (ouvert ou non, raison, verrouillage)   | 200, 401, 404           |
| `GET /predictions/me?tournamentId=` | Mes pronostics, triés par date du match (début réel, sinon heure planifiée) | 200, 400, 401           |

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
  "lock": { "open": true, "reason": null, "locksAt": "2026-12-14T18:30:00.000Z" }
}
```

| Code | Cas                                                                                                   | Message (exemple)                                                            |
| ---- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 400  | `winnerId` absent ou hors du match, score mal formé, impossible pour le BO ou qui fait gagner l'autre | `{ "field": "winnerId", "message": "Ce participant ne joue pas ce match." }` |
| 401  | Pas de session                                                                                        | « Connecte-toi pour continuer. »                                             |
| 404  | Match inconnu, tournoi sur invitation (ou, en `GET`, aucun pronostic de ma part)                      | « Match introuvable. »                                                       |
| 409  | `lock.reason` : `started`, `status`, `participants_unknown`, `bye`                                    | « Pronostic fermé : le match a commencé. »                                   |

Renvoyer le même corps ne change que `updatedAt` ; `createdAt` ne change jamais. Code : `apps/api/src/predictions/match-predictions.*.ts`. Tests : `apps/api/test/match-predictions.e2e.test.ts` (dépôt en mémoire, horloge fixée) et `predictions.postgres.test.ts` (vrai PostgreSQL, concurrence).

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

### Saisie d'un arbre complet (web)

L'onglet « Pronostiquer » de l'arbre d'un tournoi (élimination simple) propose un groupe de boutons radio par match, tour après tour. Au clavier, Tab passe au match suivant et les flèches choisissent le vainqueur. Chaque vainqueur choisi remplit le match du tour suivant. Si on change d'avis, les pronostics des tours suivants qui dépendaient de l'ancien choix sont effacés. Le lecteur d'écran annonce chaque choix, ce qui a été effacé et la progression (`aria-live="polite"`). La logique est dans `apps/web/lib/tournament/bracket-picks.ts`. L'envoi reste marqué « Bientôt » tant que l'endpoint de l'arbre de pronostics n'existe pas.

## Répartition du public et pronostics des amis

Visibles **seulement après le verrouillage** du match, pour ne pas influencer les pronostics. La règle est appliquée par l'API (`isPredictionLocked` dans `packages/engine`, même règle que le mobile) : un match encore ouvert n'apparaît tout simplement pas dans les réponses.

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

La clé `predictionScoring` n'est pas encore acceptée par la validation des réglages de l'API (`tournaments.schemas.ts`) : la configuration par l'API viendra dans une autre issue.

## Pick'em

| Modèle                          | Exemple                                | Données nécessaires                                |
| ------------------------------- | -------------------------------------- | -------------------------------------------------- |
| Le plus choisi                  | Carte la plus jouée                    | Statistique de type choix, relevée à chaque manche |
| Le meilleur sur une statistique | Le plus de kills, MVP                  | Statistique numérique ou joueur                    |
| Un total ou un nombre           | Matchs en manche décisive              | Résultats des matchs                               |
| Classement                      | Vainqueur, top 8, plus grosse surprise | Classement final et seeds                          |
| Oui / non                       | Un 3-0 en finale ?                     | Résultats des matchs                               |

Le constructeur ne propose que les questions réellement résolubles avec les données du tournoi. Si une donnée manque à la fin, la question est annulée et les participants sont prévenus.

## Badges et titres

Les badges sont **calculés** à chaque lecture depuis les pronostics et Pick'em résolus (`points` renseignés) : rien n'est stocké, donc une correction de résultat (recalcul en cascade) les met à jour d'elle-même. Règles pures et testées dans `apps/api/src/badges/badges.rules.ts`.

| Badge                  | Condition                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| Meilleur pronostiqueur | 1er (ex æquo compris) du total pronostics + Pick'em d'un tournoi terminé ; un badge par tournoi gagné |
| En feu / Inarrêtable   | Série de 5 / 10 pronostics justes d'affilée, dans l'ordre des matchs                                  |
| Oracle du Pick'em      | 20 Pick'em justes                                                                                     |
| Marathonien            | Pronostics résolus dans 5 tournois différents                                                         |

Un pronostic est « juste » quand il a rapporté des points (`points > 0`). La date d'obtention est celle du match (ou de la clôture du Pick'em) qui atteint le seuil.

**Titre** : l'utilisateur choisit un badge obtenu à afficher à côté de son pseudo (`User.titleBadgeId`). L'API refuse un badge non obtenu ; un titre perdu après une correction n'est plus affiché.

## Recalcul en cascade

Voir [ADR 0005](adr/0005-recalcul-par-evenements.md).
