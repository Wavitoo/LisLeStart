# LisLeStart

[![CI](https://github.com/Wavitoo/LisLeStart/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Wavitoo/LisLeStart/actions/workflows/ci.yml)

> Organise tes tournois, importe ceux de la communauté et fais vibrer le public avec des pronostics en direct.

LisLeStart est une plateforme de tournois (élimination simple et double, poules, ronde suisse, FFA) avec des pronostics et des Pick'em pour le public. Tout se joue en points, en badges et en titres, sans aucun argent. Projet PGE5 Epitech 2026-2027, réalisé en groupe de 3.

| Lien                                       |                                                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Démo en ligne (production, branche `prod`) | Web https://lislestart-web.onrender.com · API https://lislestart-api.onrender.com/docs                                                                                          |
| Staging (branche `main`)                   | Web https://lislestart-web-staging.onrender.com · API https://lislestart-api-staging.onrender.com/docs                                                                          |
| Documentation                              | [`/docs`](docs/README.md)                                                                                                                                                       |
| Hébergement                                | Render (API, web) + Neon (PostgreSQL), voir [operations.md](docs/operations.md). Instances gratuites : le premier appel après une période d'inactivité peut prendre une minute. |
| Tableau de bord du projet                  | [GitHub Projects « LisLeStart »](https://github.com/users/Wavitoo/projects/1)                                                                                                   |
| Maquette                                   | Figma « LisLeStart » (lien à ajouter)                                                                                                                                           |

<!-- Captures d'écran : à ajouter dans docs/assets/ au sprint 2 -->

## Sommaire

1. [Prérequis](#prérequis)
2. [Installation en une commande](#installation-en-une-commande)
3. [Lancer les tests](#lancer-les-tests)
4. [Structure du dépôt](#structure-du-dépôt)
5. [Application mobile](#application-mobile)
6. [Contribuer](#contribuer)
7. [Usage de l'IA](#usage-de-lia)
8. [Équipe](#équipe)

## Prérequis

| Outil                   | Version                                    |
| ----------------------- | ------------------------------------------ |
| Node.js                 | 22 LTS (voir `.nvmrc`)                     |
| pnpm                    | 10 (`corepack enable` suffit)              |
| Docker + Docker Compose | Docker Desktop récent ou Docker Engine 24+ |
| Git                     | 2.40+                                      |

Pour le mobile seulement : Android Studio (émulateur) ou l'application Expo Go sur un téléphone Android.

## Installation en une commande

```bash
git clone https://github.com/Wavitoo/LisLeStart.git lislestart && cd lislestart
./scripts/setup.sh
```

Le script :

1. copie `.env.example` vers `.env` s'il n'existe pas, avec un secret de session et un compte administrateur fictif générés ;
2. installe les dépendances (`pnpm install`) ;
3. démarre PostgreSQL, Redis, l'API et le web avec Docker Compose ;
4. applique les migrations et charge les données de démonstration (tournoi simulé).

Ensuite :

| Service                          | URL                        |
| -------------------------------- | -------------------------- |
| Web                              | http://localhost:3000      |
| API                              | http://localhost:4000      |
| Documentation de l'API (OpenAPI) | http://localhost:4000/docs |

Back-office (http://localhost:3000/admin) : `admin@example.test`, mot de passe dans `ADMIN_PASSWORD` du fichier `.env`. Avec un `.env` plus ancien, remplis `ADMIN_EMAIL` et `ADMIN_PASSWORD` (12 caractères minimum) puis redémarre l'API : le compte est créé au démarrage.

Sans Docker pour les apps (pratique en développement) : `docker compose up -d db redis` puis `pnpm dev`.

## Lancer les tests

```bash
pnpm test        # tous les tests (engine, api, web, mobile) en une commande
pnpm coverage    # mêmes tests avec la couverture de chaque paquet (tableau récapitulatif)
pnpm lint        # ESLint + Prettier
pnpm typecheck   # TypeScript sur tout le monorepo
```

Les appels à l'API start.gg sont simulés (mocks) : les tests passent sans connexion.

## Structure du dépôt

```text
apps/
  api/         API NestJS, temps réel Socket.IO, Prisma (PostgreSQL)
  web/         Front Next.js : public, joueur, administration, dashboard
  mobile/      Application React Native (Expo)
  simulator/   Générateur de joueurs, matchs et pronostics (démo et charge)
packages/
  engine/      Moteur de tournoi en TypeScript pur (arbres, suisse, FFA, barèmes, Pick'em)
  shared/      Types et schémas partagés entre web, API et mobile
docs/          Documentation utilisateur, technique, ADR, guide des connecteurs
scripts/       Installation, backlog GitHub
```

Pour aller plus loin, lis le [guide de prise en main](docs/onboarding.md).

## Application mobile

```bash
pnpm --filter @lislestart/mobile start   # puis « a » pour l'émulateur Android
```

Chaque merge sur `main` ou `prod` produit un APK téléchargeable dans les artefacts du workflow « Mobile ».

## Contribuer

Tout passe par une issue, une branche créée depuis `dev` et une pull request relue vers `dev`. En fin de sprint, `dev` est promue vers `main` (staging), puis `main` vers `prod` (production). Les détails sont dans [CONTRIBUTING.md](CONTRIBUTING.md) et le code de conduite dans [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Usage de l'IA

Conformément à la charte IA du groupe IONIS, voici les outils utilisés et pour quoi faire. Section tenue à jour tout au long du projet.

| Outil              | Usage                                                                                                                                                                                                                           | Parties concernées                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude (Anthropic) | Cadrage du projet, maquette, squelette du dépôt, backlog                                                                                                                                                                        | `docs/`, configuration, `.github/`                                                                                                                                                           |
| Claude Code        | `AGENTS.md`, fichiers de configuration, workflows CI/CD à trois branches, répartition du backlog                                                                                                                                | `AGENTS.md`, `.github/`, `backlog/`                                                                                                                                                          |
| Claude Code        | Données simulées du web (spectateur et groupe d'amis fictifs) et tests de la fiche match                                                                                                                                        | `apps/web/lib/api/`, `apps/web/components/tournament/match-sheet.test.tsx`                                                                                                                   |
| Claude Code        | Moteur d'élimination double (bracket des perdants, descentes, exempts, grande finale) et ses tests                                                                                                                              | `packages/engine/src/double-elimination*.ts`, `docs/tournament-formats.md`                                                                                                                   |
| Claude Code        | Création de tournois, duplication et modèles (schémas, service, tests), relu et testé par Martin                                                                                                                                | `apps/api/src/tournaments/`, `docs/`                                                                                                                                                         |
| Claude Code        | Saisie des résultats : validation des manches et statistiques (moteur), génération des matchs, transaction, audit, tests                                                                                                        | `packages/engine/src/match-result*.ts`, `apps/api/src/matches/`, `apps/api/test/matches.*`, `docs/`                                                                                          |
| Claude Code        | Événements de résultat et recalcul : rejeu de l'historique (moteur), recalcul d'étape, correction avec invalidation, tests                                                                                                      | `packages/engine/src/result-events*.ts`, `apps/api/src/matches/`, `apps/api/src/prisma/`, `apps/api/test/`, `docs/`                                                                          |
| Claude Code        | Moteur de ronde suisse (appariement avec retour arrière, exempt, Buchholz), ses tests et sa doc                                                                                                                                 | `packages/engine/src/swiss*.ts`, `docs/tournament-formats.md`                                                                                                                                |
| Claude Code        | Barème des pronostics (points par tour, bonus score exact, tour effectif en double élimination), ses tests et sa doc                                                                                                            | `packages/engine/src/prediction-scoring*.ts`, `docs/predictions.md`, `docs/data-model.md`                                                                                                    |
| Claude Code        | Pronostics match par match : règle de verrouillage (moteur), routes, transaction, points via le recalcul, tests et doc                                                                                                          | `packages/engine/src/predictions*.ts`, `apps/api/src/predictions/`, `apps/api/src/matches/`, `apps/api/test/`, `docs/`                                                                       |
| Claude Code        | Verrouillage des pronostics sur l'horloge du serveur (match et phase), lancement d'un match, garde-fou, tests et doc                                                                                                            | `packages/engine/src/prediction-lock*.ts`, `apps/api/src/predictions/`, `apps/api/src/matches/match-start.*`, `apps/api/test/`, `docs/`                                                      |
| Claude Code        | Connecteur start.gg : recherche, aperçu, import en lecture seule, limiteur, minimisation, purge, tests hors ligne et doc                                                                                                        | `apps/api/src/connectors/`, `apps/api/src/matches/imported-bracket.ts`, `apps/api/test/connectors/`, `docs/connectors/guide.md`                                                              |
| Claude Code        | Synchronisation start.gg : tâche planifiée, cache, attente avec gigue, disjoncteur, limiteur partagé, routes, tests et doc                                                                                                      | `apps/api/src/sync/`, `apps/api/src/connectors/`, `packages/engine/src/result-events.ts`, `apps/api/test/sync/`, `docs/connectors/sync.md`                                                   |
| Claude Code        | Pronostics d'arbre complet : simulation, validation et notation (moteur), mode par phase, routes, points via le recalcul, tests et doc                                                                                          | `packages/engine/src/bracket-prediction*.ts`, `apps/api/src/predictions/`, `apps/api/src/matches/bracket-structure.ts`, `apps/api/test/`, `docs/`                                            |
| Claude Code        | Inscriptions : modes, places et liste d'attente sous verrou, promotions, équipe solo, champs personnalisés, migration, tests et doc                                                                                             | `apps/api/src/registrations/`, `apps/api/src/tournaments/`, `apps/api/prisma/`, `apps/api/test/registrations.*`, `docs/registrations.md`                                                     |
| Claude Code        | Qualifications entre étapes et seeding : classement final, croisement, égalités (moteur), routes, génération, tests et doc                                                                                                      | `packages/engine/src/qualification*.ts`, `packages/engine/src/final-standings.ts`, `apps/api/src/qualification/`, `docs/`                                                                    |
| Claude Code        | Équipes : règle de composition partagée, création et inscription d'équipe, invitations à usage limité (jeton haché), verrou, migration, tests et doc                                                                            | `packages/shared/src/roster*.ts`, `apps/api/src/teams/`, `apps/api/src/registrations/`, `apps/api/prisma/`, `apps/api/test/teams.*`, `docs/teams.md`                                         |
| Claude Code        | Check-in et remplacement des absents : plage, traitement idempotent sous verrou, cascade, tâche planifiée, garde-fou de génération, migration, tests et doc                                                                     | `apps/api/src/check-in/`, `apps/api/src/registrations/`, `apps/api/src/teams/`, `apps/api/test/check-in.*`, `docs/check-in.md`                                                               |
| Claude Code        | Forfaits, disqualifications et retards : moteur (arbres, poules, suisse, FFA, pronostics), événements d'équipe, aperçu, échange titulaire/remplaçant, migration, tests et doc                                                   | `packages/engine/src/sanctions*.ts`, `packages/engine/src/forfeits-*.test.ts`, `apps/api/src/forfeits/`, `apps/api/src/matches/`, `apps/api/src/teams/`, `apps/api/test/forfeits.*`, `docs/` |
| Claude Code        | Déclaration des scores et litiges : réconciliation (moteur), double confirmation, preuves (contrôle des octets, retrait EXIF, stockage), décisions, conservation, migration, tests et doc                                       | `packages/engine/src/result-declarations*.ts`, `apps/api/src/disputes/`, `apps/api/test/`, `docs/results-disputes.md`                                                                        |
| Claude Code        | Branchement du web sur l'API (#175) : routes publiques participants et classement, lectures du back-office (`/admin/*`), barème des pronostics, import par aperçu de l'API, test de contrat des routes, tests Playwright et doc | `apps/api/src/admin/`, `apps/api/src/tournaments/`, `apps/api/src/predictions/`, `apps/web/lib/api/`, `apps/web/components/admin/`, `apps/web/e2e/`, `docs/web.md`                           |
| Claude Code        | Quota start.gg, mise en liste d'attente, seeding par étape, rang/derniers pronostics/3 badges du profil ; tests unitaires pour 90 % de couverture minimum par paquet (seuils en CI)                                             | `apps/api/src/`, `apps/api/test/`, `apps/web/`, `packages/`, `apps/simulator/`, `docs/`                                                                                                      |
| _à compléter_      |                                                                                                                                                                                                                                 |                                                                                                                                                                                              |

Tout code ou contenu généré passe par les mêmes règles que le reste : tests, revue en pull request, sécurité. Chaque membre doit pouvoir l'expliquer en soutenance.

## Équipe

| Membre      | GitHub                                               | Pôle                                                 |
| ----------- | ---------------------------------------------------- | ---------------------------------------------------- |
| Arslan Tetu | [@Wavitoo](https://github.com/Wavitoo)               | Mobile (Expo, Android) + CI/CD, infra et sécurité    |
| Enzo        | [@EnzoDIWLK](https://github.com/EnzoDIWLK)           | Front web (Next.js), accessibilité web, charte       |
| Martin      | [@martin-vergues](https://github.com/martin-vergues) | Backend : API, moteur, données, start.gg, simulateur |

## Licence

[MIT](LICENSE). Projet pédagogique réalisé dans le cadre du PGE5 Epitech 2026-2027. Le dépôt est public pour le déploiement continu et la consultation du jury ; les contributions extérieures ne sont pas acceptées pendant la durée du projet.
