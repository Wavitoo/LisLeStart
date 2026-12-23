# Application mobile

App Android en React Native + Expo SDK 54 ([ADR 0003](adr/0003-mobile-react-native-expo.md)), dans `apps/mobile`.

## Lancer

```bash
pnpm --filter @lislestart/mobile start        # puis « a » pour l'émulateur Android
pnpm --filter @lislestart/mobile test
```

Sans configuration, l'app affiche des **données de démonstration** (mention visible à l'écran). Pour viser l'API locale depuis l'émulateur Android, où `10.0.2.2` désigne la machine hôte :

```bash
EXPO_PUBLIC_API_URL=http://10.0.2.2:4000 pnpm --filter @lislestart/mobile start
```

## Architecture

| Dossier / fichier | Rôle                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `App.tsx`         | Polices, thème de navigation, barre d'onglets                                              |
| `src/theme.ts`    | Couleurs, espacements, rayons et typographie de la charte Seedline                         |
| `src/api/`        | Client HTTP (`client.ts`), données simulées (`mock.ts`), choix entre les deux (`index.ts`) |
| `src/auth/`       | Session partagée par toute l'app (`AuthContext.tsx`)                                       |
| `src/realtime/`   | Client Socket.IO partagé (`realtime.ts`), direct simulé (`mock.ts`)                        |
| `src/lib/`        | Logique pure testée avec Vitest (libellés, tournois en cours, verrouillage, pronostics)    |
| `src/components/` | Composants d'interface réutilisables                                                       |
| `src/screens/`    | Un écran par onglet                                                                        |

Onglets : **Pronos · Pick'em · Arbres · Classement**. L'app s'ouvre sur Arbres, qui liste les tournois en cours ; toucher un tournoi ouvre son arbre en vue liste (étapes, tours, matchs en direct). Pronos montre le match en cours et le prochain match à pronostiquer. L'icône en haut à droite de chaque onglet ouvre **Compte** : connexion, inscription (joueur ou spectateur) ou profil et déconnexion. Pick'em montre la progression puis les questions de chaque tournoi. Classement présente le classement général, par tournoi ou par groupe, ta position, tes badges et l'invitation d'amis dans un groupe.

## Échanges avec l'API

Le mobile développe contre le contrat ci-dessous ; les types sont dans `packages/shared` (`TournamentListResponse`, `PredictionFeedResponse`, `PredictionInput`…).

Ces routes sont **implémentées par l'API** (lecture publique des tournois, flux de pronostics, Pick'em, classements). Sans `EXPO_PUBLIC_API_URL`, l'app utilise des données simulées qui respectent le même contrat, verrouillage compris ; avec l'URL, elle parle à l'API réelle.

### `GET /tournaments?status=live`

Tournois publics en cours (début ≤ heure serveur < fin), du plus récemment commencé au plus ancien. `serverTime` est l'heure du serveur, seule référence pour les comptes à rebours et le verrouillage.

```json
{
  "serverTime": "2026-11-14T15:00:00.000Z",
  "tournaments": [
    {
      "id": "clx…",
      "name": "Coupe d'hiver",
      "game": "Rocket League",
      "source": "internal",
      "location": "onsite",
      "startsAt": "2026-11-14T13:00:00.000Z",
      "endsAt": "2026-11-14T19:00:00.000Z",
      "participantCount": 16
    }
  ]
}
```

Erreurs : réseau injoignable ou réponse non 2xx → message en français et bouton « Réessayer ». Délai maximal d'une requête : 10 s.

### Compte

L'écran Compte utilise les routes d'authentification existantes (`POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, voir [security.md](security.md)). Le cookie de session est gardé par la pile réseau d'Android entre les requêtes et les redémarrages de l'app. Les erreurs par champ de l'API (`errors: [{ field, message }]`) s'affichent sous le champ concerné et sont lues par TalkBack avec lui. Un administrateur se connecte comme tout le monde ; l'inscription ne propose que joueur ou spectateur.

En données de démonstration, un compte fictif est prêt (`demo@seedline.test`, bouton « Remplir avec le compte de démo ») et les comptes créés restent en mémoire jusqu'au redémarrage de l'app.

### `GET /predictions/feed`

Matchs en cours et à venir des tournois en cours. Public : `myPrediction` vaut `null` sans session. Sans compte, le bouton du prono devient « Se connecter pour pronostiquer » et ouvre l'écran Compte. `distribution` (part du public) reste `null` tant que le match n'est pas verrouillé, pour ne pas influencer les pronostics.

```json
{
  "serverTime": "2026-11-14T15:00:00.000Z",
  "matches": [
    {
      "id": "clx…",
      "tournamentId": "clx…",
      "tournamentName": "Coupe d'hiver",
      "roundLabel": "Demi 2",
      "bestOf": 3,
      "status": "scheduled",
      "locksAt": "2026-11-14T15:12:00.000Z",
      "slots": [
        { "participantId": "clx…", "name": "Les Renards", "score": null },
        { "participantId": "clx…", "name": "Team Nova", "score": null }
      ],
      "myPrediction": null,
      "distribution": null,
      "predictionCount": 912
    }
  ]
}
```

- `locksAt` : début du match (`Match.startedAt` ou heure planifiée). Le pronostic est fermé à partir de cette heure, ou dès que `status` n'est plus `scheduled` ni `called`.
- Un emplacement à déterminer a `participantId` et `name` à `null` : le match n'est pas encore pronostiquable.

### `PUT /matches/:id/prediction` (connecté)

**Implémenté par l'API (#52)**, détail dans [predictions.md](predictions.md#pronostic-match-par-match-52). Crée ou remplace le pronostic. Corps : `{ "winnerId": "clx…", "score": [2, 1] }` (`PredictionInput`) ; `score` est facultatif (`null`), dans l'ordre des emplacements. Réponse : `MyPrediction`, sur-ensemble de `PredictionInput` (avec `points`, `createdAt`, `updatedAt` et `lock` : ouvert ou non, raison, date de verrouillage). `GET /matches/:id/prediction` relit mon pronostic (404 si je n'en ai pas) ; `GET /predictions/me` les liste tous.

| Code | Cas                                                                                    | Message affiché                            |
| ---- | -------------------------------------------------------------------------------------- | ------------------------------------------ |
| 200  | Pronostic enregistré                                                                   | « Prono enregistré : Les Renards, 2 – 1. » |
| 400  | Vainqueur absent du match, score impossible pour le BO ou incohérent avec le vainqueur | message du serveur                         |
| 401  | Pas de session                                                                         | « Connecte-toi pour pronostiquer. »        |
| 404  | Match inconnu ou tournoi sur invitation                                                | message du serveur                         |
| 409  | Match commencé, en direct ou terminé, adversaire inconnu, exempt (horloge du serveur)  | message du serveur (dit pourquoi)          |

### `GET /tournaments/:id/bracket`

Étapes d'un tournoi tour par tour (`TournamentBracketResponse`) : le tournoi (`TournamentSummary`), puis pour chaque étape son nom, son format et ses tours (`label` : « Quarts de finale », « Tour 1 »…). Chaque match donne son numéro, son BO, son statut, son vainqueur et ses emplacements : participant, tête de série, score, et `isBye` pour un exempt. Un participant à déterminer a `participantId` et `name` à `null`. 404 si le tournoi n'existe pas ou n'est pas public ; `stages` vide tant que l'arbre n'est pas publié. Champs facultatifs ajoutés pour le web (élimination double, emplacements « Vainqueur demie 1 », poste) : voir [web.md](web.md#contrat-dapi-lecture-publique-sans-session).

Sur mobile, l'arbre est affiché **en liste** (tours en titres, un bloc par match), plus lisible qu'un arbre graphique sur un téléphone et équivalent pour TalkBack. Les scores changent en direct (`match:updated`) ; à la fin d'un match, l'arbre est rechargé pour que le vainqueur apparaisse au tour suivant, puisque c'est le serveur qui fait avancer l'arbre. Le vainqueur porte une coche **et** « Qualifié ».

### `GET /pickem/feed` et `PUT /pickem/questions/:id/answer`

Questions Pick'em des tournois en cours (`PickemFeedResponse`, `PickemQuestionView`) : modèle, titre, statut (`open`, `locked`, `resolved`, `cancelled`), clôture, points, options et `myAnswer` (`null` sans session). `distribution` reste `null` avant la clôture ; `correctOptionId` est rempli à la résolution ; `cancelReason` explique une annulation pour donnée manquante.

Réponse : `PUT` avec `{ "optionId": "…" }`, remplaçable jusqu'à la clôture. Refus : 401 sans session, 400 option inconnue, 409 après la clôture (« Pick'em fermé : les réponses sont closes. »). Toucher une option l'enregistre aussitôt ; le résultat est annoncé par TalkBack.

À l'écran : progression (questions ouvertes répondues), points gagnés, puis les questions, ouvertes d'abord. Une question fermée montre la part du public par option, « Ta réponse » et « Bonne réponse » en mots ; une question annulée affiche « Annulée : données absentes » et sa raison.

### `GET /leaderboards`, `GET /me/groups`, `GET /me/badges`

- `GET /leaderboards?scope=global|tournament|group&id=…` (`LeaderboardResponse`) : les 10 premiers, `me` (la ligne de l'utilisateur, même hors du top ; `null` sans session) et `participantCount`. 404 si le tournoi ou le groupe n'existe pas, 403 attendu pour un groupe dont on n'est pas membre.
- `GET /me/groups` (`FriendGroup[]`, connecté) : nom, nombre de membres, code d'invitation. Le bouton « Inviter des amis » partage ce code via le partage d'Android. Les groupes sont créés côté web (pôle d'Enzo), l'app ne fait que les afficher et inviter. Code au format `K7PM-Q2XD` ; lien d'invitation web : `/groupes?code=K7PM-Q2XD`. Les trois portées (`global`, `tournament`, `group`) sont livrées (voir [predictions.md](predictions.md#classements-66)).
- `GET /me/badges` (`Badge[]`, connecté) : nom, description, date.

Le classement est rechargé à chaque retour sur l'onglet et en tirant vers le bas. La ligne de l'utilisateur passe sur surface-raised et porte « (toi) » (charte).

### Temps réel

L'écran Pronos suit en Socket.IO les tournois des matchs affichés (`match:updated`, voir [realtime.md](realtime.md)) : le score du match en cours change sans recharger, puis la carte passe à « Dernier résultat » avec « Score exact » (vainqueur et score), « Prono juste » (vainqueur seulement, avec le score exact manqué) ou « Prono faux ». Une seule connexion est partagée par l'app ; les abonnements sont refaits à chaque reconnexion. En données de démonstration, la Demi 1 se termine 20 s après l'ouverture de Pronos ; la Demi 2 se ferme 2 min après le lancement de l'app, passe en direct, puis se termine 30 s plus tard. La section « Mes pronos » liste tous les pronos de l'utilisateur avec leur état (modifiable, verrouillé, score exact, juste, faux) : un prono ne disparaît jamais de l'écran.

### Heure du serveur

Le téléphone peut avoir une horloge fausse. L'écart avec `serverTime` est mesuré à chaque chargement et appliqué au compte à rebours (`serverClock` dans `src/lib/lock.ts`). Ce n'est qu'un affichage : seul le serveur décide du verrouillage.

## Accessibilité

- Chaque carte de tournoi est un seul élément TalkBack, avec une phrase complète (nom, jeu, « en direct », lieu, participants, origine).
- Badge « En direct » : point lime **et** mot. Onglet actif : icône pleine **et** couleur, état « sélectionné » annoncé par la navigation.
- Messages de chargement, d'erreur et de liste vide annoncés (`accessibilityLiveRegion="polite"`).
- Pronos : choix du vainqueur et du score en boutons radio (`accessibilityRole="radio"`, état « sélectionné »), avec bordure, coche **et** « Mon choix ». Score du match en cours annoncé à chaque changement, sans voler le focus. Le bouton désactivé dit pourquoi (« Choisis un vainqueur », « Prono fermé », « Prono enregistré »).
- Arbre : tours en titres, chaque match lu en une phrase (« Demi-finales, match 1. Les Hiboux contre Kraken Club. Score 1 – 1. En direct »), exempt et « À déterminer » en toutes lettres, score annoncé quand il change.
- Pick'em : options en boutons radio, chips d'état avec icône et mot (« Résolue · +15 », « Résolue · ratée », « Annulée : données absentes »), progression annoncée « 2 questions répondues sur 4 ».
- Classement : chaque ligne lue « 3e, zero_tilt (toi), 1 120 points » ; vues Général, Tournoi et Groupe en onglets, choix du tournoi ou du groupe en boutons radio.
- Répartition du public lue comme une phrase (« 72 % voient Les Hiboux gagner, 28 % Kraken Club »), pourcentages écrits à côté des barres.
- Cibles de 48 dp minimum, tailles de texte système respectées (pas de `maxFontSizeMultiplier`).

## Alignement sur le design du web

Le thème (`apps/mobile/src/theme.ts`) reprend les jetons du web (`apps/web/app/globals.css`) : mêmes couleurs (`line` #2A3050, `lineStrong` #3A4168, texte `muted` #A3AAC2, accents doux `limeSoft`/`violetSoft`/`corailSoft` et leurs textes `limeText`/`violetText`/`corailText`, point « en direct » `live`), mêmes rayons (champ 10, contrôle 12, panneau 16, carte 22) et la même échelle typographique (titres Barlow Condensed 700 en capitales, titres de section Manrope SemiBold, nom de tournoi Manrope Bold, chiffres JetBrains Mono). Les boutons suivent le web (48 dp, rayon 12, secondaire à bordure de 2), les chips d'état gardent « icône + mot » avec le texte de leur teinte, et la carte de tournoi reprend la carte web : pastille du jeu, statut écrit, nom, jeu et inscrits, source, dates et chevron, bordure lime quand le tournoi est en direct.
