# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                                    | Code                    |
| ------------------------------------- | ----------------------------------------- | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 0 : premier tour généré            | `single-elimination.ts` |
| Élimination double                    | Sprint 1                                  |                         |
| Poules (round robin)                  | Sprint 2 : poules, calendrier, classement | `round-robin.ts`        |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2                                  |                         |
| FFA (points de placement)             | Sprint 2                                  |                         |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

## Poules (round robin)

Code : `packages/engine/src/round-robin.ts`, tests dans `round-robin.test.ts`. Trois fonctions pures : mêmes entrées → même sortie, quel que soit l'ordre des listes reçues ; les entrées ne sont jamais modifiées. Chaque participant (`Participant` de `@lislestart/shared`) doit avoir un identifiant **et** une tête de série uniques : un doublon est refusé, car l'ordre des ex æquo et la répartition en poules en dépendent.

### Répartition en poules : le serpentin

`buildGroups(participants, groupCount)` trie les participants par tête de série puis les distribue en aller-retour, pour équilibrer le niveau des poules :

```text
10 participants, 3 poules     A    B    C
ligne 1 (→)                   1    2    3
ligne 2 (←)                   6    5    4
ligne 3 (→)                   7    8    9
ligne 4 (←)                             10
```

Résultat : A = 1, 6, 7 · B = 2, 5, 8 · C = 3, 4, 9, 10. Les tailles diffèrent d'au plus 1. Erreurs : nombre de poules qui n'est pas un entier ≥ 1, moins de 2 participants par poule, identifiant ou tête de série en double.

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

## À documenter par format

- Génération des matchs et des tours.
- Réglages : BO par tour, barème (victoire, nul, défaite, placement en FFA).
- Départage : confrontation directe, différence de manches, Buchholz.
- Qualification vers l'étape suivante (ex. 1er de A contre 2e de B).
