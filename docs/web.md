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

Types dans `packages/shared`. Tant que ces routes n'existent pas côté API, le web les simule : `API_MOCK=true` (ignoré en production) branche `createMockPublicApi()` sur trois tournois fictifs (`coupe-hiver`, `open-echecs`, `ligue-babyfoot`).

| Route                               | Réponse                          | Notes                                                   |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------- |
| `GET /tournaments`                  | `TournamentListResponse`         | Déjà décrit dans [mobile.md](mobile.md)                 |
| `GET /tournaments/:id`              | `TournamentDetail`               | 404 si inconnu ou non public                            |
| `GET /tournaments/:id/bracket`      | `TournamentBracketResponse`      | Voir [mobile.md](mobile.md), avec les ajouts ci-dessous |
| `GET /tournaments/:id/participants` | `TournamentParticipantsResponse` | Tête de série, joueurs inscrits (équipes), check-in     |
| `GET /tournaments/:id/schedule`     | `TournamentScheduleDto` (#46)    | Par jour (fuseau du tournoi) et tour ; voir schedule.md |
| `GET /tournaments/:id/standings`    | `{ stages: StageStandings[] }`   | Par étape, puis par poule ; `points` null pour un arbre |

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

Règles dans [predictions.md](predictions.md#badges-et-titres). `rank` (carte « Rang général »), `recentPredictions` (« Derniers pronostics ») et les badges Œil de lynx, Arbre parfait et Rassembleur ne sont **pas encore fournis par l'API** : ils viennent de l'API simulée (`API_MOCK=true`) et les cartes sont masquées sans eux. À brancher : voir les `TODO(backend)`. Le titre se choisit par un formulaire classique (boutons radio puis « Enregistrer le titre ») : il marche sans JavaScript et le résultat est annoncé par une zone `role="status"`.

### Groupes d'amis et classement privé

Pages `/groupes` (mes groupes, avec mon rang et le premier de chacun ; boutons « Créer un groupe » et « Rejoindre avec un code ») et `/groupes/:id` (classement du groupe, lien et code d'invitation à copier). Le lien d'invitation est `/groupes?code=K7PM-Q2XD` : il ouvre la fenêtre « Rejoindre » déjà remplie, après connexion si besoin. Servies par l'API (module `groups`) ; simulées par `createMockGroupsApi()` avec `API_MOCK=true` (Pacôme est dans « LAN du jeudi », « Babyfoot du midi » se rejoint avec `BABY-F7MD`).

| Route                                | Session   | Réponse               | Notes                                                                            |
| ------------------------------------ | --------- | --------------------- | -------------------------------------------------------------------------------- |
| `GET /me/groups`                     | oui (401) | `FriendGroup[]`       | Triés par nom                                                                    |
| `POST /groups` `{ name }`            | oui (401) | `FriendGroup` (201)   | 1 à 40 caractères ; le créateur est le premier membre                            |
| `POST /groups/join` `{ code }`       | oui (401) | `FriendGroup` (200)   | Code ou lien collé, casse et tiret ignorés ; 400 mal formé, 404 inconnu ; 10/min |
| `GET /leaderboards?scope=group&id=…` | oui (401) | `LeaderboardResponse` | 10 premiers + `me` ; ex æquo au même rang ; 403 non-membre, 404 inconnu          |

Points d'un membre : somme des points de ses pronostics et de ses Pick'em résolus, tous tournois confondus. Les portées `global` et `tournament` arrivent avec l'issue « Classements par tournoi, saison et général » (400 en attendant).

## Back-office

- Toutes les écritures passent par les actions serveur de `app/admin/actions.ts` : contrôle du rôle (l'API revérifie), lecture du formulaire, relais à l'API avec la session, puis rechargement de `/admin`. Le résultat s'affiche à côté du bouton et il est annoncé par une zone `role="status"` du gabarit (`AnnouncerProvider`), qui reste montée même quand le formulaire disparaît (inscription acceptée, litige tranché).
- Tournoi importé (`readOnly`) : la page de gestion n'affiche qu'un encart « Lecture seule » avec le lien vers la source ; pas de duplication.
- Seeding manuel au clavier (Monter / Descendre, position annoncée). Champs date et heure toujours en heure de Paris (`lib/admin/paris-time.ts`).
- Import CSV/JSON (`lib/admin/import-rows.ts`) : participants (`nom`, `tete_de_serie`, `joueurs` séparés par `|`) ou résultats (`match`, `score` « 2-1 »). Contrôle ligne par ligne et aperçu dans le navigateur ; l'action serveur refait le même contrôle avant l'envoi. Seul le dernier import est annulable.
- Constructeur Pick'em (maquette « Admin — questions Pick'em », `lib/admin/pickem-builder.ts`) : un modèle n'est proposé qu'avec des sujets résolubles à partir des statistiques que l'API dit relevées ; ce qui manque est écrit (« non relevé pour ce tournoi, donc non proposé »).

### Contrat d'API du back-office (proposé, réservé aux administrateurs)

Types dans `packages/shared`. Existent côté API : `GET/POST /games`, `POST /games/:id/statistics`, et le Pick'em (`GET/POST /admin/tournaments/:id/pickem`, `POST /admin/pickem/:id/publish|cancel`) ; le reste est simulé par `createMockAdminStore()` avec `API_MOCK=true` (rechercher « panne » sur la page d'imports simule un start.gg qui ne répond pas). Les écritures répondent `AdminWriteResponse` (`message` affiché à l'administrateur) ou une erreur 400/404/409 avec `message`. Chaque écriture marquée « audit » est inscrite au journal d'audit.

| Route                                                 | Corps / réponse                                        | Notes                                                  |
| ----------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| `GET /admin/overview`                                 | `AdminOverview`                                        |                                                        |
| `GET /admin/tournaments`                              | `AdminTournamentSummary[]`                             | Brouillons, privés et importés compris                 |
| `GET /admin/tournaments/:id`                          | `AdminTournamentDetail`                                | 404 si inconnu                                         |
| `POST /admin/tournaments/:id/duplicate`               | → `CreatedTournament`                                  | Sans inscrits ni matchs ; refusé si importé            |
| `POST /admin/tournaments/:id/template`                | `{ name }`                                             |                                                        |
| `PATCH /admin/tournaments/:id/registrations/:regId`   | `{ status: RegistrationStatus }`                       |                                                        |
| `PUT /admin/tournaments/:id/check-in`                 | `{ window: { opensAt, closesAt } \| null }`            |                                                        |
| `POST /admin/tournaments/:id/check-in/replace-absent` | —                                                      | Absents remplacés par la liste d'attente               |
| `PUT /admin/tournaments/:id/seeding`                  | `{ mode: SeedingMode, order: string[] }`               | `order` : ids d'inscription, ignoré en auto            |
| `PATCH /matches/:id/schedule` (#46, sans `/admin`)    | `{ scheduledAt, estimatedDurationMinutes, stationId }` | Voir [schedule.md](schedule.md) ; réservé aux admins   |
| `POST /admin/matches/:id/result`                      | `MatchResultInput`                                     | Audit, recalcul en cascade                             |
| `POST /admin/tournaments/:id/imports`                 | `{ kind: FileImportKind, rows: FileImportRow[] }`      | Revalidé ligne par ligne, même mécanique qu'une saisie |
| `DELETE /admin/file-imports/:id`                      | —                                                      | Dernier import seulement                               |
| `GET /admin/tournaments/:id/prediction-settings`      | `PredictionSettings[]`                                 | Une entrée par étape                                   |
| `PUT /admin/stages/:id/prediction-settings`           | `PredictionSettings`                                   |                                                        |
| `GET /admin/tournaments/:id/pickem`                   | `AdminPickemResponse`                                  | `statistics` : seulement celles relevées               |
| `POST /admin/tournaments/:id/pickem`                  | `PickemQuestionInput`                                  | Audit ; refuser un sujet non résoluble                 |
| `POST /admin/pickem/:id/cancel`                       | `{ reason }`                                           | Participants prévenus avec le motif                    |
| `GET /admin/disputes`                                 | `Dispute[]`                                            |                                                        |
| `POST /admin/disputes/:id/decision`                   | `DisputeDecisionInput`                                 | Audit, recalcul en cascade                             |
| `GET /admin/startgg`                                  | `StartggStatusResponse`                                | État, limites de requêtes, imports                     |
| `GET /admin/startgg/search?q=`                        | `StartggSearchResult[]`                                | Nom ou URL ; 503 si start.gg ne répond pas             |
| `POST /admin/startgg/imports`                         | `{ slug }`                                             | Tournoi importé en lecture seule                       |
| `POST /admin/startgg/imports/:tournamentId/sync`      | —                                                      | Synchro immédiate                                      |

## Tests

- `pnpm --filter @lislestart/web test` : Vitest (schémas, formats, composants avec Testing Library).
- `pnpm --filter @lislestart/web test:e2e` : Playwright + axe-core (WCAG 2.2 A/AA), avec l'API simulée. Installer le navigateur une fois : `pnpm --filter @lislestart/web exec playwright install chromium`.
