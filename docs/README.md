# Documentation LisLeStart

La documentation fait partie du produit : elle s'écrit au fil du projet, dans la même PR que le code qu'elle décrit.

## Pour utiliser la plateforme

| Public         | Guide                                    |
| -------------- | ---------------------------------------- |
| Administrateur | [user/admin.md](user/admin.md)           |
| Joueur         | [user/joueur.md](user/joueur.md)         |
| Spectateur     | [user/spectateur.md](user/spectateur.md) |

## Pour développer

| Sujet                                     | Document                                       |
| ----------------------------------------- | ---------------------------------------------- |
| Prise en main du dépôt                    | [onboarding.md](onboarding.md)                 |
| Architecture                              | [architecture.md](architecture.md)             |
| Décisions (ADR)                           | [adr/](adr/)                                   |
| Modèle de données                         | [data-model.md](data-model.md)                 |
| Formats de tournoi                        | [tournament-formats.md](tournament-formats.md) |
| Inscriptions et liste d'attente           | [registrations.md](registrations.md)           |
| Équipes, capitaine et invitations         | [teams.md](teams.md)                           |
| Check-in et remplacement des absents      | [check-in.md](check-in.md)                     |
| Déclaration des résultats et litiges      | [results-disputes.md](results-disputes.md)     |
| Import de fichiers CSV/JSON               | [import.md](import.md)                         |
| Pronostics et Pick'em                     | [predictions.md](predictions.md)               |
| Temps réel (Socket.IO)                    | [realtime.md](realtime.md)                     |
| Sécurité                                  | [security.md](security.md)                     |
| Accessibilité                             | [accessibility.md](accessibility.md)           |
| Application web                           | [web.md](web.md)                               |
| Application mobile                        | [mobile.md](mobile.md)                         |
| Écrire un connecteur                      | [connectors/guide.md](connectors/guide.md)     |
| Exploitation (déploiement, CI/CD, charge) | [operations.md](operations.md)                 |
| Identité du produit                       | [brand.md](brand.md)                           |

L'API est documentée en OpenAPI, servie sur `/docs` par l'API en local et en ligne.
