# Sécurité

Synthèse dans [SECURITY.md](../SECURITY.md). Ce document détaille les choix et sert de checklist pour la revue OWASP du sprint 5.

## Checklist Top 10 OWASP (2021)

| Risque                     | Mesure prévue                                                                                                  | Statut             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------ |
| A01 Contrôle d'accès       | Garde globale (toute route exige une session sauf `@Public()`), `@Roles()`, `assertOwnerOrAdmin` contre l'IDOR | Fait               |
| A02 Cryptographie          | Argon2id (19 Mio, t=2, p=1), HTTPS en ligne, cookies `Secure` en production                                    | Fait               |
| A03 Injection              | Prisma (requêtes paramétrées), validation des entrées, import CSV/JSON au schéma strict                        | À faire            |
| A04 Conception             | Verrouillage serveur des pronostics, journal d'audit                                                           | Fait               |
| A05 Configuration          | En-têtes de sécurité, CORS restreint, pas de stack trace en production                                         | Partiel (web)      |
| A06 Composants vulnérables | Dependabot, `pnpm audit` en CI                                                                                 | Fait               |
| A07 Authentification       | Sessions Redis révocables, cookie `HttpOnly` `SameSite`, 5 tentatives/min, pas de fixation de session          | Fait               |
| A08 Intégrité              | Lockfile, CI obligatoire avant merge, secrets dans GitHub                                                      | Fait               |
| A09 Journalisation         | Journal d'audit en ajout seul, logs sans données sensibles                                                     | Fait (trigger SQL) |
| A10 SSRF                   | Connecteurs limités à des URL autorisées (start.gg)                                                            | Fait (#56)         |

## Authentification et sessions

- **Endpoints** : `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` (détail dans OpenAPI, `/docs`). L'inscription ne propose que joueur ou spectateur : aucune route ne permet de devenir administrateur.
- **Premier administrateur** : créé au démarrage de l'API à partir de `ADMIN_EMAIL` et `ADMIN_PASSWORD` (12 caractères minimum), s'il n'existe pas. Un compte existant non administrateur n'est **jamais promu** : sinon, s'inscrire avec cet email avant le premier démarrage donnerait les droits d'admin. Une fois le compte créé, `ADMIN_PASSWORD` est ignoré et peut être retiré de l'environnement.
- **Mots de passe** : Argon2id aux paramètres minimaux de l'OWASP. Un email inconnu coûte le même temps qu'un mauvais mot de passe, avec le même message (« Email ou mot de passe incorrect. »).
- **Sessions** : identifiant aléatoire de 256 bits dans le cookie `sid`. Redis ne stocke qu'un HMAC de cet identifiant (clé `SESSION_SECRET`) : une copie de Redis ne donne aucun cookie valide. Durée de vie glissante de 7 jours, nouvelle session à chaque connexion, suppression à la déconnexion.
- **Cookie** : `HttpOnly`, `SameSite=Lax` par défaut (`COOKIE_SAME_SITE`), `Secure` en production ou avec `SameSite=None`.
- **CSRF** : `SameSite` et corps JSON obligatoire ; un formulaire HTML venu d'un autre site est refusé.
- **Limitation de débit** : 120 requêtes par minute et par IP, 5 sur l'inscription et la connexion. Derrière le proxy de l'hébergeur, `TRUST_PROXY=true` (un proxy de confiance) pour lire la vraie IP.
- **Erreurs de validation** : `400` avec une entrée par champ (`errors: [{ field, message }]`), à afficher à côté du champ ; les champs inconnus sont refusés.

En ligne, le web et l'API sont sur deux sous-domaines de `onrender.com`, que les navigateurs traitent comme deux sites distincts : un cookie `Lax` n'y est pas envoyé par `fetch`. Deux options : faire passer les appels du web par un proxy (réécriture `/api` vers l'API dans Next.js, recommandé), ou `COOKIE_SAME_SITE=none`.

**Session côté web (choix retenu).** Le navigateur ne parle qu'au serveur Next. Les pages `/connexion` et `/inscription` appellent des actions serveur qui relaient la requête à l'API, lisent le `sid` dans sa réponse et posent elles-mêmes le cookie sur le domaine du site (`HttpOnly`, `SameSite=Lax`, `Secure` en production). Le serveur Next relaie ensuite ce cookie à l'API pour `GET /auth/me` et les routes d'administration. Le `?suite=` de la connexion n'accepte que des chemins internes (pas de redirection ouverte). Avant le chargement de JavaScript, les formulaires envoient en `POST` : le mot de passe ne passe jamais dans l'URL.

**IP du client et limitation de débit** (`apps/api/src/common/client-ip.ts`, `apps/web/lib/api/forward.ts`).

- `X-Forwarded-For` est en partie écrit par le client. `TRUST_PROXY` donne le **nombre** de proxys de confiance devant l'API (`true` = 1, celui de Render) : l'API retient l'entrée ajoutée par ce proxy, jamais la première (falsifiable). Le serveur Next applique la même règle à ses visiteurs (dernière entrée).
- Le serveur Next appelle l'API pour tous ses visiteurs (pages rendues côté serveur, actions) : sans relais, ils partageraient une seule IP, donc une seule limite (120 requêtes par minute pour tout le site, 5 connexions par minute pour tout le monde). Chaque appel du serveur Next porte donc l'IP du visiteur dans `x-seedline-client-ip`, avec le secret partagé `WEB_PROXY_SECRET` dans `x-seedline-web-secret`. L'API ne croit cette IP qu'avec le bon secret (comparaison à temps constant) ; sinon elle garde l'IP de la requête. Sans `WEB_PROXY_SECRET` (en local), aucun relais.

## Temps réel

Socket.IO est en lecture seule pour le client : il ne peut que s'abonner à un tournoi ou à un match. Un tournoi privé est réservé aux administrateurs et répond comme un tournoi inexistant. Les identifiants sont validés et chaque connexion est limitée à 20 abonnements. La limitation de débit HTTP ne s'applique pas aux sockets. Détail dans [realtime.md](realtime.md).

## Intégrité des pronostics

Un pronostic n'est accepté que tant que le match est ouvert, et c'est l'**API** qui en décide, sur **l'horloge du serveur**. Le match se ferme au plus tôt de son début réel et de son début prévu, ou dès qu'il est en direct, en litige ou terminé. Une seule règle décide (`getPredictionLock`, moteur), dans la même transaction que l'écriture, avec le match relu sous verrou de ligne. Le lancement d'un match (`POST /matches/:id/start`, administrateur, journalisé « match.started ») prend un verrou exclusif sur ce match. Aucune heure venue du client n'est utilisée : en-têtes (`Date`, `X-Request-Time`, `X-Forwarded-*`), paramètres de requête et cookies sont ignorés, et un champ d'heure dans le corps est refusé (400). Un test (`prediction-writes.guard.test.ts`) échoue si du code de l'API écrit dans `Prediction` hors du service de pronostics (seule autre écriture permise : les points posés par le recalcul). Détail, raisons de refus et limites (décalage d'horloge entre instances) : [predictions.md](predictions.md#verrouillage-des-pronostics-54).

## Preuves des litiges (envoi de fichiers)

Les captures jointes à un litige (#44) sont le seul envoi de fichiers de la plateforme. Type reconnu par les **octets** (PNG, JPEG, WebP seulement ; SVG, HTML, PDF, exécutables refusés en 415), taille imposée **pendant la lecture** (413 au premier octet de trop), dimensions bornées, multipart borné (un fichier, deux parties), nom envoyé **ignoré** (clé UUID aléatoire, jamais un chemin), métadonnées EXIF/GPS retirées, SHA-256 journalisé, débit limité. Lecture uniquement par l'API après contrôle des droits (404 pour un tiers), en pièce jointe avec `nosniff`, `private, no-store` et une CSP `default-src 'none'; sandbox` ; jamais d'URL directe du stockage. Les liens (`https` seulement) ne sont **jamais suivis** par le serveur (pas de SSRF). Conservation limitée (90 jours après clôture par défaut). Détail : [results-disputes.md](results-disputes.md#preuves--types-limites-et-sécurité).

## Journal d'audit

`AuditService.record()` (module global) enregistre l'auteur, l'action, la cible, l'état avant, l'état après et la date, de préférence dans la transaction de l'action décrite. Actions : `tournament.created`, `match.started`, `score.entered`, `score.corrected`, `dispute.decided`, `pickem.created`, `pickem.resolved`, `pickem.cancelled` ; équipes (#31) : `team.created`, `team.disbanded`, `team.member.joined`, `team.member.left`, `team.member.removed`, `team.member.roleChanged`, `team.captain.transferred`, `team.invitation.created`, `team.invitation.revoked` (identifiants seulement, jamais de jeton ni de pseudo). Liste complète : `AUDIT_ACTIONS` dans `apps/api/src/audit/audit.service.ts`. Lecture réservée aux administrateurs : `GET /audit` (filtres `target` et `action`, pagination par curseur).

Ajout seul, garanti à deux niveaux : le service n'expose ni modification ni suppression, et un trigger PostgreSQL (migration `audit_log_append_only`) refuse `UPDATE`, `DELETE` et `TRUNCATE` sur `AuditLog`, quel que soit le code qui les tente. Un compte qui a des entrées ne peut pas être supprimé (clé étrangère `RESTRICT`).

L'historique des résultats (`ResultEvent`, ADR 0005) est lui aussi en ajout seul : une correction ajoute un événement `CORRECTED`, elle ne réécrit jamais l'ancien. Le client Prisma de l'application (extension `appendOnly`, `apps/api/src/prisma/prisma.service.ts`) refuse `update`, `updateMany`, `upsert`, `delete` et `deleteMany` sur `ResultEvent` et `AuditLog`, transactions comprises. Les suppressions en cascade faites par la base (suppression d'un tournoi) restent possibles. Actions journalisées pour les résultats : `score.entered`, `score.corrected` (avant, après, motif, auteur) et `result.invalidated` (un résultat en aval remis à zéro par une correction).

## Secrets

- Jamais dans le dépôt ni dans l'historique : `.env` ignoré, Gitleaks en pre-commit et en CI.
- Jetons d'invitation dans une équipe (#31) : 256 bits aléatoires, **seul leur hachage SHA-256 est stocké**, renvoyés une seule fois (réponse `no-store`), envoyés dans le corps des requêtes (jamais dans une URL de l'API), absents des journaux, de l'audit et des messages d'erreur ; usage consommé par une mise à jour conditionnelle atomique ; limite de débit stricte. Côté web : jeton après `#` et `Referrer-Policy: no-referrer` sur la page d'invitation. Voir [teams.md](teams.md#sécurité-du-jeton).
- Jeton start.gg : variable `STARTGG_API_TOKEN` uniquement, fournie par les secrets de l'hébergeur. Il n'est jamais journalisé ni renvoyé (`SecretToken`), et la CI n'en a pas besoin : les tests utilisent des mocks hors ligne. L'URL collée par un administrateur n'est jamais appelée : seul le chemin est extrait, et l'hôte doit être `start.gg` ou `www.start.gg`. Les requêtes partent toujours vers l'adresse fixe de l'API, sans suivre de redirection. Voir le [guide des connecteurs](connectors/guide.md#gestion-du-jeton).

## Dépendances : correctifs et exceptions

`pnpm audit --prod --audit-level high` tourne en CI. Les failles corrigeables le sont par une montée de version ou un `pnpm.overrides` dans le `package.json` racine (`fastify`, `postcss`).

Exceptions acceptées (`pnpm.auditConfig.ignoreGhsas`), toutes limitées aux **outils de build**, jamais exécutées dans l'API, le web déployé ni l'APK :

| Avis                  | Paquet         | Tiré par                    | Raison                                                    | À revoir             |
| --------------------- | -------------- | --------------------------- | --------------------------------------------------------- | -------------------- |
| `GHSA-86w9-cpqp-85rv` | `node-forge`   | `expo` › `@expo/cli`        | Aucun correctif publié ; signature de certificats en dev  | Montée du SDK Expo   |
| `GHSA-5p2g-fcmc-qvqq` | `image-size`   | `expo` › `metro`            | Correctif en version majeure 2, incompatible avec Metro   | Montée du SDK Expo   |
| `GHSA-w3rx-r6r6-pgpr` | `image-size`   | `expo` › `metro`            | Idem                                                      | Montée du SDK Expo   |
| `GHSA-ggr8-5vv4-36mx` | `deepmerge-ts` | `prisma` › `@prisma/config` | Correctif en version majeure 8 ; lecture de config du CLI | Montée vers Prisma 7 |

Toute nouvelle exception doit être ajoutée à ce tableau dans la même PR.

Alertes Dependabot de gravité moyenne ou basse, hors du seuil de la CI, tolérées pour la même raison (outils de développement ou de build, aucun correctif compatible) et fermées sur GitHub avec le motif « Risk is tolerable » :

| Avis                  | Paquet      | Tiré par                                            | Raison                                                             | À revoir                       |
| --------------------- | ----------- | --------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------ |
| `GHSA-g3hv-75wg-m249` | `minimatch` | `eslint`, `typescript-eslint`, `expo` › `@expo/cli` | Correctif en version majeure 11, pas encore accepté par ces outils | Montée d'ESLint et du SDK Expo |
| `GHSA-3g3m-2fjr-6pw4` | `glob`      | `expo` › `@expo/cli`                                | Correctif en version majeure 14 ; CLI de développement             | Montée du SDK Expo             |
| `GHSA-gcqx-w48m-w2h4` | `deepmerge` | `expo` › `@expo/config`                             | Aucun correctif publié ; lecture de la config de l'app au build    | Montée du SDK Expo             |
