# Pronostics et Pick'em

## Pronostics

| Mode            | Contenu                          | Verrouillage                          |
| --------------- | -------------------------------- | ------------------------------------- |
| Match par match | Vainqueur, score exact en option | Au début du match (`Match.startedAt`) |
| Arbre complet   | Tous les vainqueurs d'une phase  | Au début de la phase                  |

Le verrouillage est vérifié par l'API sur l'horloge du serveur : un pronostic envoyé après le début est refusé, quel que soit l'affichage côté client.

### Saisie d'un arbre complet (web)

L'onglet « Pronostiquer » de l'arbre d'un tournoi (élimination simple) propose un groupe de boutons radio par match, tour après tour. Au clavier, Tab passe au match suivant et les flèches choisissent le vainqueur. Chaque vainqueur choisi remplit le match du tour suivant. Si on change d'avis, les pronostics des tours suivants qui dépendaient de l'ancien choix sont effacés. Le lecteur d'écran annonce chaque choix, ce qui a été effacé et la progression (`aria-live="polite"`). La logique est dans `apps/web/lib/tournament/bracket-picks.ts`. L'envoi reste marqué « Bientôt » tant que l'endpoint de l'arbre de pronostics n'existe pas.

## Répartition du public et pronostics des amis

Visibles **seulement après le verrouillage** du match, pour ne pas influencer les pronostics. La règle est appliquée par l'API (`isPredictionLocked` dans `packages/engine`, même règle que le mobile) : un match encore ouvert n'apparaît tout simplement pas dans les réponses.

- `GET /tournaments/:id/predictions/crowd` (public) : pour chaque match verrouillé, le nombre de pronostics, la part de chaque participant (« 72 % voient Les Hiboux gagner ») et la répartition des scores exacts. Les pourcentages sont des entiers dont la somme fait 100 (`sharePercents`, méthode du plus fort reste). Les comptes sont agrégés par PostgreSQL (`groupBy`), ce qui tient avec des milliers de spectateurs sur un même match.
- `GET /tournaments/:id/predictions/friends` (connecté) : mon pronostic et ceux des membres de mes groupes d'amis (`FriendGroup`), avec les noms de mes groupes.

## Barème (configurable par l'administrateur)

Points par bonne réponse, bonus pour le score exact, points croissants à mesure qu'on avance dans l'arbre.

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
