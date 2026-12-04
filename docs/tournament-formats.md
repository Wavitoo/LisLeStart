# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                                | Code                    |
| ------------------------------------- | ------------------------------------- | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 0 : premier tour généré        | `single-elimination.ts` |
| Élimination double                    | Sprint 1                              |                         |
| Poules (round robin)                  | Sprint 2                              |                         |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2 : appariements et classement | `swiss.ts`              |
| FFA (points de placement)             | Sprint 2                              |                         |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

## Ronde suisse

Code : `packages/engine/src/swiss.ts`. Chaque tour apparie des participants de niveau proche, sans
jamais faire rejouer deux participants l'un contre l'autre. Personne n'est éliminé : le classement
final se fait aux points.

### Entrée et sortie

```ts
generateRound(participants, previousRounds, options?): SwissRound
computeSwissStandings(participants, rounds, options?): SwissStanding[]
```

- `participants` : `Participant[]` de `@lislestart/shared` (`id`, `name`, `seed` unique, 1 = meilleur).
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

Dans l'ordre : **points**, **Buchholz**, **différence de manches**, **tête de série**. La tête de
série, unique, rend le classement entièrement déterministe : les rangs vont de 1 à n sans doublon
et `exAequo` reste faux.

## À documenter par format

- Génération des matchs et des tours.
- Réglages : BO par tour, barème (victoire, nul, défaite, placement en FFA).
- Départage : confrontation directe, différence de manches, Buchholz.
- Qualification vers l'étape suivante (ex. 1er de A contre 2e de B).
