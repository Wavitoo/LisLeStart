# Exploitation

## Branches et environnements

| Branche            | Rôle                                    | Environnement de déploiement |
| ------------------ | --------------------------------------- | ---------------------------- |
| `dev` (par défaut) | Intégration des branches de travail     | Aucun (CI seulement)         |
| `main`             | Version stable, taguée en fin de sprint | `staging`                    |
| `prod`             | Production, démo de soutenance          | `production`                 |

Flux : `feat/*` → PR squash vers `dev` → PR `dev` → `main` (merge commit) → PR `main` → `prod` (merge commit). Détails dans [CONTRIBUTING.md](../CONTRIBUTING.md).

## Pipeline CI/CD

| Workflow            | Déclencheur                                          | Étapes                                                               |
| ------------------- | ---------------------------------------------------- | -------------------------------------------------------------------- |
| `ci.yml`            | Chaque PR et push sur `dev`, `main`, `prod`          | Gitleaks, lint, typecheck, tests, build, axe-core, audit dépendances |
| `codeql.yml`        | Chaque PR et push sur `dev`, `main`, `prod`, lundi   | Analyse SAST                                                         |
| `ci.yml` › `deploy` | Push sur `main` ou `prod`, après les checks          | Déploiement de l'API et du web (staging ou production)               |
| `mobile.yml`        | Push sur `main` ou `prod` touchant le mobile, manuel | APK Android en artefact (30 jours)                                   |

- **Couverture des tests** : le job « Lint, types, tests, build » lance `pnpm coverage` (les mêmes tests que `pnpm test`, avec la couverture de chaque paquet : web, API, mobile, moteur, types partagés, simulateur). Le tableau s'affiche dans le résumé du run (`scripts/coverage-summary.mjs`) et les rapports sont publiés en artefact `coverage` (14 jours). Chaque paquet échoue sous 90 % de lignes, d'instructions, de fonctions ou de branches (seuils dans le script `coverage` de chaque `package.json`, et `apps/web/vitest.config.ts`). Pour l'API, la CI n'a pas de PostgreSQL : les adaptateurs purement Prisma ou Redis (`*.repository.ts`, `*.store.ts`, `src/prisma/`, `redis*.ts`, `bullmq.scheduler.ts`, `main.ts`) sont exclus de la mesure ; ils sont couverts par les suites `*.postgres.test.ts`, lancées en local avec `TEST_DATABASE_URL`. Les tests Playwright du job « Accessibilité » ne comptent pas dans cette mesure.
- **Audit des dépendances** : non bloquant (`continue-on-error`). Il signale les vulnérabilités sans empêcher le déploiement ; les corrections passent par Dependabot ou une PR `chore(deps)`.
- **CodeQL** : alertes dans l'onglet Security du dépôt ; rapport SARIF aussi publié en artefact `codeql-sarif` ; le job échoue sur toute alerte de niveau « error ».

## Sécurité du dépôt (public)

Activés dans Settings › Code security : alertes et correctifs de sécurité Dependabot, scan de secrets avec **blocage au push** (un commit contenant un jeton reconnu est refusé), signalement privé de vulnérabilités (onglet Security › Report a vulnerability, voir `SECURITY.md`). Wiki désactivé : la documentation vit dans `/docs`.

## Protection des branches

Appliquée à `dev`, `main` et `prod` (Settings › Branches) :

- Pull request obligatoire, 1 approbation minimum, approbations invalidées par un nouveau commit.
- Checks requis : « Scan de secrets », « Lint, types, tests, build », « Analyse SAST ».
- Branche à jour avant merge, pas de push direct, pas de force push, pas de suppression.
- « Require review from Code Owners » **désactivé** : `CODEOWNERS` sert à demander les relecteurs, pas à bloquer (sinon le seul propriétaire d'une zone ne pourrait jamais faire relire son propre code).

Méthodes de merge autorisées : squash (branches de travail → `dev`) et merge commit (promotions). Rebase désactivé.

## Secrets GitHub à créer

Secrets d'environnement (Settings › Environments), à définir dans `staging` **et** dans `production` avec les valeurs de chaque service Render :

| Secret                   | Usage                |
| ------------------------ | -------------------- |
| `RENDER_DEPLOY_HOOK_API` | Déploiement de l'API |
| `RENDER_DEPLOY_HOOK_WEB` | Déploiement du web   |

Tant qu'ils sont absents, le job `deploy` affiche un avertissement sans échouer.

Secrets du dépôt (Settings › Secrets and variables › Actions) :

| Secret              | Usage                                                                  |
| ------------------- | ---------------------------------------------------------------------- |
| `STARTGG_API_TOKEN` | Recherche et import start.gg (sans lui : 503 sur ces routes seulement) |

L'environnement `production` peut exiger une approbation manuelle avant déploiement (Settings › Environments › production › Required reviewers).

## Hébergement (Render + Neon)

Choix justifié dans l'[ADR 0004](adr/0004-hebergement.md). Les URLs sont aussi listées dans la section **Deployments** de la page d'accueil du dépôt GitHub.

| Environnement | Web                                         | API                                         |
| ------------- | ------------------------------------------- | ------------------------------------------- |
| staging       | https://lislestart-web-staging.onrender.com | https://lislestart-api-staging.onrender.com |
| production    | https://lislestart-web.onrender.com         | https://lislestart-api.onrender.com         |

### Créer un service Render

New › Web Service › dépôt `Wavitoo/LisLeStart`, puis :

| Réglage              | API                                         | Web                                         |
| -------------------- | ------------------------------------------- | ------------------------------------------- |
| Name                 | `lislestart-api-staging` / `lislestart-api` | `lislestart-web-staging` / `lislestart-web` |
| Language             | Docker                                      | Docker                                      |
| Branch               | `main` (staging) / `prod` (production)      | idem                                        |
| Region               | Frankfurt (EU Central)                      | Frankfurt (EU Central)                      |
| Dockerfile Path      | `apps/api/Dockerfile`                       | `apps/web/Dockerfile`                       |
| Docker Build Context | `.`                                         | `.`                                         |
| Instance             | Free                                        | Free                                        |
| Health Check Path    | `/health`                                   | `/`                                         |
| Auto-Deploy          | **Off** (seule la CI déploie)               | **Off**                                     |

Variables d'environnement :

| Service  | Variable                        | Valeur                                                                                                                                                                                 |
| -------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API      | `DATABASE_URL`                  | Chaîne Neon de la branche de l'environnement, **sans `-pooler`** et sans `channel_binding`                                                                                             |
| API      | `SESSION_SECRET`                | Bouton « Generate » de Render, différent par environnement                                                                                                                             |
| API      | `API_PORT`                      | `10000` (port attendu par Render)                                                                                                                                                      |
| API      | `CORS_ORIGIN`                   | URL du web du même environnement, sans `/` final                                                                                                                                       |
| API      | `REDIS_URL`                     | Staging : URL interne de Render Key Value `lislestart-redis-staging`. Production : URL `rediss://` d'Upstash `lislestart-redis`                                                        |
| API      | `TRUST_PROXY`                   | `true` : un seul proxy de confiance (Render), l'API lit l'IP qu'il ajoute à `X-Forwarded-For`                                                                                          |
| API, Web | `WEB_PROXY_SECRET`              | Même valeur sur les deux services (`openssl rand -hex 32`, 32 caractères minimum), différente par environnement : le web relaie l'IP de ses visiteurs, voir [security.md](security.md) |
| API      | `COOKIE_SAME_SITE`              | `none` tant que le web appelle l'API sur un autre domaine, `lax` avec un proxy `/api` (voir [security.md](security.md))                                                                |
| API      | `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Premier administrateur, créé au démarrage s'il n'existe pas. Mot de passe généré, gardé dans un gestionnaire de mots de passe, puis variable retirée après le premier déploiement      |
| Web      | `HOSTNAME`                      | `0.0.0.0` (sinon Next.js n'écoute que sur le nom interne du conteneur)                                                                                                                 |

Synchronisation start.gg (#57) : les variables `SYNC_*` sont toutes facultatives (valeurs par défaut dans `.env.example` et [connectors/sync.md](connectors/sync.md#configuration)). `REDIS_URL` est nécessaire à la tâche planifiée : sans Redis, l'API répond mais la synchronisation est suspendue (503 sur son activation). `STARTGG_API_TOKEN` n'est fourni qu'en **production** (un seul jeton par produit) ; en staging, les routes start.gg répondent 503. Avec Upstash gratuit (500 000 commandes par mois), surveiller la consommation pendant les tournois synchronisés.

Enfin : Settings › Deploy Hook du service → secret `RENDER_DEPLOY_HOOK_API` ou `RENDER_DEPLOY_HOOK_WEB` de l'environnement GitHub correspondant.

### Base Neon

- Projet `lislestart`, région AWS Europe Central (Frankfurt), Postgres 18.
- Branches `production` (par défaut) et `staging`, **sans expiration** (Auto-delete désactivé).
- Accès de l'équipe : console Neon › Settings › Collaborators, par e-mail. En production, on lit, on n'écrit jamais à la main : tout changement de schéma passe par une migration Prisma dans une PR.
- En local, chacun utilise le PostgreSQL de Docker Compose, jamais une base Neon.

### Secrets

Ne jamais coller une chaîne de connexion, un hook ou un `SESSION_SECRET` dans un ticket, une PR ou une conversation. En cas de fuite : Neon › Roles › Reset password, Render › Environment › Generate, Render › Settings › Deploy Hook › Regenerate, puis mise à jour du secret GitHub.

## Tests de charge (sprint 5)

### Premiers résultats (24/12/2026, en local)

**Environnement** : une seule machine (Intel i7-9750H, 12 fils, 8 Go, WSL 2, Node 24) qui fait tourner l'API (`node`, sans build), PostgreSQL 18 en Docker, Redis et le client de test. Une seule instance d'API. Les chiffres valent pour cette machine, pas pour Render.

**Scénario** (script ponctuel, pas encore dans le dépôt) : l'administrateur crée un tournoi solo en élimination simple, 4 joueurs s'inscrivent, les matchs sont générés. Des spectateurs fictifs s'inscrivent et pronostiquent le premier match. Des clients Socket.IO anonymes s'abonnent à la room du tournoi. L'administrateur saisit le résultat, puis on mesure, pour chaque client, le délai entre l'envoi de la saisie et la réception de `match:updated`.

| Spectateurs qui pronostiquent | Clients temps réel abonnés | Abonnement de tous les clients | Saisie du résultat (HTTP) | `match:updated` reçu | Médiane |    p95 | Maximum |
| ----------------------------: | -------------------------: | -----------------------------: | ------------------------: | -------------------: | ------: | -----: | ------: |
|                            10 |                         50 |                          0,2 s |                     90 ms |              50 / 50 |   88 ms |  89 ms |   89 ms |
|                           200 |                      3 000 |                          3,2 s |                    162 ms |        3 000 / 3 000 |  133 ms | 158 ms |  162 ms |
|                            50 |                      6 000 |                          5,8 s |                    216 ms |        6 000 / 6 000 |  146 ms | 211 ms |  216 ms |

Aucune erreur de connexion ni d'abonnement. Juste après la saisie, les pronostics sont résolus : le profil d'un spectateur qui a vu juste affiche le 1er rang (sur 210 classés) et le match dans « Derniers pronostics » ; le classement du tournoi est à jour.

**Limitation de débit, à travers le web** (`API_MOCK=false`, relais `WEB_PROXY_SECRET` actif, `X-Forwarded-For` simulé comme le proxy de Render) :

| Mesure                                                                                   | Résultat                                                                                              |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 130 pages `/tournois` par 130 visiteurs distincts, en une minute, sans relais            | 120 pages avec données, puis 10 vides (API en 429 : tous les visiteurs partagent l'IP du serveur web) |
| Même mesure avec le relais                                                               | 130 pages sur 130 avec données                                                                        |
| 6 connexions avec une fausse IP différente à chaque essai                                | `401` × 5 puis `429` : la limite ne se contourne plus                                                 |
| Via le formulaire du web : 6 mauvais mots de passe d'un visiteur, puis un autre visiteur | le 1er est bloqué au 6e essai (« Trop de tentatives »), le 2e se connecte                             |

**Limites et points non mesurés**

- `standings:updated` n'est pas chronométré séparément : il part dans le même recalcul que `match:updated`, et le client recharge ensuite le classement par HTTP.
- Pas encore mesuré sur Render (réseau réel, offre gratuite, démarrage à froid) ni avec plusieurs instances d'API reliées par Redis.
- Pas de charge HTTP soutenue (k6) : des milliers de spectateurs qui rechargent le classement en même temps après `standings:updated` restent à mesurer. Le calcul du rang reprend tout le classement à chaque lecture, ce qui tient avec quelques milliers d'utilisateurs.
- Au-delà de 6 000 clients, la limite atteinte serait d'abord celle de la machine de test (un seul processus client).
