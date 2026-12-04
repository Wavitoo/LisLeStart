# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                   | Code                    |
| ------------------------------------- | ------------------------ | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 1 : arbre complet | `single-elimination.ts` |
| Élimination double                    | Sprint 1                 |                         |
| Poules (round robin)                  | Sprint 2                 |                         |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2                 |                         |
| FFA (points de placement)             | Sprint 2                 |                         |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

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

## À documenter par format

- Génération des matchs et des tours.
- Réglages : BO par tour, barème (victoire, nul, défaite, placement en FFA).
- Départage : confrontation directe, différence de manches, Buchholz.
- Qualification vers l'étape suivante (ex. 1er de A contre 2e de B).
