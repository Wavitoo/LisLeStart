# Application web

Next.js 15 (App Router), rendu côté serveur. Styles : Tailwind v4 avec les jetons de la maquette Figma dans `apps/web/app/globals.css` (couleurs, polices, rayons, styles de texte `type-*`).

## Pages

| Route                        | Accès          | Contenu                                                                                    |
| ---------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `/`                          | public         | Accueil : salutation et tournois à suivre                                                  |
| `/tournois`                  | public         | Tournois publics par statut (`?statut=direct`, `a-venir`, `termines`)                      |
| `/tournois/[id]`             | public         | Page d'un tournoi : arbre, participants, planning, classement                              |
| `/tournois/[id]/direct`      | public         | Dashboard en direct plein écran, à projeter en salle                                       |
| `/connexion`, `/inscription` | public         | Connexion et création de compte (joueur ou spectateur)                                     |
| `/profil`                    | connecté       | Badges et titres : statistiques, badges, choix du titre affiché                            |
| `/pronostics`                | connecté       | Mes pronostics : matchs à pronostiquer et choix passés (état, points)                      |
| `/classements`               | public         | Classement des pronostiqueurs : général, tournoi ou groupe (`?portee=`)                    |
| `/dashboard`                 | public         | Tournois en cours, liens vers leur dashboard plein écran                                   |
| `/parametres`                | public         | Préférences d'affichage (thème, police dyslexie, taille du texte), cookie `seedline-prefs` |
| `/admin`                     | administrateur | Vue d'ensemble : direct, à venir, résultats attendus, litiges, imports                     |
| `/admin/tournois`            | administrateur | Liste filtrable (statut, source, jeu), modifier, dupliquer, ouvrir                         |
| `/admin/tournois/nouveau`    | administrateur | Création de tournoi                                                                        |
| `/admin/tournois/[id]`       | administrateur | Gestion : inscriptions, check-in, seeding, planning et résultats, import CSV/JSON, modèles |
| `/admin/jeux`                | administrateur | Jeux et statistiques par manche (choix, nombre, joueur)                                    |
| `/admin/pronostics`          | administrateur | Réglages des pronostics par étape, constructeur et suivi des Pick'em                       |
| `/admin/litiges`             | administrateur | Déclarations contradictoires, preuves, décision                                            |
| `/admin/imports`             | administrateur | Recherche start.gg, import, état de synchro et limites de requêtes                         |
| `/admin/audit`               | administrateur | Journal d'audit (`GET /audit`) : filtre par action et cible, avant/après, page suivante    |

## Gabarit

- Pages publiques et back-office partagent `AppShell` (`components/site/app-shell.tsx`) : barre latérale de la maquette (sections, lien actif en `aria-current="page"`, carte profil avec déconnexion), repliée derrière un bouton « Menu » sous 1024 px. `SiteShell` la remplit pour le public, `AdminShell` pour l'administration. Seules les pages livrées y figurent.
- Icônes : SVG exportés de la maquette dans `public/icons`, toujours décoratives (`Icon` garde leur couleur, `TintedIcon` prend celle du texte).
- Statut d'un tournoi (en direct, à venir, terminé) : déduit des dates par `tournamentStatus`, à l'heure du serveur Next.

## Connexion et inscription

- Mise en page de la maquette : panneau de marque à gauche (masqué sous 1024 px), formulaire à droite, bascule « Se connecter / Créer un compte » qui garde `?suite=`.

- Formulaires react-hook-form + zod, mêmes règles que l'API (`lib/auth/schema.ts`). Erreurs sous le champ (`aria-describedby`, `aria-invalid`) et récapitulatif focalisé ; les refus de l'API sont rattachés au bon champ (email déjà utilisé, validation) ou affichés en alerte (identifiants incorrects, trop de tentatives).
- Champs `autocomplete` (`email`, `username`, `current-password`, `new-password`) et bouton « Afficher le mot de passe ».
- Les actions serveur (`lib/auth/actions.ts`) posent le cookie de session sur le domaine du site : voir [security.md](security.md#authentification-et-sessions).
- `?suite=/chemin` ramène à la page demandée après connexion ; un compte déjà connecté est redirigé.
- Avec `API_MOCK=true`, comptes et sessions sont simulés en mémoire, avec un administrateur fictif `admin@seedline.test` / `demo-seedline-admin` et un spectateur fictif `pacome@seedline.test` / `demo-seedline-spectateur`, membre du groupe d'amis simulé « LAN du jeudi » pour voir les pronostics des amis (développement et tests uniquement, jamais en production).

## Page publique d'un tournoi

- L'en-tête du tournoi est chargé avant tout envoi : un tournoi inconnu ou privé répond **404**. Les quatre sections arrivent ensuite en streaming, chacune avec son état de chargement (`<Suspense>`), son état vide et son état d'erreur : une section en panne n'empêche pas d'afficher les autres.
- Navigation interne par ancres (`#arbre`, `#participants`, `#planning`, `#classement`) : toutes les sections sont dans la page, l'adresse reflète la section.
- Arbre : bascule « Graphique / Liste » en onglets Radix (contrôle segmenté de la maquette). La vue liste est un tableau par tour (légende « Quarts de finale · 4 matchs », colonnes Match, Horaire, Participant 1, Participant 2, Score, Vainqueur, Format, État) : mêmes informations que les cartes de l'arbre. Chaque match de l'arbre a un nom accessible complet, par exemple « Quart de finale 1 : Les Hiboux 2, Brise-Glace 0, Les Hiboux gagne ».
- **Fiche d'un match** (maquette « Fiche match ») : chaque carte de l'arbre est un bouton qui ouvre une boîte de dialogue (Radix, focus piégé, Échap la ferme et rend le focus à la carte). La vue liste a un bouton « Fiche » par ligne, pour rester équivalente. Après le verrouillage : répartition du public (pourcentage et nombre par participant, en texte ; la barre est décorative), scores exacts, et choix des amis (« Moi » en premier, annoncé « vous »). Avant : un encart annonce que tout s'affichera au coup d'envoi. Sans session, un lien invite à se connecter pour voir les amis. Le verrouillage est décidé par l'API, pas par le navigateur.
- Titres : un `h1` (le tournoi), un `h2` par section, puis `h3` par tour (élimination simple) ou par partie d'arbre (tableau principal, repêchage, grande finale) avec `h4` par tour.
- La colonne latérale « Mon pronostic » et le Pick'em de la maquette sont prévus (`TournamentLayout`, prop `aside`) mais pas encore livrés.

## Dashboard en direct plein écran

Maquette « Dashboard direct » (1920 × 1080, texte ≥ 18 px), ouvert depuis le bouton « Dashboard plein écran » de la page du tournoi. Sans gabarit : rien d'autre à l'écran.

- **Colonne direct** : match en cours (score, poste, répartition du public en barre décorative et en texte), puis l'**arbre** (la partie d'arbre du match en direct, trois derniers tours) ou le **classement** de l'étape (poules, suisse). Sans match en direct : « Aucun match en cours ».
- **Colonne classements** : top 5 des pronostiqueurs du tournoi, puis « À suivre » (deux prochains matchs, deux derniers résultats).
- **Barre de contrôle** (`role="toolbar"`) : visible au mouvement de souris ou au clavier, masquée après 3 s si le focus n'y est pas. « Quitter · Échap » (retour à la page du tournoi), onglets Arbre / Classement, interrupteur « Alterner toutes les 20 s » (actif par défaut quand les deux vues existent), « Plein écran · F ». En plein écran, Échap en sort (réservé par le navigateur).
- **Temps réel** : abonnement Socket.IO à la room du tournoi ([realtime.md](realtime.md)) ; `match:updated` et `standings:updated` déclenchent un `router.refresh()` (regroupés sur 1 s). Rechargement de secours toutes les 30 s si le temps réel ne répond pas (API simulée, coupure).
- **Accessibilité** : écran projeté, donc annonces lecteur d'écran coupées (pas de région `aria-live`, note « Direct et répartition » de la maquette). Chaque match de l'arbre a son nom accessible complet, les classements sont des tableaux avec en-têtes, les états ont un mot ou une icône.
- Une donnée en panne (arbre, classement, planning, pronostiqueurs) n'affiche son message que dans son panneau.

## Contrat d'API (lecture publique, sans session)

Types dans `packages/shared`. Toutes ces routes sont servies par l'API (module `tournaments`, #175). Pour développer sans backend, `API_MOCK=true` (ignoré en production) branche `createMockPublicApi()` sur des tournois fictifs (`coupe-hiver`, `open-echecs`, `rondes-echecs`, `grand-prix-kart`, `ligue-babyfoot`). Le test `lib/api/routes.contract.test.ts` échoue si le web appelle un chemin que les contrôleurs de l'API ne déclarent pas.

| Route                               | Réponse                          | Notes                                                   |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------- |
| `GET /tournaments`                  | `TournamentListResponse`         | Déjà décrit dans [mobile.md](mobile.md)                 |
| `GET /tournaments/:id`              | `TournamentDetail`               | 404 si inconnu ou non public                            |
| `GET /tournaments/:id/bracket`      | `TournamentBracketResponse`      | Voir [mobile.md](mobile.md), avec les ajouts ci-dessous |
| `GET /tournaments/:id/participants` | `TournamentParticipantsResponse` | Inscriptions acceptées seulement, par tête de série     |
| `GET /tournaments/:id/schedule`     | `TournamentScheduleDto` (#46)    | Par jour (fuseau du tournoi) et tour ; voir schedule.md |
| `GET /tournaments/:id/standings`    | `{ stages: StageStandings[] }`   | Par étape, puis par poule ; `points` null pour un arbre |

`participants` : check-in `checked_in`, `absent` (fenêtre close sans check-in) ou `pending` ; `rosterSize` seulement en mode équipe. `standings` : calculé par le moteur (`stageRanking`) ; une étape sans match ou dont le classement n'est pas encore calculable est omise. Victoires, défaites et nuls comptés sur les matchs terminés ou forfaits à deux participants, nuls seulement en poules. Le planning est aplati côté web (`toScheduledMatches`) : seuls les matchs planifiés, complétés du nom d'étape, du tour et du vainqueur lus dans l'arbre.

Ajouts au contrat de l'arbre, tous facultatifs (le mobile n'est pas touché) :

- `BracketRound.side` : `winners`, `losers` ou `grand_final` en élimination double ; absent en élimination simple. Les tours d'une même partie se suivent.
- `BracketSlot.placeholder` (et le même champ dans les emplacements de `ScheduledMatch`) : origine d'un emplacement à déterminer, par exemple « Vainqueur demie 1 », « Perdant demie 2 ».
- `BracketMatch.station` : poste, table ou terrain.

Exempt : `isBye: true`, le match est `done` et `winnerId` désigne l'autre participant.

### Pronostics : répartition du public et amis

Servies par l'API (module `predictions`) ; simulées par `createMockPredictionsApi()` avec `API_MOCK=true`. Seuls les matchs **verrouillés** (lancés, ou heure de début passée sur l'horloge du serveur) y figurent : voir [predictions.md](predictions.md).

| Route                                      | Session   | Réponse                               | Notes                                                                 |
| ------------------------------------------ | --------- | ------------------------------------- | --------------------------------------------------------------------- |
| `GET /tournaments/:id/predictions/crowd`   | non       | `TournamentCrowdResponse`             | Par match : nombre, part par participant (0 % compris), scores exacts |
| `GET /tournaments/:id/predictions/friends` | oui (401) | `TournamentFriendPredictionsResponse` | Mes pronostics et ceux des membres de mes groupes d'amis              |

| `GET /leaderboards?scope=tournament&id=…` | non | `LeaderboardResponse` | Dashboard : top des pronostiqueurs du tournoi (voir [mobile.md](mobile.md)) |

Les deux premières routes répondent 404 pour un tournoi inconnu ou sur invitation. Le serveur Next relaie le cookie de session pour `friends` ; si l'une des deux est en panne, la fiche l'indique sans masquer l'arbre.

## Badges et titres (connecté)

| Route             | Réponse (`@lislestart/shared`) | Notes                                                                   |
| ----------------- | ------------------------------ | ----------------------------------------------------------------------- |
| `GET /me/profile` | `UserProfile`                  | Titre, statistiques, tous les badges (obtenus ou non, avec progression) |
| `GET /me/badges`  | `Badge[]`                      | Badges obtenus seulement (contrat mobile)                               |
| `PUT /me/title`   | `UserProfile`                  | `{ "badgeId": "…" \| null }` ; 400 si le badge n'est pas obtenu         |

Règles dans [predictions.md](predictions.md#badges-et-titres). `rank` (carte « Rang général », position au classement général et nombre de classés) et `recentPredictions` (« Derniers pronostics », les 5 derniers pronostics résolus) sont fournis par l'API. Le titre se choisit par un formulaire classique (boutons radio puis « Enregistrer le titre ») : il marche sans JavaScript et le résultat est annoncé par une zone `role="status"`.

### Groupes d'amis et classement privé

Pages `/groupes` (mes groupes, avec mon rang et le premier de chacun ; boutons « Créer un groupe » et « Rejoindre avec un code ») et `/groupes/:id` (classement du groupe, lien et code d'invitation à copier). Le lien d'invitation est `/groupes?code=K7PM-Q2XD` : il ouvre la fenêtre « Rejoindre » déjà remplie, après connexion si besoin. Servies par l'API (module `groups`) ; simulées par `createMockGroupsApi()` avec `API_MOCK=true` (Pacôme est dans « LAN du jeudi », « Babyfoot du midi » se rejoint avec `BABY-F7MD`).

| Route                                | Session   | Réponse               | Notes                                                                            |
| ------------------------------------ | --------- | --------------------- | -------------------------------------------------------------------------------- |
| `GET /me/groups`                     | oui (401) | `FriendGroup[]`       | Triés par nom                                                                    |
| `POST /groups` `{ name }`            | oui (401) | `FriendGroup` (201)   | 1 à 40 caractères ; le créateur est le premier membre                            |
| `POST /groups/join` `{ code }`       | oui (401) | `FriendGroup` (200)   | Code ou lien collé, casse et tiret ignorés ; 400 mal formé, 404 inconnu ; 10/min |
| `GET /leaderboards?scope=group&id=…` | oui (401) | `LeaderboardResponse` | 10 premiers + `me` ; ex æquo au même rang ; 403 non-membre, 404 inconnu          |

Points d'un membre : somme des points de ses pronostics et de ses Pick'em résolus, tous tournois confondus.

## Back-office

- Toutes les écritures passent par les actions serveur de `app/admin/actions.ts` : contrôle du rôle (l'API revérifie), lecture du formulaire, relais à l'API avec la session, puis rechargement de `/admin`. Le résultat s'affiche à côté du bouton et il est annoncé par une zone `role="status"` du gabarit (`AnnouncerProvider`), qui reste montée même quand le formulaire disparaît (inscription acceptée, litige tranché).
- Tournoi importé (`readOnly`) : la page de gestion n'affiche qu'un encart « Lecture seule » avec le lien vers la source ; pas de duplication.
- Seeding manuel au clavier (Monter / Descendre, position annoncée). Champs date et heure toujours en heure de Paris (`lib/admin/paris-time.ts`).
- Import CSV/JSON (`components/admin/import-panel.tsx`) : participants, seeding (avec la phase) ou résultats (avec la phase, correction sur demande), au format de [import.md](import.md). Le fichier part à l'API, qui le contrôle ligne par ligne et renvoie un aperçu sans rien appliquer (erreurs liées à la ligne et à la colonne) ; l'admin valide (en acceptant, si demandé, les résultats ou pronostics invalidés en aval) ou abandonne. Seul le dernier import validé est annulable.
- Planning : postes créés depuis la page du tournoi, puis choisis dans une liste pour chaque match. Disqualification : motif obligatoire (journal d'audit) et sort des matchs déjà joués (conservés ou annulés).
- Constructeur Pick'em (maquette « Admin — questions Pick'em », `lib/admin/pickem-builder.ts`) : un modèle n'est proposé qu'avec des sujets résolubles à partir des statistiques que l'API dit relevées ; ce qui manque est écrit (« non relevé pour ce tournoi, donc non proposé »).

### Contrat d'API du back-office (réservé aux administrateurs)

Types dans `packages/shared`. Les lectures agrégées sont servies par le module `admin` de l'API (`/admin/*`, #175) ; les écritures passent par les routes métier des autres modules, celles que le mobile et les tests utilisent. Avec `API_MOCK=true`, `createMockAdminStore()` simule le tout (rechercher « panne » sur la page d'imports simule un start.gg qui ne répond pas). Une erreur 400/404/409 porte un `message` affiché à l'administrateur. Chaque écriture marquée « audit » est inscrite au journal d'audit.

| Route                                                                                                             | Corps / réponse                                                        | Notes                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/overview`                                                                                             | `AdminOverview`                                                        |                                                                                                                                                                                              |
| `GET /admin/tournaments`                                                                                          | `AdminTournamentSummary[]`                                             | Brouillons, privés et importés compris                                                                                                                                                       |
| `GET /admin/tournaments/:id`                                                                                      | `AdminTournamentDetail`                                                | Inscriptions, matchs, postes, imports validés ; 404                                                                                                                                          |
| `GET /admin/tournaments/:id/prediction-settings`                                                                  | `PredictionSettings[]`                                                 | Une entrée par étape                                                                                                                                                                         |
| `GET /admin/disputes`                                                                                             | `Dispute[]`                                                            | Avec le `bestOf` du match et ses `participants` dans l'ordre des emplacements (l'adversaire qui conteste sans déclarer compris)                                                              |
| `GET /admin/startgg`                                                                                              | `StartggStatusResponse`                                                | `configured` false sans jeton (« Connecteur start.gg non configuré ») ; `rateLimit` : quota restant                                                                                          |
| `GET /games`, `POST /games`, `POST /games/:id/statistics`                                                         | `Game`                                                                 |                                                                                                                                                                                              |
| `POST /tournaments` puis `PUT /tournaments/:id/registration-settings`, `check-in-settings`, `registration-fields` | formulaire converti par `lib/api/tournament-payload.ts` → tournoi créé | Les réglages d'inscription passent en PUT après la création ; si l'un échoue, le tournoi existe déjà et l'UI le dit. Liste d'attente du formulaire ignorée ; postes séparés par des virgules |
| `POST /tournaments/:id/duplicate`                                                                                 | `{ name, startsAt, endsAt }` → tournoi créé                            | Sans inscrits ni matchs ; refusé si importé                                                                                                                                                  |
| `POST /tournaments/:id/template`                                                                                  | `{ name }`                                                             |                                                                                                                                                                                              |
| `POST /tournaments/:id/registrations/:rid/accept\|reject\|waitlist\|reopen`                                       | —                                                                      |                                                                                                                                                                                              |
| `PUT /tournaments/:id/check-in-settings`                                                                          | `{ opensAt, closesAt }` ou `null`                                      |                                                                                                                                                                                              |
| `POST /tournaments/:id/check-in/process`                                                                          | —                                                                      | Absents remplacés par la liste d'attente                                                                                                                                                     |
| `PUT /stages/:id/seeding`                                                                                         | `{ mode: "MANUAL", order: teamId[] }` ou `{ mode: "AUTO" }`            | Première phase du tournoi                                                                                                                                                                    |
| `POST /tournaments/:id/stations`                                                                                  | `{ name }`                                                             | Poste, table ou terrain                                                                                                                                                                      |
| `PATCH /matches/:id/schedule`                                                                                     | `{ scheduledAt, estimatedDurationMinutes, stationId }`                 | Voir [schedule.md](schedule.md)                                                                                                                                                              |
| `POST /matches/:id/result`, `…/result/correct`                                                                    | `{ games }` (+ `reason` pour corriger)                                 | Audit, recalcul en cascade                                                                                                                                                                   |
| `POST /matches/:id/forfeit`, `POST /matches/:id/late`                                                             | `{ forfeitingTeamId }`, `{ teamId }`                                   | Audit                                                                                                                                                                                        |
| `POST /tournaments/:id/teams/:teamId/disqualify`                                                                  | `{ scope: "tournament", policy: "keep"\|"void", reason }`              | Audit, recalcul en cascade                                                                                                                                                                   |
| `POST /tournaments/:id/imports?kind=&stageId=&allowCorrections=`                                                  | fichier multipart → `ImportBatchView` (aperçu)                         | Rien n'est appliqué ; voir [import.md](import.md)                                                                                                                                            |
| `POST /imports/:id/commit`, `DELETE /imports/:id`                                                                 | `{ confirmInvalidation }`, —                                           | Valider ou abandonner l'aperçu                                                                                                                                                               |
| `POST /imports/:id/revert`                                                                                        | —                                                                      | Dernier import validé seulement                                                                                                                                                              |
| `PUT /stages/:id/prediction-mode`                                                                                 | `{ mode: "MATCH"\|"BRACKET"\|"BOTH" }`                                 |                                                                                                                                                                                              |
| `PUT /stages/:id/prediction-scoring`                                                                              | `{ winnerPoints, exactScoreBonus, progression }`                       | Audit ; 409 une fois la phase commencée                                                                                                                                                      |
| `GET/POST /admin/tournaments/:id/pickem`                                                                          | `AdminPickemResponse`, `PickemQuestionInput`                           | Audit ; sujet non résoluble refusé                                                                                                                                                           |
| `POST /admin/pickem/:id/cancel`                                                                                   | `{ reason }`                                                           | Participants prévenus avec le motif                                                                                                                                                          |
| `POST /disputes/:id/resolve`                                                                                      | `{ decision: "SET_RESULT", games, note }`                              | Audit, recalcul en cascade                                                                                                                                                                   |
| `GET /audit?action=&target=&cursor=`                                                                              | `AuditEntry[]`                                                         | 50 par page                                                                                                                                                                                  |
| `GET /connectors/startgg/search?name=`                                                                            | résultats de recherche                                                 | 503 si start.gg ne répond pas                                                                                                                                                                |
| `POST /connectors/startgg/resolve`, `…/import`                                                                    | `{ reference }`                                                        | Événement principal importé en lecture seule                                                                                                                                                 |
| `POST /tournaments/:id/sync/run`                                                                                  | —                                                                      | Synchro immédiate                                                                                                                                                                            |

## Tests

- `pnpm --filter @lislestart/web test` : Vitest (schémas, formats, clients d'API, actions serveur du back-office, composants avec Testing Library). `routes.contract.test.ts` compare les chemins appelés par le web aux contrôleurs de l'API. Côté API, `test/web-clients.contract.test.ts` fait passer chaque écriture des vrais clients web (et du client de l'app mobile) par l'API complète (en mémoire) et échoue sur tout refus de forme : champ invalide, corps ou en-tête refusé par Fastify, route inexistante ; `test/tournament-form.contract.test.ts` fait de même pour le formulaire de création. Dans l'autre sens, `test/web-responses.contract.test.ts` exige à la compilation (`pnpm typecheck`) que la réponse JSON de chaque route lue par le web soit assignable au type que le web ou le mobile suppose.
- `pnpm --filter @lislestart/web coverage` : couverture Vitest de `app/`, `components/` et `lib/`. Les pages et les actions serveur sont couvertes par Playwright, pas par cette mesure.
- `pnpm --filter @lislestart/web test:e2e` : Playwright + axe-core (WCAG 2.2 A/AA), avec l'API simulée. Installer le navigateur une fois : `pnpm --filter @lislestart/web exec playwright install chromium`.
- `pnpm --filter @lislestart/web test:e2e:api` : Playwright contre la **vraie API** (`API_MOCK=false`, dossier `e2e-api/`). Prérequis : `docker compose up -d db redis`, base migrée et seedée, API lancée (`pnpm --filter @lislestart/api dev`) ; `ADMIN_EMAIL` / `ADMIN_PASSWORD` sont lus dans le `.env` racine. Couvre les 22 pages (publiques, espace connecté, back-office, avec refus du back-office à un spectateur), la publication d'un tournoi depuis le formulaire (réglages relus en base), le parcours des inscriptions (accepter, liste d'attente, « Accepter » refusé quand c'est complet, rouvrir, refuser, promotion après un retrait), un pronostic résolu par la saisie du résultat, un groupe d'amis créé puis rejoint par son code, l'ajout d'un jeu, une question Pick'em, un poste et le planning d'un match, le seeding manuel (gardé après rechargement), le check-in (un présent, puis absents marqués après la fermeture), l'import CSV (erreur par ligne, validation, annulation), un litige né d'une contestation puis tranché, la page start.gg sans jeton, et la connexion/déconnexion. L'import start.gg réel n'est pas joué (réseau et quota externes) : `operations.spec.ts` le saute si un jeton est configuré. Les tests créent leurs tournois et des comptes fictifs `e2e-joueur*@example.test` et `e2e-fan@example.test` ; les sessions sont gardées dans `e2e-api/.auth/` (non versionné) pour rester sous les limites de débit de l'API. Pas lancé en CI (pas de base en CI). En local, tout part de la même IP (127.0.0.1) : pendant un lancement et la minute qui suit, la limite de 120 requêtes par minute de l'API peut renvoyer des 429 au site ouvert sur :3000 (« Tournoi indisponible »). Il suffit d'attendre une minute.
