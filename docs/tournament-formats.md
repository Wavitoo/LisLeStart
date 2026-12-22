# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                                    | Code                    |
| ------------------------------------- | ----------------------------------------- | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 1 : arbre complet                  | `single-elimination.ts` |
| Élimination double (avec exempts)     | Sprint 1 : arbre complet                  | `double-elimination.ts` |
| Poules (round robin)                  | Sprint 2 : poules, calendrier, classement | `round-robin.ts`        |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2 : appariements et classement     | `swiss.ts`              |
| FFA (points de placement)             | Sprint 2 : lobbies et cumul               | `ffa.ts`                |
| Qualifications entre étapes, seeding  | Sprint 2 : classement final, croisements  | `qualification.ts`      |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

Les têtes de série peuvent aussi venir d'un fichier (#47) : la colonne `seed` d'un import de participants remplit `Team.seed`, et un import de seeding (`rank,team`) a exactement l'effet de `PUT /stages/{id}/seeding` en mode `MANUAL` (même chemin de code, mêmes refus). Voir [import.md](import.md#seeding).

## Ronde suisse

Code : `packages/engine/src/swiss.ts`. Chaque tour apparie des participants de niveau proche, sans
jamais faire rejouer deux participants l'un contre l'autre. Personne n'est éliminé : le classement
final se fait aux points.

### Entrée et sortie

```ts
generateRound(participants, previousRounds, options?): SwissRound
computeSwissStandings(participants, rounds, options?): SwissStanding[]
```

- `participants` : `Participant[]` de `@lislestart/shared` (`id`, `name`, `seed` unique ou
  `null`, 1 = meilleur). Les participants sans seed passent après les têtes de série, dans l'ordre
  d'entrée.
- `previousRounds` / `rounds` : tours joués, numérotés à partir de 1, chacun avec ses `pairings`
  (`{ round, number, slots: [idA, idB] }`), son `bye` (identifiant de l'exempt ou `null`) et ses
  `results` (`{ round, number, slots: [{ participantId, score }, { participantId, score }] }`, scores
  en manches, dans n'importe quel ordre).
- `options` : `rounds` (défaut `ceil(log2 n)` : 3 pour 8, 4 pour 13 ou 16) et `points`
  (`win` 3, `draw` 1, `loss` 0, `bye` = `win` par défaut).
- `generateRound` renvoie `{ round, pairings, bye }`. Chaque appariement se recopie tel quel dans un
  `Match` (`round`, `number`, `slots`).
- `computeSwissStandings` renvoie une ligne par participant : `rank`, `participant`, `points`,
  `wins` (exempt compris), `draws`, `losses`, `gamesFor`, `gamesAgainst`, `gameDifference`,
  `buchholz`, `hadBye`, `exAequo`.

Les deux fonctions sont pures : elles recalculent tout depuis la liste complète des tours et ne
modifient jamais leurs entrées.

### Appariement par score

1. On classe les participants par points, puis par tête de série.
2. On prend le mieux classé qui n'est pas encore apparié. Il affronte de préférence un participant
   de son **groupe de score** (même nombre de points) : la moitié haute du groupe joue contre la
   moitié basse (1er contre 1er de la moitié basse, 2e contre 2e…).
3. Si un groupe a un nombre impair de participants, le dernier **descend** dans le groupe suivant
   et y affronte le participant au score le plus proche.
4. Un adversaire déjà rencontré n'est jamais proposé.

Exemple pour 8 participants. Au tour 1, tout le monde a 0 point : `1-5, 2-6, 3-7, 4-8`. Si 1, 6, 3
et 8 gagnent, le groupe à 3 points est `[1, 3, 6, 8]` et le groupe à 0 point est `[2, 4, 5, 7]`.
Le tour 2 est donc `1-6, 3-8` puis `2-5, 4-7`.

### Retour arrière et impossibilité

Le choix préféré peut mener à une impasse : les derniers restants se sont déjà tous rencontrés.
Le moteur revient alors sur le dernier choix et essaie l'adversaire suivant dans l'ordre de
préférence, et ainsi de suite (recherche en profondeur). Deux protections gardent la recherche
rapide jusqu'à 64 participants :

- **élagage** : une branche s'arrête dès qu'un restant n'a plus aucun adversaire possible ;
- **mémoire des impasses** : un ensemble de restants prouvé impossible n'est jamais réexaminé.

Exemple (5 participants, tour 3) : p3 a 6 points, p5 4, p2 et p4 3, p1 est exempté. Le choix
préféré `p3-p5` laisse `p2-p4`, déjà joué. Le moteur revient en arrière : `p3-p2` est déjà joué, puis
`p3-p4` fonctionne et `p5-p2` complète le tour.

S'il n'existe **aucun** appariement complet sans rematch, le moteur renvoie l'erreur « Aucun
appariement sans rematch n'est possible pour le tour N ». Il ne fait jamais de rematch en silence.
Le nombre de tours est limité à `n - 1` (n pair) ou `n` (n impair). Au-delà d'un budget de
200 000 essais, une erreur distincte (« recherche trop longue ») est renvoyée, pour ne jamais
affirmer à tort qu'aucun appariement n'existe.

### Exempt (nombre impair)

À chaque tour, un seul participant est exempté. L'exempt va au **moins bien classé** (moins de
points, puis tête de série la plus basse) qui n'a pas encore été exempté. Si ce choix rend
l'appariement des autres impossible, le moteur essaie le candidat suivant. Personne n'est exempté
deux fois. L'exempt rapporte les points d'une victoire (`points.bye`) et compte comme une victoire,
sans manches jouées.

Exemple pour 13 participants : au tour 1, la tête de série 13 est exemptée et les 12 autres jouent
`1-7, 2-8, 3-9, 4-10, 5-11, 6-12`. Aux tours suivants, l'exempt va au dernier du classement qui
n'en a pas encore eu.

### Buchholz

Le Buchholz d'un participant est la **somme des points finaux des adversaires qu'il a réellement
rencontrés**. Il mesure la difficulté de son parcours. Règle simplifiée : l'exempt n'est pas un
adversaire et n'ajoute rien au Buchholz (pas d'adversaire virtuel). Le Buchholz coupé ou médian
n'est pas calculé.

Exemple : p8 a rencontré p4 (3 points), p2 (4 points) et p1 (9 points) : Buchholz = 3 + 4 + 9 = 16.
p6 a rencontré p2 (4), p4 (3) et p3 (3) : Buchholz = 10. À 6 points chacun, p8 passe devant p6,
même si p6 a une meilleure différence de manches (+3 contre +1).

### Départage

Dans l'ordre : **points**, **Buchholz**, **différence de manches**, **tête de série** (sans seed :
ordre d'entrée, après les têtes de série). Ce dernier critère, unique, rend le classement entièrement déterministe : les rangs vont de 1 à n sans doublon
et `exAequo` reste faux.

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

Hors périmètre pour l'instant : égalités dans une manche, forfaits et absents, bonus de statistiques. Qualifications vers l'étape suivante : voir [Qualifications et seeding](#qualifications-et-seeding).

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

On remplace le résultat du match dans la liste, puis on rappelle `applyResults`. L'arbre est recalculé ; les résultats en aval qui ne tiennent plus sont signalés dans `invalidated`, jamais appliqués en silence. Exemple sur 8 : p1 avait gagné son quart, sa demie et la finale ; on corrige le quart en faveur de p8. La demie (« vainqueur p1 ») devient `winner_not_in_match`, la finale `slot_empty`, la demie 1 redevient jouable (p8 – p4) et le champion redevient inconnu. Un résultat aval toujours possible (p4 bat le nouveau qualifié) reste appliqué par le moteur ; l'API, elle, l'écarte aussi, car cette demie s'est jouée contre p1 (règle des participants, voir [Résultats, événements et recalcul](#résultats-événements-et-recalcul)).

## Élimination double

Code : `packages/engine/src/double-elimination.ts` (fonctions pures, sans I/O). Tests : `double-elimination.test.ts` (tous les effectifs de 2 à 64).

Il faut **deux défaites** pour être éliminé. Une première défaite fait descendre du **bracket des gagnants** vers le **bracket des perdants** ; une défaite dans le bracket des perdants élimine. Le champion des gagnants et celui des perdants se retrouvent en **grande finale**. Pas de match pour la 3e place.

Le bracket des gagnants est exactement celui de l'élimination simple (`buildBracket`) : même ordre de seed (participants sans tête de série acceptés), même placement, mêmes exempts, mêmes erreurs de génération.

### Bracket des perdants

Pour un arbre de taille 2^k, le bracket des perdants a **2(k − 1) tours**, qui alternent :

- **tours impairs** (1, 3, 5…) : les participants déjà dans le bracket des perdants se rencontrent entre eux, ce qui divise leur nombre par deux ;
- **tours pairs** (2, 4, 6…), dits de **descente** : les survivants affrontent les perdants qui descendent du tour suivant du bracket des gagnants. Le tour 2(r − 1) des perdants accueille les perdants du tour r des gagnants.

Le tour 1 des perdants est particulier : il oppose directement les perdants du tour 1 des gagnants (match 2m − 1 contre match 2m). Le vainqueur du dernier tour des perdants (qui a battu le perdant de la finale des gagnants) va en grande finale.

**8 participants** (tours 1 à 3 : gagnants, 4 à 7 : perdants ; `V` = vainqueur de, `P` = perdant de) :

```text
Gagnants   T1               T2                 T3
           M1  1 – 8   ┐
           M2  4 – 5   ┘→  M1 V1.1 – V1.2  ┐
           M3  2 – 7   ┐                   ┘→  M1 V2.1 – V2.2  ──→ grande finale (emplacement 0)
           M4  3 – 6   ┘→  M2 V1.3 – V1.4  ┘

Perdants   T4 (L1)           T5 (L2, descente)   T6 (L3)            T7 (L4, descente)
           M1 P1.1 – P1.2 →  M1 V4.1 – P2.2  ┐
           M2 P1.3 – P1.4 →  M2 V4.2 – P2.1  ┘→  M1 V5.1 – V5.2  →  M1 V6.1 – P3.1  ──→ grande finale (emplacement 1)

Grande finale   T8   V3.1 – V7.1
Reset           T9   mêmes participants, seulement si V7.1 gagne le T8
```

### Ordre des descentes

Celui qui descend occupe l'emplacement 1 ; le survivant des perdants l'emplacement 0. Le perdant du match `m` du tour `r` des gagnants (c matchs dans ce tour) va au match `σ(m)` du tour de descente :

| Tour r des gagnants | Règle                                                | Exemple, c = 4    |
| ------------------- | ---------------------------------------------------- | ----------------- |
| pair (2, 4, 6)      | **inversion** : σ(m) = c + 1 − m                     | 1 2 3 4 → 4 3 2 1 |
| impair (3, 5)       | **demi-rotation** : σ(m) = ((m − 1 + c/2) mod c) + 1 | 1 2 3 4 → 3 4 1 2 |
| finale (c = 1)      | dernier tour des perdants                            | —                 |

Pourquoi : sans permutation, le perdant du match `m` retomberait sur le survivant issu de la même partie de l'arbre, c'est-à-dire souvent sur l'adversaire qu'il vient d'éliminer. L'inversion envoie les perdants à l'autre bout du bracket des perdants. Au tour de descente suivant, une seconde inversion ramènerait les perdants vers la moitié d'où viennent déjà les survivants ; la demi-rotation les envoie dans l'autre quart. Nombre de matchs de descente où une revanche du bracket des gagnants est **possible** :

| Taille | Tour de descente          | Sans permutation | Inversion seule | Inversion + demi-rotation (retenu) |
| ------ | ------------------------- | ---------------- | --------------- | ---------------------------------- |
| 16     | perdants du T2 (4 matchs) | 4 / 4            | 0 / 4           | 0 / 4                              |
| 32     | perdants du T3 (4 matchs) | 4 / 4            | 4 / 4           | 0 / 4                              |
| 64     | perdants du T3 (8 matchs) | 8 / 8            | 8 / 8           | 0 / 8                              |

Dans les petits tours (1 ou 2 matchs), une revanche devient inévitable : tout le monde vient de la même partie de l'arbre. Test : « ordre des descentes » dans `double-elimination.test.ts`.

### Exempts

Les exempts sont tous connus à la génération, puisqu'ils viennent du tour 1 des gagnants (taille − n exempts, au profit des meilleures têtes de série, voir l'élimination simple).

- Un exempt du tour 1 des gagnants **ne produit aucun perdant** (`loserNext: null`).
- Match du tour 1 des perdants dont **une seule** source est un vrai match : c'est un **exempt** (`isBye`, emplacement vide marqué `isBye`). Le perdant concerné avance d'office dès que le résultat du bracket des gagnants est connu.
- Match du tour 1 des perdants dont les **deux** sources sont des exempts : il **n'est pas généré** (son numéro reste libre, les autres ne bougent pas). L'emplacement correspondant du tour 2 des perdants est marqué `isBye` : ce match devient un exempt pour celui qui descend.
- À partir du tour 2 des perdants, chaque match a au moins un vrai participant (celui qui descend existe toujours) : la chaîne de passages automatiques fait au plus un saut puis rejoint le flux normal jusqu'à la grande finale. **Jamais d'exempt contre exempt.**

| n   | Taille | Exempts gagnants | Exempts tour 1 perdants | Matchs non générés (= exempts tour 2 perdants) |
| --- | ------ | ---------------- | ----------------------- | ---------------------------------------------- |
| 3   | 4      | 1                | 1                       | 0                                              |
| 5   | 8      | 3                | 1                       | 1                                              |
| 6   | 8      | 2                | 2                       | 0                                              |
| 9   | 16     | 7                | 1                       | 3                                              |
| 17  | 32     | 15               | 1                       | 7                                              |

### Grande finale et reset

Grande finale : champion des gagnants (emplacement 0) contre champion des perdants (emplacement 1). Avec `grandFinalReset: true` (défaut) :

- le champion des gagnants gagne : il est champion, le reset passe à l'état `skipped` ;
- le champion des perdants gagne : chacun a une défaite, le **reset** (mêmes participants) devient jouable et décide du titre.

Avec `grandFinalReset: false`, pas de match de reset : le vainqueur de la grande finale est champion (le champion des gagnants peut donc être éliminé avec une seule défaite).

La grande finale et le reset ont `winnerNext` et `loserNext` à `null` : leur suite est conditionnelle et calculée par `applyDoubleResults`.

### Nombre de matchs joués

Chaque participant sauf le champion est éliminé, et chaque match élimine au plus une personne : (n − 1) matchs dans les gagnants, (n − 2) dans les perdants, 1 grande finale, soit **2n − 2** matchs. Avec un reset disputé : **2n − 1**.

### Cas particuliers

- **n = 2** : un seul match dans les gagnants, aucun bracket des perdants (`losersRoundCount: 0`). Le perdant va directement en grande finale : c'est une revanche (et un reset s'il la gagne). Sans elle, il serait éliminé après une seule défaite, contraire au principe du format. 2 ou 3 matchs.
- **n = 3** (taille 4) : gagnants 1 – exempt et 2 – 3, puis 1 – vainqueur. Tour 1 des perdants : exempt pour le perdant de 2 – 3 ; tour 2 : contre le perdant de la finale des gagnants (revanche inévitable) ; puis grande finale. 4 matchs.

### Numérotation des tours

`round` est **unique sur toute l'étape** : un numéro de tour n'appartient qu'à un bracket, donc `(round, number)` se convertit directement en clé `Match(stageId, round, number)`. Chaque match porte aussi `bracket` (`winners`, `losers`, `grand_final`, type `BracketSide` de `@lislestart/shared`) et `bracketRound`, son tour dans le bracket (pour l'affichage).

| Partie                       | `round`                  | `bracketRound` |
| ---------------------------- | ------------------------ | -------------- |
| Gagnants                     | 1 … k                    | 1 … k          |
| Perdants, tour j             | k + j (j = 1 … 2(k − 1)) | j              |
| Grande finale                | 3k − 1                   | 1              |
| Reset (si `grandFinalReset`) | 3k                       | 2              |

Exemples : 8 participants (k = 3) → gagnants 1-3, perdants 4-7, grande finale 8, reset 9 ; 2 participants → 1, 2, 3. Trier par `round` donne un ordre où chaque match vient après tous ceux qui l'alimentent : le recalcul se fait en un seul passage.

### Entrée et sortie

```ts
buildDoubleBracket(participants: Participant[], settings = { grandFinalReset: true }): DoubleEliminationBracket
applyDoubleResults(bracket, results: { match: { round, number }, winnerId }[]): DoubleEliminationState
```

- `DoubleEliminationBracket` : `size`, `winnersRoundCount`, `losersRoundCount`, `settings`, `seeds`, `grandFinal`, `reset` (ou `null`) et tous les matchs générés, triés par tour puis numéro. Chaque match a `round`, `number`, `bracket`, `bracketRound`, deux `slots` (`participantId`, `seed`, `isBye`, `from`, `fromResult` = `winner` ou `loser` du match `from`), `winnerNext` et `loserNext` (match et emplacement, `null` si le perdant est éliminé), `isBye`.
- `DoubleEliminationState` : les matchs avec `state` (`bye`, `pending`, `ready`, `done`, ou `skipped` pour un reset inutile), `winnerId` et `loserId` ; `playable` ; `championId` ; `standings` (pour chaque participant, dans l'ordre des seeds : `losses` et `eliminated`) ; `invalidated`.

Comme pour l'élimination simple, `applyDoubleResults` recalcule tout depuis l'arbre initial à partir du dernier `ResultEvent` de chaque match (ADR 0005) : le résultat ne dépend pas de l'ordre de la liste, et les entrées ne sont jamais modifiées.

### Erreurs

Exceptions `BracketError`, mêmes codes que l'élimination simple : `too_few_participants`, `duplicate_participant`, `duplicate_seed`, `invalid_seed` à la génération ; `unknown_match` (y compris un match des perdants non généré, ou le reset quand `grandFinalReset` est faux), `bye_match` (exempt des gagnants ou des perdants), `duplicate_result`, `unknown_winner` pour les résultats. Les messages précisent le bracket : « le match 1 du tour 4 (bracket des perdants) ».

Résultats non appliqués, listés dans `invalidated` :

- `slot_empty` : un emplacement attend encore un participant (y compris le reset avant la grande finale) ;
- `winner_not_in_match` : le vainqueur déclaré ne joue pas ce match ;
- `reset_not_needed` : résultat du reset alors que le champion des gagnants a remporté la grande finale. Ce n'est pas une exception, car une correction de la grande finale peut annuler un reset déjà joué : il doit alors être signalé, pas faire échouer le recalcul.

### Correction d'un résultat

Même principe que l'élimination simple : on remplace le résultat et on rappelle `applyDoubleResults`. Une correction dans le bracket des gagnants déplace **à la fois** le vainqueur et le perdant. Exemple sur 8 : p4 avait battu p5 au tour 1, puis p5 avait gagné au tour 1 des perdants et perdu au tour 2 des perdants. Si l'on corrige le tour 1 en faveur de p5, p4 descend à sa place : le résultat « p5 gagne » du tour 1 des perdants devient `winner_not_in_match`, celui du tour 2 des perdants `slot_empty`, et p5, battu ensuite par p1, descend au match 2 du tour 2 des perdants.

## Saisie des résultats (élimination simple et double)

Issue #35. Code : moteur `packages/engine/src/match-result.ts` (fonctions pures), API `apps/api/src/matches/` (pont moteur ⇄ base dans `bracket.ts`). Routes réservées aux administrateurs, décrites dans OpenAPI (`/docs`, tag « matchs ») :

| Route                                     | Rôle                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------- |
| `POST /stages/{stageId}/matches/generate` | Crée tous les matchs de l'étape depuis le moteur                      |
| `GET /stages/{stageId}/matches`           | Matchs, manches, statistiques, état calculé par le moteur et champion |
| `GET /matches/{id}`                       | Un match                                                              |
| `POST /matches/{id}/result`               | Saisit les manches d'un match et fait avancer l'arbre                 |
| `POST /matches/{id}/result/correct`       | Corrige un résultat (issue #49, voir plus bas)                        |
| `GET /matches/{id}/events`                | Historique des résultats d'un match (#49)                             |
| `GET /stages/{stageId}/events`            | Historique des résultats d'une étape (#49)                            |
| `POST /stages/{stageId}/recompute`        | Recalcule l'étape depuis l'historique (#49)                           |

### Génération des matchs

Participants : les équipes dont l'inscription est **acceptée** (une équipe d'un joueur en solo, créée à l'acceptation de l'inscription : voir [registrations.md](registrations.md#équipe-solo-génération-et-seeding) ; une équipe avec capitaine en tournoi par équipes : voir [teams.md](teams.md)), plus les équipes sans inscription (jeu de démonstration), triées par tête de série (`Team.seed`), puis sans seed par identifiant. Le moteur (`buildBracket`, `buildDoubleBracket`) crée **tout** l'arbre : une ligne `Match` par match, clé `(round, number)` (numérotation des tours ci-dessus). `Match.slots` reçoit les emplacements du moteur tels quels (`participantId`, `seed` effectif, `isBye`, `from`, `fromResult`) plus `score` (manches gagnées, `null` avant le match). `bestOf` vaut le `bestOf` de l'étape, ou `finalBestOf` pour la finale (en double : grande finale et reset). Un exempt est enregistré `done`, sans manche ; son participant est déjà placé au tour suivant.

Refus (409) : matchs déjà générés, format autre qu'élimination, tournoi importé ou en lecture seule, étape autre que la première (les suivantes se génèrent depuis leurs qualifiés avec `POST /stages/{stageId}/generate`, voir [Qualifications et seeding](#qualifications-et-seeding)), moins de 2 équipes, têtes de série en double, ou équipe acceptée sans assez de titulaires (`incomplete_teams`, avec la liste des équipes dans `teams` ; même contrôle pour la première phase générée par `POST /stages/{stageId}/generate`, voir [teams.md](teams.md#équipe-incomplète-et-génération)). Le reset de grande finale suit `settings.grandFinalReset` s'il existe, sinon le défaut du moteur (reset activé) : le schéma des réglages d'étape n'a pas encore ce champ.

### Règles d'un résultat

Corps : `{ "games": [ { "scores": [13, 9], "stats": { "carte": "Mirage", "mvp": "<userId>" } }, … ] }`, manches dans l'ordre joué, scores dans l'ordre des emplacements.

- **BO** (`computeMatchOutcome`) : le vainqueur d'une manche est l'emplacement au plus grand score ; le match est gagné à `ceil(bestOf / 2)` manches (1 en BO1, 2 en BO3, 3 en BO5). Refusés (400) : match incomplet, plus de `bestOf` manches, manche jouée après la victoire, manche à égalité, score négatif ou non entier. L'erreur pointe la manche fautive (`games.2`).
- **Statistiques** (`validateMatchGameStats`), contre les `StatDefinition` du jeu : clé inconnue refusée ; `NUMBER` = nombre fini ≥ 0 ; `CHOICE` = une valeur de `choices` ; `PLAYER` = identifiant d'un membre (titulaire ou remplaçant) de l'une des deux équipes du match. Aucune statistique n'est obligatoire. Toutes les erreurs sont renvoyées d'un coup (400, champ `games.<n>.stats`).
- **Match jouable** : tournoi interne non verrouillé, deux participants connus (état moteur `ready`), statut ni `done`, ni `forfeit`, ni `disputed`. Sinon 409 : déjà terminé (pour corriger : `POST /matches/{id}/result/correct`), exempt, emplacement encore vide, en litige.

### Une transaction : l'événement d'abord, puis le recalcul

`POST /matches/{id}/result` fait tout dans **une** transaction Prisma interactive (`MatchesService.enterResult`) :

1. **Verrou** `SELECT id FROM "Stage" WHERE id = $1 FOR UPDATE`, puis lecture de l'étape, de ses matchs et de son historique. Les écritures d'une même étape passent l'une après l'autre : sans verrou, deux demies saisies en même temps écriraient chacune la finale avec un emplacement vide, et l'une des deux écritures serait perdue.
2. Validation des statistiques.
3. Issue du BO.
4. `ResultEvent` : type `ENTERED`, source `INTERNAL`, `actorId` = l'administrateur, date fixée sous le verrou, `payload` = résultat complet `{ participants, winnerId, gamesWon, games }`.
5. **Recalcul de l'étape depuis l'historique** (`StageRecomputeService`, détaillé plus bas) : manches (`MatchGame`, `result` = `{ scores, winnerSlot }`, `stats`), statuts et emplacements. Le match saisi passe `done` avec ses manches gagnées et `startedAt` (horloge du serveur) s'il était vide ; le vainqueur entre dans le match suivant ; en double, le perdant descend dans le bracket des perdants ; un reset devenu inutile passe `done` sans participant (état `skipped`). Seuls les matchs qui changent sont réécrits, et chaque mise à jour vérifie que le statut lu n'a pas changé (sinon 409).
6. Journal d'audit : action `score.entered`, cible `match:<id>`, `before` = `{ status, slots }`, `after` = `{ status, slots, games, gamesWon, winnerId, advanced }` (`advanced` : matchs où un participant a avancé).

Une erreur à n'importe quelle étape, audit compris, annule tout : ni événement, ni manche, ni avancement. La réponse contient le match et la liste `updated` des matchs réécrits.

`GET` ajoute à chaque match l'état du moteur (`state` : `bye`, `pending`, `ready`, `done`, `skipped`), le vainqueur, et en double `bracket` / `bracketRound`.

### Tests

Moteur : `match-result.test.ts`, `result-events.test.ts`. API : `apps/api/test/matches.e2e.test.ts`, `apps/api/test/results.e2e.test.ts` (corrections et recalcul) (application complète, dépôt en mémoire qui simule le tout-ou-rien et le verrou : arbres de 8 joués entièrement en simple et en double, exempts à 5 et 6, BO, statistiques, refus, audit, atomicité, saisies simultanées, OpenAPI), `src/matches/*.test.ts` (pont moteur, dépôt Prisma). Le vrai ROLLBACK, le vrai verrou PostgreSQL et la protection d'ajout seul : `test/matches.postgres.test.ts`, lancé seulement avec `TEST_DATABASE_URL` vers une base **locale** migrée (mode d'emploi en tête du fichier).

### Hors périmètre

Forfaits (#45), planification (#46), import CSV/JSON (#47), verrouillage des pronostics (#52, #54 ; la saisie renseigne seulement `startedAt`), diffusion temps réel, poules, ronde suisse et FFA, filtre sur le check-in. Génération des étapes suivantes : [Qualifications et seeding](#qualifications-et-seeding).

## Résultats, événements et recalcul

Issue #49, [ADR 0005](adr/0005-recalcul-par-evenements.md). Code : moteur `packages/engine/src/result-events.ts` (`replayResultEvents`, pur), API `apps/api/src/matches/` (`bracket.ts` pour la résolution et le plan d'écriture, purs ; `stage-recompute.service.ts` pour l'écriture).

### Principe

Un résultat n'est **jamais** écrit directement dans un match. Il est ajouté à l'historique sous forme de `ResultEvent`, puis l'état de toute l'étape est **recalculé** depuis cet historique. L'historique est en ajout seul : on ne modifie ni ne supprime un événement, on en ajoute un nouveau. Tout le reste est de l'**état dérivé**, que l'on peut effacer et reconstruire : statuts, participants au-delà du tour 1, scores des emplacements et `MatchGame`. Les lignes `Match` et les seeds du tour 1 ne sont pas dérivés : ils viennent des inscriptions et définissent l'arbre.

### Types d'événements

| Type        | Origine                                       | Effectif ? |
| ----------- | --------------------------------------------- | ---------- |
| `ENTERED`   | saisie par un administrateur                  | oui        |
| `CORRECTED` | correction par un administrateur (avec motif) | oui        |
| `CONFIRMED` | double confirmation des joueurs (#44)         | oui        |
| `IMPORTED`  | import de fichier (#47)                       | oui        |
| `SYNCED`    | synchronisation start.gg (#56)                | oui        |
| `DECLARED`  | déclaration d'un joueur (#44)                 | **non**    |

`DECLARED` reste réservé et n'est jamais écrit : les déclarations des joueurs vivent dans la table `ResultDeclaration` (#44) tant qu'elles ne sont pas confirmées ; l'accord des deux camps produit un `CONFIRMED` (avec `payload.declarationIds`), et un litige tranché un `ENTERED` (avec `payload.disputeId`). Voir [results-disputes.md](results-disputes.md).

Payload d'un événement effectif : `{ participants: [a, b], winnerId, gamesWon: [n, n], games: [{ number, scores, winnerSlot, stats }], reason? }`. `participants` (les occupants des deux emplacements au moment du résultat) a été ajouté par #49 : les événements plus anciens n'en ont pas et restent acceptés.

### Algorithme de recalcul

1. **Rejeu** (`replayResultEvents`, moteur) : tous les événements de l'étape sont triés par date puis par identifiant (ordre déterministe, indépendant de l'ordre de lecture). Pour chaque match, **le plus récent des événements effectifs gagne**. Les autres sont listés comme remplacés (`superseded`) ou en attente (`declared`). Un événement invalide (match hors de l'étape, type inconnu, payload incomplet) arrête le recalcul avec une erreur en français (409).
2. **Arbre** : l'arbre est reconstruit depuis les seeds du tour 1, puis `applyResults` / `applyDoubleResults` applique les résultats en vigueur. Le moteur écarte ceux qui ne tiennent plus : `winner_not_in_match`, `slot_empty`, `reset_not_needed`.
3. **Règle des participants** (API) : un résultat n'est appliqué que si le match oppose toujours, dans le même ordre, les `participants` qui l'ont joué. Sinon il est écarté (`participants_changed`) et le moteur est relancé, jusqu'à stabilité. Sans cette règle, « p4 bat p1 » resterait appliqué alors que la demie oppose désormais p4 à p8 : un résultat ne vaut que pour la rencontre réellement jouée.
4. **Plan** (`planStage`) : pour chaque match, l'état voulu. Emplacements = participants du moteur + manches gagnées du résultat appliqué ; statut `done` pour un match joué, un exempt ou un reset inutile, `scheduled` pour un match `done` dont le résultat n'est plus appliqué, inchangé sinon ; manches = celles du résultat appliqué, aucune sinon. Seuls les écarts avec la base sont écrits : le recalcul est **idempotent**.
5. **Écriture** : statuts et emplacements, manches remplacées, une entrée d'audit `result.invalidated` par match remis à zéro.

`startedAt` n'est pas dérivé : c'est l'heure de verrouillage des pronostics, il n'est jamais remis à zéro. Le recalcul des points de pronostics viendra avec #52 et #55.

**Un seul chemin d'écriture** : saisie, correction et recalcul manuel passent tous par `StageRecomputeService.recompute`. Les synchronisations et imports à venir ajouteront leurs événements puis l'appelleront.

### Transaction, verrou et horodatage

Chaque écriture se fait dans une transaction qui commence par `SELECT … FOR UPDATE` sur la ligne `Stage`. Ce verrou de ligne a été préféré à un verrou consultatif parce qu'il est déjà utilisé par la saisie, qu'il est libéré automatiquement au COMMIT comme au ROLLBACK, et qu'il échoue proprement si l'étape n'existe pas. Deux corrections simultanées sur une même étape passent donc l'une après l'autre ; la seconde voit l'événement de la première.

La date d'un événement est fixée par l'application **après** avoir obtenu le verrou : `max(maintenant, dernier événement de l'étape + 1 ms)`. Le `now()` de PostgreSQL donne l'heure du début de la transaction : une transaction qui a attendu le verrou serait datée avant celle qui l'a précédée, et « le plus récent gagne » choisirait le mauvais résultat.

### Correction d'un résultat

`POST /matches/{id}/result/correct`, corps `{ games, reason, confirmInvalidation? }` : mêmes règles de manches et de statistiques que la saisie, motif de 1 à 500 caractères, `confirmInvalidation` à `false` par défaut.

1. Verrou, lecture de l'étape et de son historique.
2. Refus : match inconnu (404) ; tournoi importé ou en lecture seule, format non pris en charge, exempt ou reset inutile, match en litige, match pas encore terminé (409).
3. Validation des manches (400 si invalides).
4. **Simulation** : l'historique plus l'événement `CORRECTED` candidat est rejoué en mémoire. On compare avec l'état enregistré : sont **invalidés** les matchs terminés (avec des manches) dont le résultat ne serait plus appliqué.
5. S'il y en a et que `confirmInvalidation` vaut `false` : **409** `invalidation_required` avec la liste `impacts` (match, tour, bracket, événement, vainqueur, code, message) et `changed` (matchs dont l'état changerait). Rien n'est écrit.
6. Sinon : événement `CORRECTED` (source `INTERNAL`, auteur, payload complet + motif), recalcul (qui remet à zéro les matchs invalidés et écrit leurs entrées `result.invalidated`), puis entrée d'audit `score.corrected` (`before` : ancien événement, statut, emplacements, manches, vainqueur ; `after` : nouvel événement, motif, état, liste des matchs invalidés).

Réponse 201 : `{ match, changed, invalidated }`. Si le vainqueur ne change pas (scores ou statistiques seulement), `changed` ne contient que le match corrigé et `invalidated` est vide.

Les événements d'un match invalidé **restent** dans l'historique ; seul l'état dérivé est remis à zéro. Conséquence voulue : si l'on revient plus tard sur la correction, la rencontre qui avait réellement eu lieu (mêmes participants) redevient valide et son résultat est rétabli automatiquement.

`POST /stages/{stageId}/recompute` relance le recalcul sans ajouter d'événement et renvoie `{ stageId, changed, invalidated }` : vide si l'état était à jour. `GET /matches/{id}/events` et `GET /stages/{stageId}/events` donnent l'historique dans l'ordre chronologique, avec l'auteur.

### Exemple chiffré : 8 équipes, élimination simple

Quarts : M1.1 (1 – 8), M1.2 (4 – 5), M1.3 (2 – 7), M1.4 (3 – 6). Demies : M2.1 (vainqueurs de M1.1 et M1.2), M2.2. Finale : M3.1.

| Événement | Match | Type        | Contenu                               |
| --------- | ----- | ----------- | ------------------------------------- |
| e1 … e4   | M1.x  | `ENTERED`   | 1, 4, 2 et 3 gagnent leur quart       |
| e5        | M2.1  | `ENTERED`   | participants [1, 4], 4 gagne          |
| e6        | M2.2  | `ENTERED`   | participants [2, 3], 2 gagne          |
| e7        | M1.1  | `CORRECTED` | 8 a en fait gagné : « score inversé » |

Rejeu : pour M1.1, e7 remplace e1 (e1 reste dans l'historique, marqué `superseded`). L'arbre met 8 en M2.1, qui oppose désormais [8, 4]. Le moteur garderait e5 (4 joue encore), mais e5 a été joué par [1, 4] : écarté (`participants_changed`). Si 1 avait gagné la demie, c'est le moteur qui l'écarterait (`winner_not_in_match`).

- Sans confirmation : 409, `impacts` = [M2.1, e5, `participants_changed`], `changed` = [M1.1, M2.1, M3.1].
- Avec `confirmInvalidation: true` : M1.1 `done` (0 – 1) ; M2.1 `scheduled`, sans manche, [8, 4] jouable ; M3.1 [vide, 2] ; M2.2 inchangé. Audit : `score.corrected` (M1.1), `result.invalidated` (M2.1, cause e7). Historique : 7 événements.
- On ressaisit M2.1 (e8, `ENTERED`, [8, 4]), puis la finale : le tournoi se termine.

En élimination double, une correction du bracket des gagnants change aussi le **perdant qui descend** : le match des perdants déjà joué est invalidé de la même façon. Une correction de la grande finale crée le reset (le bracket des perdants gagne désormais) ou le rend inutile (`reset_not_needed` si le reset avait été joué).

### Intégrité

Aucun code applicatif ne modifie ni ne supprime un `ResultEvent` ou une entrée d'`AuditLog`. Le client Prisma de l'application est étendu (`appendOnly` dans `apps/api/src/prisma/prisma.service.ts`) : `update`, `updateMany`, `upsert`, `delete` et `deleteMany` sur ces deux modèles lèvent une erreur, y compris dans les transactions. `AuditLog` est en plus protégé par un trigger PostgreSQL. La suppression d'un tournoi entier reste possible (cascade faite par la base).

### Hors périmètre de #49

Forfaits (#45), import CSV/JSON (#47), connecteur start.gg (#56), pronostics et recalcul de leurs points (#52, #55), diffusion temps réel, poules, suisse et FFA (le recalcul les refuse en 409).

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

Réglages écrits par les qualifications (#43), jamais à la création du tournoi et jamais recopiés par une duplication ou un modèle : `qualification` (règle de la phase cible), `seedingOrder` (seeding manuel) et `generation` (trace de la dernière génération). Voir [Qualifications et seeding](#qualifications-et-seeding).

## Qualifications et seeding

Une étape suivante (élimination simple ou double) reçoit ses participants depuis le classement final d'une étape précédente (#43). Moteur : `packages/engine/src/final-standings.ts` (classement final de chaque format) et `qualification.ts` (sélection, placement, seeding manuel), fonctions pures et déterministes : **aucun tirage au sort**. Le module de l'API se trouve dans `apps/api/src/qualification/`.

### Classement final de chaque format

Chaque format est ramené à une forme commune : des **groupes** (poules, lobbies, ou un classement unique nommé « A »), et dans chaque groupe des lignes rangées. Le rang ne compte **que les critères sportifs écrits** : deux équipes que seule la tête de série sépare partagent le même rang.

| Format             | Groupes       | Critères du rang                                                       |
| ------------------ | ------------- | ---------------------------------------------------------------------- |
| Poules             | une par poule | ceux de `computeStandings` (points, confrontation directe, différence) |
| Ronde suisse       | un seul       | points, Buchholz, différence de manches (pas la tête de série)         |
| FFA                | un par lobby  | points, nombre de 1res, 2es… places, place dans la dernière manche     |
| Élimination simple | un seul       | tour d'élimination : 1, 2, 3-4 (ex æquo), 5-8 (ex æquo)…               |
| Élimination double | un seul       | 1, 2 (perdant de la grande finale), puis par tour des perdants         |

Une phase à élimination n'a de classement qu'une fois terminée (champion connu). Poules, suisse et FFA ont un classement provisoire pendant la phase.

### Familles de règles

Réglage `Stage.settings.qualification` de la phase **cible**, validé par zod (type partagé `StageQualificationSettings`) :

| Règle (`rule.kind`) | Sens                                                             | Exemple                                                         |
| ------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------- |
| `top_per_group`     | les `perGroup` premiers de chaque poule                          | `{ "kind": "top_per_group", "perGroup": 2 }`                    |
| `top_overall`       | les `count` premiers au total (suisse, élimination, FFA, poules) | `{ "kind": "top_overall", "count": 8 }`                         |
| `explicit`          | une liste de places (« 1er de A », « 2e de B »)                  | `{ "kind": "explicit", "refs": [{ "group": "A", "rank": 1 }] }` |

`bestOfRank` (avec `top_per_group` ou `explicit`) ajoute les **meilleurs d'un rang** : `{ "rank": 3, "count": 2 }` = les 2 meilleurs 3es. Ils sont comparés entre poules sur des **moyennes par match** (points, puis différence de manches, puis manches gagnées) ; si les poules n'ont pas la même taille, l'avertissement `groups_unequal_size` le signale.

Le nombre de qualifiés de la règle doit être **égal** au réglage `qualifiers` de la phase source (400 sinon).

### Placement dans l'arbre

`placement.kind` :

- `seeded` : qualifiés classés par rang, puis statistiques communes, puis tête de série, puis identifiant ; placement standard (`1-8, 4-5, 2-7, 3-6`). Exemple : le top 8 d'une ronde suisse dans un arbre de 8.
- `cross_groups` (défaut) : **croisement automatique**, décrit ci-dessous.
- `explicit_pairs` : les matchs du premier tour, dans l'ordre de l'arbre (`[[1A, 2B], [1B, 2A]]`). Un `"bye"` ne peut être que dans un match d'exempt standard (face aux têtes de série). Erreurs : poule inexistante, place non qualifiée, équipe en double, qualifié absent, mauvais nombre de paires, exempt mal placé.

**Principe commun** : la position `p` de l'arbre reçoit la tête de série `seedOrder(S)[p]`. Une fois le placement voulu calculé, les têtes de série en découlent, et `buildBracket` / `buildDoubleBracket` le reproduisent exactement, **sans être modifiés**. Nombre de qualifiés qui n'est pas une puissance de 2 : les exempts vont aux meilleures têtes de série, comme en [élimination simple](#exempts).

### Croisement automatique

1. Les qualifiés sont pris **par niveau** : tous les 1ers, puis tous les 2es…, puis les meilleurs d'un rang. Chaque niveau prend les têtes de série suivantes : les 1ers ont les meilleures (et les exempts), donc ils affrontent des 2es au premier tour.
2. Dans le niveau des 1ers, les poules sont placées en ordre **« bits inversés »** : A en haut, B en bas, C dans le quart du haut restant, D dans celui du bas… Deux poules voisines sont toujours dans des demi-arbres opposés.
3. Chaque 2e (puis 3e…) va à la place libre où il rencontre le **plus tard possible** une équipe de sa poule ; à égalité, face au 1er de la poule associée (A↔B, C↔D), puis à la plus petite tête de série.
4. Contrôle : toutes les affectations d'un niveau (jusqu'à 8 poules) sont essayées ; une autre n'est retenue que si elle est **strictement** meilleure (rencontre d'une même poule plus tardive, puis moins de rencontres à ce tour, puis somme des tours plus grande). Au-delà de 8 poules : méthode gloutonne et avertissement `large_group_count`.

Le tour où deux positions `p` et `q` (de 0 à S−1) peuvent se rencontrer au plus tôt vaut le nombre de bits de `p XOR q`.

Exemple, 2 poules, 2 qualifiés par poule (arbre de 4) :

```text
1A ─┐
    ├─┐
2B ─┘ │
      ├── finale : 1A et 2A ne se croisent qu'ici
1B ─┐ │
    ├─┘
2A ─┘
```

Exemple, 4 poules, 2 qualifiés par poule (arbre de 8, têtes de série entre parenthèses) :

```text
demi-arbre du haut          demi-arbre du bas
1A (1) – 2B (8)             1B (2) – 2A (7)
1C (4) – 2D (5)             1D (3) – 2C (6)
```

Chaque demi-arbre a deux 1ers et deux 2es ; 1X et 2X sont toujours dans des demi-arbres opposés : ils ne peuvent se rencontrer qu'en finale.

Exemple, 3 poules, 2 premiers + 2 meilleurs 3es (8 qualifiés) : 1A, 1C, 1B ont les têtes de série 1 à 3, les 2es les têtes 4 à 6, les meilleurs 3es les têtes 7 et 8. Aucune rencontre d'une même poule au premier tour ; avec trois qualifiés de la même poule, une rencontre avant la finale est inévitable (au plus tôt en demi-finale).

Garanties et avertissements :

- `same_group_first_round` : seulement si une rencontre d'une même poule au premier tour est **impossible à éviter** (ou imposée par un croisement explicite) ;
- `same_group_early` : deux équipes d'une même poule peuvent se croiser avant le tour idéal (finale pour 2 qualifiés d'une poule, demi-finale pour 3 ou 4) ;
- `single_group_crossing` : source à classement unique (suisse, élimination) : le croisement revient au placement `seeded`.

### Égalités à la limite de qualification

Une égalité **que les règles écrites ne tranchent pas** (lignes de même rang sportif) qui chevauche la limite de qualification n'est **jamais départagée** par la tête de série, l'identifiant ou le hasard. La prévisualisation renvoie `status: "manual_decision_required"` et, dans `ties`, les équipes concernées, la poule (ou `null` entre poules) et le nombre de places ; la génération est refusée (409 `EGALITE_A_TRANCHER`).

L'administrateur tranche avec `tiebreaks` dans la règle (`PUT /stages/{stageId}/qualification`) : la liste **exacte** des équipes à égalité, dans l'ordre voulu. Si une correction change l'égalité (autres équipes), la décision ne s'applique plus et le blocage revient. Une égalité sans effet sur la qualification (deux équipes toutes deux qualifiées) ne bloque rien : leur ordre suit alors les statistiques, puis la tête de série, puis l'identifiant. Exemples : top 3 d'une élimination simple (les deux demi-finalistes perdants sont ex æquo pour 1 place) ; deux équipes de suisse qui ne diffèrent que par la tête de série à la limite.

### Seeding automatique ou manuel

`PUT /stages/{stageId}/seeding { "mode": "AUTO" | "MANUAL", "order"?: [...] }` (stocké dans `settings.seeding`, `auto` ou `manual`, et `settings.seedingOrder`).

- `AUTO` : têtes de série déduites des règles ; pour la première phase, `Team.seed` puis identifiant (exactement comme #35).
- `MANUAL` : `order` va de la tête de série 1 à la dernière, placement standard. Il doit contenir **exactement** les équipes qualifiées (ou, pour la première phase, les inscrits). Erreurs, toutes rendues en même temps, avec le champ (`order.3`) : doublon, équipe absente, équipe non qualifiée, équipe d'un autre tournoi, équipe inconnue. Le manuel n'est accepté que lorsque les qualifiés sont connus (sinon 409) et revérifié à chaque génération (409 `SEEDING_INVALIDE` s'il ne correspond plus). Une première phase en `manual` sans `order` garde l'ancien sens : `Team.seed`.

### Génération

`POST /stages/{stageId}/generate { "confirmInvalidation"?: true }`, en **une transaction** qui verrouille la phase :

1. vérifications : tournoi interne, phase cible à élimination, phase non commencée (verrou de phase de #54 sur l'horloge du serveur, et aucun résultat), phase source terminée, aucune égalité à trancher, seeding manuel valide ;
2. qualifiés et têtes de série, puis `generateMatches` (#35) : **le même générateur** que la première phase ;
3. première génération : `createMatches` ; regénération : mise à jour **en place** par `(round, number)` (les identifiants de match, donc les pronostics, sont conservés), ajout ou suppression des matchs qui changent ;
4. trace dans `settings.generation` (date, empreinte des résultats de la source, règle, têtes de série), recalcul unique de la phase (ADR 0005), audit `stage.generated`.

Une erreur à n'importe quelle étape annule tout. Regénérer est permis tant que la phase n'a pas commencé ; ensuite 409 `PHASE_COMMENCEE`. Un `PUT /seeding` sur une phase déjà générée la regénère dans la même transaction.

`GET /stages/{stageId}/qualification-preview` montre tout cela **sans rien écrire** : qualifiés et origine (« 1er du groupe A », « meilleur 3e n° 1 (3e du groupe B) »), positions de l'arbre, avertissements, égalités, `sourceComplete`, `generated`, `stale` et `staleReasons`.

### Interactions avec les corrections (#49) et les pronostics d'arbre (#53)

- **Correction d'un résultat de la phase source** après la génération : la phase cible n'est **jamais modifiée automatiquement**. L'empreinte des résultats change : la prévisualisation renvoie `stale: true` (`source_results_changed`, et `placement_changed` si les qualifiés ou leur ordre changent). Si des matchs de la phase cible ont commencé, l'avertissement `target_started` le dit ; la regénération est alors refusée et la suite relève d'une décision de l'administrateur.
- **Pronostics** : une regénération ou un nouveau seeding qui rend invalides des choix d'arbre (équipe qui ne peut plus atteindre le match) ou des pronostics de match (équipe qui ne joue plus le match) est refusée (409 `invalidation_required`, avec les deux comptes) tant que `confirmInvalidation` n'est pas fourni. Avec la confirmation, rien n'est supprimé : les choix d'arbre invalides apparaissent dans `warnings` à la lecture (#53), les pronostics de match restent et ne rapportent aucun point. Une regénération qui supprimerait un match portant des pronostics est toujours refusée (409 `PRONOSTICS_SUR_MATCHS_SUPPRIMES`).

### Journal d'audit

**Planification (#46).** Après une génération ou une regénération, l'horaire des tours (`RoundSchedule`) est réappliqué aux matchs qui suivent leur tour. Un match dont l'horaire était fixé à la main et que la regénération **supprime** est signalé dans `scheduleWarnings` (`MANUAL_SCHEDULE_LOST`), absent sinon. Voir [schedule.md](schedule.md).

`stage.qualification.changed` (règle avant et après : places, comptes), `stage.seeding.changed` (mode et nombre d'équipes), `stage.generated` (qualifiés, matchs, regénération, pronostics invalidés). Acteur, cible `stage:<id>`, **aucun nom** d'équipe ni de joueur.

### Phases sources en poules, suisse ou FFA

L'API ne génère et ne saisit pas encore ces formats (#163). Le classement source les lit sous cette forme, que leur futur générateur devra écrire :

- poules : `settings.groupAssignments` (identifiants d'équipes par poule, A, B…) ou, à défaut, le serpentin de `buildGroups` sur `settings.groups` ; un match = deux emplacements ; son résultat = le `ResultEvent` en vigueur (manches gagnées) ;
- ronde suisse : un match par appariement (`round` = ronde), un exempt = un match dont l'autre emplacement est `isBye` ; `settings.rounds` rondes prévues ;
- FFA : un match = un lobby (N emplacements), une manche = un `MatchGame` dont `result.ranking` liste les participants du 1er au dernier ; `settings.rounds` manches prévues.

### Limites

- Phase cible : élimination simple ou double seulement (409 `FORMAT_INCOMPATIBLE` sinon).
- Une seule phase source par phase cible.
- Tournois importés : exclus (409 `TOURNOI_IMPORTE`), leurs phases viennent de la source.
- Les égalités entre poules se comparent sur des moyennes : si les poules n'ont pas la même taille, l'avertissement invite à vérifier.
- Pas de tirage au sort ; pas d'inscriptions, check-in ni liste d'attente (#30 à #32).

## Forfaits, disqualifications et retards (#45)

Trois décisions de l'administrateur, toutes **en ajout seul** et **rejouées** comme les résultats (ADR 0005) :

| Décision             | Ce que c'est                                                  | Stockage                                                                                                                                   | Effet                                                                                                  |
| -------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **Forfait**          | Une équipe (ou les deux) ne joue pas **un match**             | `ResultEvent` (`ENTERED`, ou `CORRECTED` si le match était décidé) avec `payload.outcome` = `forfeit` / `double_forfeit` et `forfeitingId` | Le match est décidé sans manche, statut `forfeit`                                                      |
| **Disqualification** | L'équipe est exclue d'**une phase** ou de **tout le tournoi** | `CompetitionEvent` `DISQUALIFIED` (`payload.policy` = `keep` ou `void`), annulable par `REINSTATED`                                        | Tous ses matchs restants sont perdus d'office ; elle est classée dernière et exclue des qualifications |
| **Retard**           | Signalement informatif                                        | `CompetitionEvent` `LATE` (horloge du serveur)                                                                                             | **Aucun** effet sur le résultat ; visible dans `lateness[]` du match                                   |

L'état est **dérivé** : `deriveDisqualifications` (moteur pur) rejoue les événements d'équipe (portée tournoi prioritaire, `REINSTATED` retire la disqualification de même portée), puis `applyResults`, `applyDoubleResults`, `computeStandings`, `computeSwissStandings` et `computeFfaStandings` reçoivent les disqualifiés en option. Sans événement, le comportement est **identique** à avant #45.

### Convention de score d'un forfait

Réglage `settings.forfeitScore` de la phase, `min_win` par défaut : le vainqueur reçoit le nombre de manches pour gagner (2 en BO3), l'autre 0. Aucune manche n'est créée ; en poules et en suisse, un forfait compte comme une **victoire aux points** mais **hors** écart de manches (aucune manche gagnée ni perdue).

### Les deux politiques de disqualification

- **CONSERVER (`keep`)** : les matchs **déjà joués** restent tels quels ; chaque match **non joué** est gagné d'office par l'adversaire (« victoire d'office », `outcome: walkover`).
- **ANNULER (`void`)** : **tous** les matchs de l'équipe sont ignorés, joués ou non, comme si elle n'avait jamais participé. Refusée en **400** sur une phase à élimination (un match d'arbre joué ne se rejoue pas) ; réservée aux poules, à la suisse et au FFA.

### Impact par format

| Format             | Forfait                                    | Double forfait                                                                                                            | Disqualification                                                                                                                      |
| ------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Élimination simple | L'adversaire avance                        | Les deux sont éliminées ; l'emplacement suivant est « vide décidé » (`isVoid`), l'adversaire suivant gagne d'office       | CONSERVER seulement ; prochain match non joué gagné d'office                                                                          |
| Élimination double | Le perdant descend comme après une défaite | La mieux classée (plus petite tête de série) avance, l'autre descend (ou est éliminée si elle est déjà chez les perdants) | CONSERVER seulement ; un perdant disqualifié descend, son match non joué chez les perdants est gagné d'office                         |
| Poules             | Victoire aux points, sans manche           | Une défaite pour chacune                                                                                                  | CONSERVER ou ANNULER ; classée dernière                                                                                               |
| Ronde suisse       | Victoire aux points, sans manche           | Une défaite pour chacune                                                                                                  | Retirée des appariements suivants (nombre impair → exempt, jamais de revanche) ; CONSERVER : score figé, ANNULER : ses matchs ignorés |
| FFA                | — (pas de duel)                            | —                                                                                                                         | CONSERVER : manches jouées gardées, absente des suivantes ; ANNULER : retirée de chaque manche, les autres remontent                  |

### Exemple chiffré : poule de 4, barème 3/1/0

Matchs joués : A bat B 2-0, D bat C 2-1, A bat C 2-1, B bat D 2-0, A bat D 2-0. Il reste C–B. **B est disqualifiée.**

| Rang | CONSERVER                                      | ANNULER                |
| ---- | ---------------------------------------------- | ---------------------- |
| 1    | A — 9 pts, +5                                  | A — 6 pts, +3          |
| 2    | D — 3 pts, −3 (bat C en confrontation directe) | D — 3 pts, −1          |
| 3    | C — 3 pts (victoire d'office contre B), −2     | C — 0 pt, −2           |
| 4    | B — 3 pts, disqualifiée                        | B — 0 pt, disqualifiée |

En CONSERVER, la victoire de B sur D compte toujours : B a 3 points mais reste classée dernière, et C gagne d'office le match qui restait. En ANNULER, tout ce qu'a joué B disparaît : seuls les matchs entre A, C et D comptent.

### Exemple chiffré : ronde suisse, 4 équipes, 3 rondes

R1 : A bat B, C bat D. R2 : A bat C, D bat B. R3 : C bat B, A exempte. **D est retirée à partir de la ronde 3.**

| Équipe    | CONSERVER (points, Buchholz) | ANNULER (points, Buchholz) |
| --------- | ---------------------------- | -------------------------- |
| A         | 9, 6                         | 9, 3                       |
| C         | 6, 12                        | 3, 9                       |
| B         | 0, 18                        | 0, 12                      |
| D (disq.) | 3 (figé), 6                  | 0, 0                       |

En CONSERVER, le Buchholz compte D avec son **score figé** (3 points). En ANNULER, les deux matchs de D disparaissent : C perd sa victoire contre D et B sa défaite contre D. Le disqualifié est toujours classé **dernier**, quels que soient ses points.

### Qualifications (#43)

Le classement final d'une phase **exclut** les disqualifiés (`excludeFromRanking`) : le suivant monte. L'empreinte des résultats inclut les disqualifications ; une phase cible déjà générée devient **périmée** (`source_results_changed`) et n'est **jamais** modifiée automatiquement : les réponses listent `staleStages`.

### Corrections (#49) et invalidation

Un forfait sur un match déjà décidé est une **correction** : même simulation, 409 `invalidation_required` si des résultats en aval tombent, puis `confirmInvalidation: true`. Une correction par manches (`POST /matches/:id/result/correct`) peut remplacer un forfait saisi. Une victoire d'office due à une disqualification ne se corrige pas : on **réintègre** l'équipe. Un match qui devient gagné d'office est signalé par le code `decided_by_walkover`.

### Routes (administrateur)

- `POST /matches/:id/forfeit` `{ forfeitingTeamId | both: true, reason?, confirmInvalidation? }`
- `POST /matches/:id/late` `{ teamId, note?, expectedDelayMinutes? }`
- `GET /tournaments/:id/teams/:teamId/disqualification-preview?scope=stage|tournament&stageId=&policy=keep|void` : **aucune écriture**
- `POST /tournaments/:id/teams/:teamId/disqualify` `{ scope, stageId?, policy, reason, confirmInvalidation? }`
- `POST /tournaments/:id/teams/:teamId/reinstate` `{ scope, stageId?, reason?, confirmInvalidation? }`

Toutes : un second appel identique renvoie `alreadyApplied: true` sans rien écrire ; 409 `tournoi_importe` pour un tournoi importé (la source fait foi : ses forfaits restent `cancelled` côté pronostics). Le forfait en poules, suisse ou FFA par l'API répond **409** tant que l'API ne gère pas ces matchs (#163) ; le moteur, lui, est prêt et testé.

### Journal d'audit

`match.forfeit`, `team.disqualified`, `team.reinstated`, `match.late`, `team.members.swapped` : identifiants (acteur, tournoi, phase, équipe, match, événement), portée et politique. **Jamais** de pseudo, de motif ni de note.

## À documenter par format

- Génération des matchs et des tours.
- Réglages : BO par tour, barème (victoire, nul, défaite, placement en FFA).
- Départage : confrontation directe, différence de manches, Buchholz.
- Qualification vers l'étape suivante (ex. 1er de A contre 2e de B) : voir [Qualifications et seeding](#qualifications-et-seeding).

## Pronostic d'arbre complet

Les deux formats à élimination se pronostiquent aussi en entier avant leur début (#53) : `simulateBracketPicks` rejoue les choix d'un utilisateur avec `applyResults` / `applyDoubleResults` (ou, pour un arbre importé, par les liens `from` / `fromResult`), et `scoreBracketPrediction` les note. Poules, ronde suisse et FFA n'ont pas d'arbre (`isBracketPredictable`). Règles et exemples : [predictions.md](predictions.md#pronostic-darbre-complet-53).
