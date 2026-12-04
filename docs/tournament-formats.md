# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                         | Code                    |
| ------------------------------------- | ------------------------------ | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 0 : premier tour généré | `single-elimination.ts` |
| Élimination double                    | Sprint 1                       |                         |
| Poules (round robin)                  | Sprint 2                       |                         |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2                       |                         |
| FFA (points de placement)             | Sprint 2 : lobbies et cumul    | `ffa.ts`                |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

## FFA (points de placement)

Plusieurs participants s'affrontent dans un même **lobby** (un match à N emplacements). Chaque **manche** produit un classement du 1er au dernier. Chaque place rapporte des points, et le classement du lobby est le cumul de ces points sur toutes les manches.

Code : `packages/engine/src/ffa.ts`. Ce sont des fonctions pures : les entrées ne sont jamais modifiées, et tout est recalculé depuis la liste complète des manches. On peut donc recalculer après une correction (ADR 0005).

### Lobbies et serpentin

`buildLobbies(participants, lobbySize)` trie les participants par tête de série, puis les répartit dans `ceil(n / lobbySize)` lobbies. La répartition se fait en **serpentin** : une ligne de gauche à droite, la suivante de droite à gauche. Les tailles des lobbies diffèrent d'au plus 1, et le niveau est équilibré entre lobbies.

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
4. **Tête de série**, la meilleure d'abord.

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

## À documenter par format

- Génération des matchs et des tours.
- Réglages : BO par tour, barème (victoire, nul, défaite, placement en FFA).
- Départage : confrontation directe, différence de manches, Buchholz.
- Qualification vers l'étape suivante (ex. 1er de A contre 2e de B).
