# Formats de tournoi

Un tournoi est une suite d'étapes, chacune avec son format. Toute la logique vit dans `packages/engine`.

| Format                                | Statut                         | Code                    |
| ------------------------------------- | ------------------------------ | ----------------------- |
| Élimination simple (avec exempts)     | Sprint 0 : premier tour généré | `single-elimination.ts` |
| Élimination double                    | Sprint 1                       |                         |
| Poules (round robin)                  | Sprint 2                       |                         |
| Ronde suisse (sans rematch, Buchholz) | Sprint 2                       |                         |
| FFA (points de placement)             | Sprint 2                       |                         |

## Seeding

Placement standard : les têtes de série 1 et 2 ne peuvent se croiser qu'en finale. Pour 8 places : `1-8, 4-5, 2-7, 3-6`. Les exempts vont aux meilleures têtes de série.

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
