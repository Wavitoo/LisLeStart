# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                                    | Code                    |
| ------------------------------------- | ----------------------------------------- | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 1 : arbre complet                  | `single-elimination.ts` |
| Élimination double                    | Sprint 1                                  |                         |
| Poules (round robin)                  | Sprint 2 : poules, calendrier, classement | `round-robin.ts`        |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2                                  |                         |
| FFA (points de placement)             | Sprint 2 : lobbies et cumul               | `ffa.ts`                |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

## Poules (round robin)

Code : `packages/engine/src/round-robin.ts`, tests dans `round-robin.test.ts`. Trois fonctions pures : mêmes entrées → même sortie, quel que soit l'ordre des listes reçues ; les entrées ne sont jamais modifiées. Chaque participant (`Participant` de `@lislestart/shared`) doit avoir un identifiant unique ; une tête de série (`seed`), si elle est fournie, doit être un entier ≥ 1 et unique. Un doublon est refusé, car l'ordre des ex æquo et la répartition en poules en dépendent. Les participants sans seed (`seed: null`) passent après les têtes de série, dans l'ordre d'entrée (même règle que l'élimination simple, voir [Ordre de seed](#ordre-de-seed)).

### Répartition en poules : le serpentin

`buildGroups(participants, groupCount)` trie les participants par tête de série puis les distribue en aller-retour, pour équilibrer le niveau des poules :

```text
10 participants, 3 poules     A    B    C
ligne 1 (→)                   1    2    3
ligne 2 (←)                   6    5    4
ligne 3 (→)                   7    8    9
ligne 4 (←)                             10
```

Résultat : A = 1, 6, 7 · B = 2, 5, 8 · C = 3, 4, 9, 10. Les tailles diffèrent d'au plus 1. Erreurs : nombre de poules qui n'est pas un entier ≥ 1, moins de 2 participants par poule, identifiant ou tête de série en double, tête de série qui n'est pas un entier ≥ 1.

### Calendrier : la méthode du cercle

`buildSchedule(poule)` renvoie des tours `{ round, matches, bye }`, chaque match valant `{ round, number, a, b }` (`a` = meilleure tête de série). On place les participants sur deux rangées qui se font face ; le premier reste fixe, les autres tournent d'un cran à chaque tour :

```text
Tour 1      Tour 2      Tour 3
1  2        1  4        1  3
4  3        3  2        2  4
1-4, 2-3    1-3, 2-4    1-2, 3-4
```

Avec n participants (n pair), n − 1 tours suffisent pour que chaque paire se rencontre une fois, et tout le monde joue à chaque tour. Si n est impair, on ajoute une place vide : l'adversaire de la place vide est **au repos** (champ `bye`, aucun match fictif). On obtient n tours, et chacun est au repos une fois. Pour 5 : tour 1 `2-5, 3-4` (repos 1), tour 2 `1-5, 2-3` (repos 4), etc. Une poule de n joue n(n − 1)/2 matchs.

### Résultats et barème

Un résultat vaut `{ participants: [idA, idB], scores: [manchesA, manchesB] }`. Plus de manches = victoire, scores égaux = nul. `computeStandings(poule, résultats, réglages)` refuse :

- une paire absente de la poule (identifiant inconnu, ou deux fois le même) ;
- deux résultats pour la même paire, dans un sens ou dans l'autre ;
- un score négatif ou non entier.

Les réglages reprennent `points` et `tiebreakers` de `RoundRobinSettings` : barème par défaut **3 / 1 / 0** (victoire / nul / défaite), critères par défaut `["head_to_head", "game_difference"]`. Buchholz et points marqués ne s'appliquent pas aux poules : ils sont refusés.

Sortie : `{ rows, playedMatches, totalMatches, complete }`. Chaque ligne : `rank`, `participant`, `played`, `wins`, `draws`, `losses`, `gamesFor`, `gamesAgainst`, `gameDifference`, `points`, `exAequo`. Un classement incomplet est calculé sur les matchs déjà joués et `complete` vaut `false`.

### Départage

1. Tri par points.
2. Pour chaque groupe d'ex æquo, on applique les critères **dans l'ordre configuré** :
   - **confrontation directe** (`head_to_head`) : mini-classement limité aux matchs joués **entre les ex æquo**, d'abord par points puis par différence de manches dans ces seuls matchs ;
   - **différence de manches** (`game_difference`) : sur tous les matchs de la poule.
3. Dès qu'un critère sépare le groupe en sous-groupes, on **recommence depuis le premier critère** sur chaque sous-groupe encore à égalité. La confrontation directe est alors recalculée entre ses seuls membres.
4. Si l'égalité est parfaite après tous les critères, les participants gardent le **même rang** (1, 2, 2, 4), avec `exAequo = true`, et sont listés par tête de série.

**Exemple d'égalité circulaire.** P1, P2 et P3 ont 6 points chacun (ils ont tous battu P4) :

| Match   | Score |
| ------- | ----- |
| P1 – P2 | 2 – 0 |
| P2 – P3 | 2 – 1 |
| P3 – P1 | 2 – 1 |

Mini-classement à trois : 3 points chacun, donc égalité. Différences dans ces trois matchs : P1 +2 − 1 = **+1**, P3 −1 + 1 = **0**, P2 −2 + 1 = **−1**. Ordre P1, P3, P2, même si P2 a la meilleure différence de manches globale parce qu'il a écrasé P4 5-0. Si les trois matchs s'étaient tous terminés 1-0, le mini-classement serait parfait (3 points et 0 de différence pour chacun) : on passerait alors à la différence de manches globale.

**Pourquoi recommencer.** Si quatre participants sont à égalité et que la confrontation directe sépare {A, B} de {C, D}, la question devient « qui de A ou de B est devant ? ». Le seul match qui compte est alors A – B, et non plus les matchs contre C et D. On reprend donc au premier critère, limité à A et B.

## FFA (points de placement)

Plusieurs participants s'affrontent dans un même **lobby** (un match à N emplacements). Chaque **manche** produit un classement du 1er au dernier. Chaque place rapporte des points, et le classement du lobby est le cumul de ces points sur toutes les manches.

Code : `packages/engine/src/ffa.ts`. Ce sont des fonctions pures : les entrées ne sont jamais modifiées, et tout est recalculé depuis la liste complète des manches. On peut donc recalculer après une correction (ADR 0005).

### Lobbies et serpentin

`buildLobbies(participants, lobbySize)` trie les participants dans l'ordre de seed effectif (têtes de série croissantes, puis les participants sans seed dans l'ordre d'entrée, comme en [élimination simple](#ordre-de-seed)), puis les répartit dans `ceil(n / lobbySize)` lobbies. La répartition se fait en **serpentin** : une ligne de gauche à droite, la suivante de droite à gauche. Les tailles des lobbies diffèrent d'au plus 1, et le niveau est équilibré entre lobbies.

Exemple : 10 participants, lobbies de 4, donc 3 lobbies.

| Ligne | Sens  | Lobby 1 | Lobby 2 | Lobby 3 |
| ----- | ----- | ------- | ------- | ------- |
| 1     | 1 → 3 | 1       | 2       | 3       |
| 2     | 3 → 1 | 6       | 5       | 4       |
| 3     | 1 → 3 | 7       | 8       | 9       |
| 4     | 3 → 1 |         |         | 10      |

Résultat : L1 = {1, 6, 7}, L2 = {2, 5, 8}, L3 = {3, 4, 9, 10}. Avec 8 participants en lobbies de 4 : L1 = {1, 4, 5, 8}, L2 = {2, 3, 6, 7}.

Refusés :

- une taille de lobby qui n'est pas un entier ≥ 2 ;
- moins de 2 participants ;
- un identifiant ou une tête de série en double ;
- une tête de série qui n'est pas un entier ≥ 1 (`null` est accepté) ;
- une répartition qui laisserait un lobby d'un seul participant (lobbies de 2 avec un nombre impair de participants).

### Barème

`placementPoints[i]` donne les points de la place `i + 1`.

- **Par défaut**, le barème est linéaire : dans un lobby de n participants, le 1er marque n points et le dernier 1 point. Une manche distribue donc n(n+1)/2 points.
- **Barème personnalisé**, par exemple `[10, 8, 6, 5, 4, 3, 2, 1]`. Contraintes : des entiers ≥ 0, jamais croissants (deux places peuvent valoir autant), et au moins autant de valeurs que de participants dans le lobby. Les valeurs en trop sont ignorées.

### Cumul : exemple chiffré

Lobby de 4, barème par défaut 4-3-2-1, 4 manches :

| Participant | M1  | M2  | M3  | M4  | Total | 1res, 2es, 3es, 4es | Rang |
| ----------- | --- | --- | --- | --- | ----- | ------------------- | ---- |
| p3          | 2   | 4   | 3   | 3   | 12    | 1, 2, 1, 0          | 1    |
| p2          | 3   | 1   | 4   | 2   | 10    | 1, 1, 1, 1          | 2    |
| p1          | 4   | 3   | 2   | 1   | 10    | 1, 1, 1, 1          | 3    |
| p4          | 1   | 2   | 1   | 4   | 8     | 1, 0, 1, 2          | 4    |

p1 et p2 ont les mêmes points et les mêmes places. La dernière manche les sépare : p2 y est 3e, p1 4e.

### Départage

Les critères s'appliquent dans cet ordre :

1. **Points cumulés**, le plus haut d'abord.
2. **Comptage des places** : le plus de 1res places, puis le plus de 2es places, et ainsi de suite.
3. **Meilleure place dans la dernière manche jouée**, celle qui a le plus grand numéro.
4. **Tête de série** dans l'ordre de seed effectif : la meilleure d'abord, les participants sans seed en dernier.

Le rang est toujours distinct (1, 2, 3…). `exAequo` est vrai seulement quand le critère 4 a dû départager deux participants.

Dans une manche, deux participants n'ont jamais la même place : les égalités internes à une manche ne font pas partie de ce format pour l'instant. Le critère 3 sépare donc toujours deux participants dès qu'une manche a été jouée. En pratique, `exAequo` n'est vrai qu'avant la première manche, quand tout le monde est à 0.

### Entrées et sorties

```ts
const lobbies = buildLobbies(participants, 4); // FfaLobby[] → un Match par lobby, slots dans l'ordre
computeFfaStandings(lobbies[0], games, { plannedGames: 3, placementPoints: [10, 8, 6, 5] });
// games : FfaGameResult[] = [{ number: 1, ranking: ["p3", "p1", "p8", "p2"] }, …]
//         ↔ MatchGame { number, result: { ranking } }
```

`computeFfaStandings` renvoie :

- `rows` : rang, participant, points, manches jouées, `placementCounts` (nombre de 1res, 2es… places), `lastGamePlace` et `exAequo` ;
- `games` : le détail des places et des points par manche, trié par numéro ;
- `gamesPlayed`, `plannedGames` et `isComplete` (toutes les manches prévues sont jouées).

L'ordre des manches fournies n'a aucune importance. Les manches non consécutives sont acceptées : un classement partiel reste possible.

Chaque refus lève une `FfaValidationError` avec un `code` stable et un message en français :

- réglages : `PLANNED_GAMES_INVALID`, `POINTS_TOO_SHORT`, `POINTS_INVALID_VALUE`, `POINTS_INCREASING` ;
- numéros de manche : `GAME_NUMBER_INVALID` (hors de 1..`plannedGames`), `DUPLICATE_GAME_NUMBER` ;
- classement d'une manche : `INCOMPLETE_GAME` (manche sans classement, pas terminée), `UNKNOWN_PARTICIPANT`, `DUPLICATE_IN_RANKING`, `MISSING_FROM_RANKING` (le message nomme les absents) ;
- répartition en lobbies : les codes de `buildLobbies`.

Hors périmètre pour l'instant : égalités dans une manche, forfaits et absents, bonus de statistiques, qualifications entre tours (#43).

## Élimination simple

Code : `packages/engine/src/single-elimination.ts` (fonctions pures, sans I/O). Tests : `single-elimination.test.ts` (tous les effectifs de 2 à 64).

Chaque match se joue à deux ; le perdant est éliminé, le vainqueur passe au tour suivant, jusqu'à la finale. Pas de match pour la 3e place.

### Ordre de seed

1. Les participants qui ont une tête de série manuelle (`seed`), par seed croissant ; les trous sont tolérés (seeds 1, 2, 5 → rangs 1, 2, 3).
2. Puis ceux sans seed (`seed: null`), dans l'ordre d'entrée.

Le rang obtenu (1 à n) est le **seed effectif**, renvoyé dans `bracket.seeds` et dans chaque emplacement.

### Taille de l'arbre et placement

La taille est la plus petite puissance de 2 ≥ n (5 participants → 8 places, 3 tours). L'ordre de placement (`seedOrder`) se construit en doublant : on part de `[1, 2]`, puis chaque seed `s` est remplacé par la paire `s, (taille du tour + 1) − s` :

```text
[1, 2] → [1, 4, 2, 3] → [1, 8, 4, 5, 2, 7, 3, 6]
```

Les places sont lues deux par deux, de haut en bas : chaque paire est un match du tour 1. Chaque paire de matchs adjacents alimente un match du tour suivant (le match `k` envoie son vainqueur au match `⌈k/2⌉`, emplacement `(k − 1) mod 2`). Le seed 1 est en haut, le seed 2 dans l'autre moitié : ils ne peuvent se croiser qu'en finale ; 1 et 4 qu'en demie, etc.

**8 participants** (aucun exempt) :

| Tour 1  | Match 1 | Match 2 | Match 3 | Match 4 |
| ------- | ------- | ------- | ------- | ------- |
| Affiche | 1 – 8   | 4 – 5   | 2 – 7   | 3 – 6   |

Demies : vainqueur M1 – vainqueur M2, vainqueur M3 – vainqueur M4. Finale : vainqueurs des demies.

**5 participants** (8 places, 3 exempts) :

| Tour 1  | Match 1    | Match 2 | Match 3    | Match 4    |
| ------- | ---------- | ------- | ---------- | ---------- |
| Affiche | 1 – exempt | 4 – 5   | 2 – exempt | 3 – exempt |

Les seeds 1, 2 et 3 passent d'office ; demies : 1 – vainqueur(4-5), 2 – 3.

### Exempts

- Nombre d'exempts = taille − n ; ce sont les places de rang supérieur à n.
- Ils reviennent aux meilleures têtes de série (1, 2, 3…) : la place de rang `r` affronte toujours le rang `taille + 1 − r`.
- Jamais deux exempts face à face : comme la taille est la plus petite puissance de 2 ≥ n, on a n > taille / 2, donc l'adversaire d'un exempt (rang ≤ taille − n < n) est un vrai participant.
- Un match d'exempt a `isBye: true` et l'état `bye` : il ne se joue pas, n'accepte aucun résultat, et son participant est déjà placé au tour 2 par `buildBracket`.

### Entrée et sortie

```ts
buildBracket(participants: Participant[]): SingleEliminationBracket
applyResults(bracket, results: { match: { round, number }, winnerId }[]): SingleEliminationState
```

- `SingleEliminationBracket` : `size`, `roundCount`, `seeds` et **tous** les matchs (taille − 1), triés par tour puis numéro. Chaque match a `round`, `number`, deux `slots` (`participantId`, `seed`, `isBye`, `from` = match d'origine) et `next` (match et emplacement du vainqueur, `null` pour la finale).
- `SingleEliminationState` : les matchs avec `state` et `winnerId`, la liste `playable`, `championId` (une fois la finale jouée) et `invalidated`.

| État moteur | Sens                               | `MatchStatus` côté API (indicatif) |
| ----------- | ---------------------------------- | ---------------------------------- |
| `bye`       | exempt, jamais joué                | non stocké ou `done` sans jeu      |
| `pending`   | un emplacement attend un vainqueur | `scheduled`                        |
| `ready`     | deux participants, jouable         | `scheduled` / `called` / `live`    |
| `done`      | vainqueur connu                    | `done`                             |

Conversion vers la base : `(round, number)` correspond à la clé unique `Match(stageId, round, number)` ; `slots` se range tel quel dans `Match.slots`.

`applyResults` recalcule tout depuis l'arbre initial, sans état mutable : le résultat ne dépend pas de l'ordre de la liste. L'API lui passe le **dernier** `ResultEvent` de chaque match (ADR 0005).

### Erreurs

Entrées impossibles : exception `BracketError` (champ `code`, message en français).

| Code                    | Cas                                       |
| ----------------------- | ----------------------------------------- |
| `too_few_participants`  | moins de 2 participants                   |
| `duplicate_participant` | identifiant en double                     |
| `duplicate_seed`        | deux participants avec le même seed       |
| `invalid_seed`          | seed qui n'est pas un entier ≥ 1          |
| `unknown_match`         | résultat pour un match inexistant         |
| `bye_match`             | résultat pour un exempt                   |
| `duplicate_result`      | deux résultats pour le même match         |
| `unknown_winner`        | vainqueur qui ne participe pas au tournoi |

Résultats dépendant des tours précédents : non appliqués et listés dans `invalidated` (`code` + `message`) :

- `slot_empty` : un emplacement du match attend encore un vainqueur ;
- `winner_not_in_match` : le vainqueur déclaré ne joue pas ce match.

Pour accepter un **nouveau** résultat, l'API vérifie que le match est `ready`.

### Correction d'un résultat

On remplace le résultat du match dans la liste, puis on rappelle `applyResults`. L'arbre est recalculé ; les résultats en aval qui ne tiennent plus sont signalés dans `invalidated`, jamais appliqués en silence. Exemple sur 8 : p1 avait gagné son quart, sa demie et la finale ; on corrige le quart en faveur de p8. La demie (« vainqueur p1 ») devient `winner_not_in_match`, la finale `slot_empty`, la demie 1 redevient jouable (p8 – p4) et le champion redevient inconnu. Un résultat aval toujours possible (p4 bat le nouveau qualifié) reste appliqué.

## Réglages d'une étape

Chaque étape d'un tournoi est `{ format, settings }` (voir `POST /tournaments` dans [data-model.md](data-model.md#tournois-internes-et-modèles)). Les réglages sont validés par l'API (`apps/api/src/tournaments/tournaments.schemas.ts`) ; un champ inconnu est refusé.

Réglages communs à tous les formats :

| Réglage      | Valeurs                            | Défaut | Sens                                                                                                                                                                                  |
| ------------ | ---------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bestOf`     | 1, 3 ou 5                          | 1      | BO des matchs de l'étape                                                                                                                                                              |
| `seeding`    | `auto`, `manual`                   | `auto` | Têtes de série calculées ou fixées par l'admin                                                                                                                                        |
| `stations`   | liste de postes (64 max) ou `null` | `null` | Postes, tables ou terrains disponibles pour la planification                                                                                                                          |
| `qualifiers` | entier ≥ 2 ou `null`               | `null` | Qualifiés pour l'étape suivante : **obligatoire** sauf sur la dernière, **interdit** sur la dernière ; strictement décroissant d'une étape à l'autre et inférieur au nombre de places |

Réglages propres à chaque format :

| Format                                     | Réglage           | Valeurs                                                                    | Défaut                                |
| ------------------------------------------ | ----------------- | -------------------------------------------------------------------------- | ------------------------------------- |
| `single_elimination`, `double_elimination` | `finalBestOf`     | 1, 3, 5 ou `null` (comme `bestOf`)                                         | `null`                                |
| `round_robin`                              | `groups`          | 1 à 64 poules                                                              | 1                                     |
| `round_robin`                              | `tiebreakers`     | `head_to_head`, `game_difference`, `buchholz`                              | `["head_to_head", "game_difference"]` |
| `swiss`                                    | `rounds`          | 1 à 20, **obligatoire**                                                    |                                       |
| `swiss`                                    | `tiebreakers`     | comme en poules                                                            | `["buchholz", "head_to_head"]`        |
| `free_for_all`                             | `lobbySize`       | 2 à 100 participants par salon, **obligatoire**                            |                                       |
| `free_for_all`                             | `rounds`          | 1 à 50 manches                                                             | 1                                     |
| `free_for_all`                             | `placementPoints` | points par place, du 1er au dernier (ex. `[10, 6, 4, 2]`), **obligatoire** |                                       |

## À documenter par format

- Génération des matchs et des tours.
- Réglages : BO par tour, barème (victoire, nul, défaite, placement en FFA).
- Départage : confrontation directe, différence de manches, Buchholz.
- Qualification vers l'étape suivante (ex. 1er de A contre 2e de B).
