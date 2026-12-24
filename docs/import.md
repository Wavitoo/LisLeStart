# Import de fichiers CSV/JSON (#47)

L'administrateur importe des **participants**, un **seeding** ou des **résultats** dans un tournoi
interne, ou crée un **tournoi complet** depuis un fichier JSON. Le fichier est analysé ligne par
ligne, puis l'administrateur voit un **aperçu** (erreurs par ligne, avertissements, effets). Il
**valide** ensuite l'import, tout ou rien, ou l'**annule**.

Code : `apps/api/src/imports/` (analyse dans `parse/` et `formats.ts`, règles dans `rules/`,
orchestration dans `imports.service.ts`). Contrat : OpenAPI, tag `imports`, sur `/docs`.

## Sommaire

- [Parcours](#parcours)
- [Formats](#formats)
- [Limites et valeurs par défaut](#limites-et-valeurs-par-défaut)
- [Codes d'erreur](#codes-derreur)
- [Participants externes](#participants-externes)
- [Résultats : même mécanique que la saisie](#résultats--même-mécanique-que-la-saisie)
- [Corrections et retour arrière](#corrections-et-retour-arrière)
- [Sécurité d'un fichier non fiable](#sécurité-dun-fichier-non-fiable)
- [Vie privée](#vie-privée)
- [Configuration](#configuration)

## Parcours

```mermaid
stateDiagram-v2
  [*] --> preview : POST /tournaments/{id}/imports (ou POST /imports)
  preview --> committed : POST /imports/{id}/commit
  preview --> cancelled : DELETE /imports/{id}, ou nouvel aperçu du même type
  preview --> expired : tâche planifiée (30 min)
  committed --> reverted : POST /imports/{id}/revert (si sûr)
```

| Étape          | Route                                                                          | Effet                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Envoi, aperçu  | `POST /tournaments/{id}/imports?kind=participants\|seeding\|results&stageId=…` | Analyse stricte, règles du tournoi et **simulation complète**. **Aucune donnée du tournoi n'est écrite** : seul le lot (`ImportBatch`) est créé, avec les lignes normalisées. 201 avec l'aperçu. |
| Tournoi        | `POST /imports?kind=tournament`                                                | Pareil, pour un fichier JSON qui crée un tournoi interne et ses participants.                                                                                                                    |
| Lecture        | `GET /imports/{id}`                                                            | Aperçu et état.                                                                                                                                                                                  |
| Validation     | `POST /imports/{id}/commit` `{ confirmInvalidation? }`                         | Une transaction : l'état est **revérifié** (409 `preview_stale` s'il a changé), puis chaque ligne passe par le service de la saisie. Une erreur au milieu n'écrit rien. Lignes du lot effacées.  |
| Annulation     | `DELETE /imports/{id}`                                                         | 204. Lignes du lot effacées.                                                                                                                                                                     |
| Retour arrière | `POST /imports/{id}/revert` `{ confirmInvalidation? }`                         | Défait un import validé quand c'est sûr (voir plus bas), sinon 409 `revert_unsafe`.                                                                                                              |
| Modèles        | `GET /import-templates/{fichier}`                                              | Fichiers d'exemple : `participants.csv`, `participants.json`, `seeding.csv`, `seeding.json`, `results.csv`, `results.json`, `tournament.json`.                                                   |

Règles du flux :

- Réservé aux **administrateurs** (401 sans session, 403 sinon), vérifié côté serveur.
- Un tournoi start.gg est en lecture seule : 409 `imported`.
- **Un seul aperçu actif par tournoi et par type** : un nouvel envoi annule le précédent (audit
  `import.cancelled` avec `replacedBy`).
- La validation est refusée s'il reste une erreur (409 `import_has_errors`) : on corrige le fichier
  et on le renvoie. Aucune ligne n'est importée à moitié.
- La validation compare une **empreinte de l'état** du tournoi (SHA-256 des équipes, du seeding, des
  matchs et des derniers événements) à celle de l'aperçu : si quelqu'un a saisi un résultat entre
  les deux, 409 `preview_stale`.
- Si l'import invalide des résultats déjà saisis ou des pronostics, l'aperçu l'indique
  (`requiresConfirmation: true`) et la validation exige `confirmInvalidation: true` (409
  `invalidation_required` sinon). Les pronostics ne sont jamais supprimés.
- Validation **idempotente** : un second appel reçoit 409 `already_committed`. Deux validations
  simultanées : le verrou du lot n'en laisse passer qu'une.
- Un aperçu expire après 30 minutes (`preview_expired`) ; la tâche planifiée de #57 (BullMQ, file
  `seedline-imports`, ou en mémoire sans Redis) le passe à `expired` et efface ses lignes.
- Limitation de débit : 10 envois et 10 validations par minute et par client (429).

Dans le back-office web (page de gestion d'un tournoi, panneau « Import CSV ou JSON », #175), l'admin choisit le type (et la phase pour le seeding et les résultats), dépose le fichier ou colle son contenu, puis « Vérifier le fichier » : l'aperçu de l'API s'affiche ligne par ligne, erreurs liées à la ligne et à la colonne. « Valider l'import » (avec la case de confirmation si `requiresConfirmation`) ou « Abandonner ». Le web ne contrôle plus le fichier lui-même : un seul analyseur, celui de l'API.

## Formats

Le format est déterminé par le **contenu**, jamais par l'extension ni par le type annoncé : un
texte qui commence par `{` ou `[` est du JSON, sinon du CSV.

- **CSV** : envoyé en multipart (champ `file`) ou en corps brut `text/csv`. UTF-8 (BOM accepté),
  RFC 4180 : séparateur `,` ou `;` (`;` seulement si la ligne d'en-tête en contient un et aucune
  virgule), fins de ligne CRLF, LF ou CR, champs entre guillemets, guillemets doublés (`""`),
  champs sur plusieurs lignes. Les numéros de ligne donnés sont ceux du fichier (lignes physiques).
  Les lignes vides sont ignorées. Colonnes en `snake_case`, sans ordre imposé.
- **JSON** : en multipart seulement (pas de corps `application/json`). Enveloppe obligatoire :
  `{ "format": "lislestart.import", "version": 1, "kind": "…", … }`. Champs en `camelCase`. Tout
  champ inconnu est refusé. Les erreurs donnent un chemin, par exemple `participants[12].seed`.

Désigner une équipe (seeding, vainqueur) : par son identifiant, sa **référence externe**
(`external_ref`) ou son **nom** (comparé sans casse, sans accents, espaces réduits). Un nom porté
par deux équipes est ambigu (`ambiguous_team`) : utiliser la référence.

### Participants

| Colonne CSV    | Champ JSON    | Obligatoire | Contenu                                                                                          |
| -------------- | ------------- | ----------- | ------------------------------------------------------------------------------------------------ |
| `name`         | `name`        | oui         | Nom affiché, 200 caractères au plus. Unique dans le tournoi (comparaison sans casse ni accents). |
| `seed`         | `seed`        | non         | Entier de 1 à la capacité, unique.                                                               |
| `external_ref` | `externalRef` | non         | Référence de l'organisateur : lettres sans accent, chiffres, `.`, `-`, `_` ; 64 caractères.      |
| `checked_in`   | `checkedIn`   | non         | `true` ou `false` : état du check-in (#32), si le tournoi en a un.                               |

<!-- fixture: participants -->

```csv
name,seed,external_ref,checked_in
Exemple Alpha,1,EX-001,true
Exemple Bravo,2,EX-002,true
Exemple Charlie,,EX-003,false
Exemple Delta,,,
```

<!-- fixture: participants -->

```json
{
  "format": "lislestart.import",
  "version": 1,
  "kind": "participants",
  "participants": [
    { "name": "Exemple Alpha", "seed": 1, "externalRef": "EX-001", "checkedIn": true },
    { "name": "Exemple Bravo", "seed": 2, "externalRef": "EX-002", "checkedIn": true },
    { "name": "Exemple Charlie", "externalRef": "EX-003" },
    { "name": "Exemple Delta" }
  ]
}
```

Refusé : doublon de nom (dans le fichier ou avec une équipe existante), de seed ou de référence ;
dépassement de la capacité (à partir de la ligne qui dépasse) ; import après la génération d'une
phase. Avertissement : équipe sans check-in dans un tournoi qui en a un.

### Seeding

Ordre complet des équipes d'une phase (`stageId` obligatoire) : même effet que
`PUT /stages/{id}/seeding` en mode `MANUAL` (#43). Toutes les équipes engagées doivent y être, une
seule fois, rangs 1 à n sans trou.

| Colonne CSV | Champ JSON | Contenu                                 |
| ----------- | ---------- | --------------------------------------- |
| `rank`      | `rank`     | Rang, de 1 à n.                         |
| `team`      | `team`     | Équipe : identifiant, référence ou nom. |

<!-- fixture: seeding -->

```csv
rank,team
1,EX-001
2,EX-002
3,Exemple Charlie
4,Exemple Delta
```

En JSON, la liste s'appelle `order` ; `stageId` peut y figurer (il doit alors être celui de la
requête).

<!-- fixture: seeding -->

```json
{
  "format": "lislestart.import",
  "version": 1,
  "kind": "seeding",
  "order": [
    { "rank": 1, "team": "EX-001" },
    { "rank": 2, "team": "EX-002" },
    { "rank": 3, "team": "Exemple Charlie" },
    { "rank": 4, "team": "Exemple Delta" }
  ]
}
```

Si la phase est déjà générée, son arbre est regénéré par le mécanisme de #43 ; les pronostics
invalidés exigent `confirmInvalidation`. Une phase verrouillée (résultat saisi) est refusée
(`seeding_refused`).

### Résultats

Résultats d'une phase à élimination simple ou double (`stageId` obligatoire). Les phases FFA,
poules et suisse ne sont pas saisissables par #35 : leurs lignes sont refusées
(`format_unsupported`).

| Colonne CSV | Champ JSON | Contenu                                                                                                                                |
| ----------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `stage`     | `stage`    | Facultatif : identifiant ou ordre de la phase, contrôlé (`stage_mismatch`).                                                            |
| `bracket`   | `bracket`  | `winners` (défaut), `losers` ou `grand_final` (élimination double).                                                                    |
| `round`     | `round`    | Tour **dans ce tableau**, à partir de 1.                                                                                               |
| `match`     | `match`    | Numéro du match dans ce tour.                                                                                                          |
| `winner`    | `winner`   | Vainqueur : identifiant, référence ou nom. Absent pour un double forfait.                                                              |
| `score`     | `score`    | Manches gagnées, **vainqueur d'abord** : `2-1`. Doit respecter le BO du match.                                                         |
| `games`     | `games`    | Détail des manches. CSV : `13-9\|7-13\|13-11`, dans l'ordre des emplacements du match. JSON : `[{ scores, stats }]`, la charge de #35. |
| `forfeit`   | `forfeit`  | `a` ou `b` : l'emplacement 1 ou 2 déclare forfait ; `both` : double forfait (#45).                                                     |

Une ligne donne soit un résultat (`winner` avec `score` ou `games`), soit un forfait (sans score ni
manches). **L'ordre des lignes n'a pas d'importance** : elles sont jouées dans l'ordre de l'arbre,
un tour après l'autre, et chaque ligne voit les vainqueurs des précédentes (une finale peut être
dans le même fichier que ses demi-finales).

<!-- fixture: results -->

```csv
bracket,round,match,winner,score,games,forfeit
winners,1,1,Exemple Alpha,2-1,13-9|7-13|13-11,
winners,1,2,EX-003,2-0,,
winners,2,1,,,,b
```

<!-- fixture: results -->

```json
{
  "format": "lislestart.import",
  "version": 1,
  "kind": "results",
  "results": [
    {
      "round": 1,
      "match": 1,
      "winner": "Exemple Alpha",
      "games": [
        { "scores": [13, 9], "stats": {} },
        { "scores": [7, 13], "stats": {} },
        { "scores": [13, 11], "stats": {} }
      ]
    },
    { "round": 1, "match": 2, "winner": "EX-003", "score": "2-0" },
    { "round": 2, "match": 1, "forfeit": "b" }
  ]
}
```

### Tournoi complet (JSON seulement)

`POST /imports?kind=tournament`. Le champ `tournament` suit exactement le corps de
`POST /tournaments` (mêmes règles de validation) ; `participants` suit le format ci-dessus. À la
validation, le tournoi est créé **interne et modifiable** (`source = INTERNAL`) avec ses
participants, dans une seule transaction (audit `tournament.created` avec `from: "import"`). Un
CSV reçoit 415.

<!-- fixture: tournament -->

```json
{
  "format": "lislestart.import",
  "version": 1,
  "kind": "tournament",
  "tournament": {
    "name": "Coupe d'exemple",
    "gameId": "<identifiant du jeu>",
    "startsAt": "2027-01-23T13:00:00.000Z",
    "endsAt": "2027-01-23T19:00:00.000Z",
    "location": "onsite",
    "visibility": "public",
    "participantMode": "team",
    "teamSize": { "min": 2, "max": 3 },
    "capacity": 8,
    "stages": [
      {
        "format": "single_elimination",
        "settings": { "bestOf": 3, "finalBestOf": 5, "qualifiers": null }
      }
    ]
  },
  "participants": [
    { "name": "Exemple Alpha", "seed": 1, "externalRef": "EX-001" },
    { "name": "Exemple Bravo", "seed": 2, "externalRef": "EX-002" }
  ]
}
```

## Limites et valeurs par défaut

| Limite                           | Défaut   | Variable                             | Au-delà                                         |
| -------------------------------- | -------- | ------------------------------------ | ----------------------------------------------- |
| Taille du fichier                | 1 Mo     | `IMPORT_MAX_BYTES` (≤ 10 Mo)         | 413 `file_too_large`, pendant la lecture        |
| Lignes (CSV) ou éléments (JSON)  | 2 000    | `IMPORT_MAX_ROWS`                    | 400 `too_many_rows`                             |
| Colonnes (CSV)                   | 16       | `IMPORT_MAX_COLUMNS`                 | 400 `too_many_columns`                          |
| Longueur d'une valeur            | 200 car. | `IMPORT_MAX_CELL_LENGTH`             | erreur de ligne `cell_too_long`                 |
| Profondeur JSON                  | 6        | `IMPORT_MAX_JSON_DEPTH`              | 400 `too_deep`                                  |
| Clés JSON (total)                | 20 000   | `IMPORT_MAX_JSON_KEYS`               | 400 `too_many_keys`                             |
| Problèmes renvoyés               | 100      | `IMPORT_MAX_ISSUES`                  | liste tronquée (`issuesTruncated`), total donné |
| Durée d'un aperçu                | 30 min   | `IMPORT_PREVIEW_TTL_MINUTES`         | 409 `preview_expired`                           |
| Passage de la tâche d'expiration | 5 min    | `IMPORT_SWEEP_INTERVAL_MINUTES`      | —                                               |
| Délai de la transaction          | 60 s     | `IMPORT_TRANSACTION_TIMEOUT_SECONDS` | validation annulée, rien d'écrit                |

Les variables sont facultatives et bornées : une valeur hors bornes empêche l'API de démarrer
(message clair), jamais une limite silencieusement ignorée.

## Codes d'erreur

Chaque problème a un `code` stable, un `message` en français, et sa position : `line` (CSV),
`column` ou `path` (JSON). `value` recopie la valeur fautive, tronquée à 40 caractères, quand elle
aide à corriger.

**Fichier refusé en entier** (aucun aperçu) :

| HTTP | Code                                                                           | Cause                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 413  | `file_too_large`                                                               | Fichier trop gros (annoncé ou constaté pendant la lecture).                                                                                           |
| 415  | `unsupported_type`                                                             | Binaire reconnu par ses octets (xlsx/zip, xls, PDF, images, archives, exécutables, UTF-16/32), octet nul, HTML/XML, JSON brut ou CSV pour un tournoi. |
| 400  | `invalid_encoding`                                                             | UTF-8 invalide (avec la ligne).                                                                                                                       |
| 400  | `empty_file`, `missing_header`                                                 | Rien à importer.                                                                                                                                      |
| 400  | `too_many_rows`, `too_many_columns`                                            | Limites.                                                                                                                                              |
| 400  | `unclosed_quote`, `invalid_quote`                                              | CSV mal formé (ligne du guillemet d'ouverture).                                                                                                       |
| 400  | `duplicate_column`, `missing_column`, `unknown_column`, `personal_data_column` | En-tête.                                                                                                                                              |
| 400  | `invalid_json`, `forbidden_key`, `too_deep`, `too_many_keys`, `unsafe_number`  | JSON (ligne ou chemin).                                                                                                                               |
| 400  | `unsupported_version`, `kind_mismatch`, `unknown_field`                        | Enveloppe JSON.                                                                                                                                       |

**Erreurs de ligne** (dans l'aperçu ; la validation reste impossible tant qu'il y en a) :

| Code                                                                                                            | Cause                                                                  |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `column_count`                                                                                                  | Nombre de cellules différent de l'en-tête.                             |
| `required`, `invalid_value`, `cell_too_long`, `invalid_character`                                               | Valeur absente, mal typée, trop longue, ou avec un caractère interdit. |
| `unknown_field`, `personal_data_column`                                                                         | Champ JSON inconnu ou ressemblant à une donnée personnelle.            |
| `duplicate_name`, `duplicate_seed`, `duplicate_external_ref`, `capacity_exceeded`                               | Participants.                                                          |
| `duplicate_rank`, `rank_gap`, `duplicate_team`, `missing_team`, `unexpected_team`, `seeding_refused`            | Seeding.                                                               |
| `unknown_team`, `ambiguous_team`                                                                                | Équipe introuvable ou nom ambigu.                                      |
| `stage_mismatch`, `unknown_match`, `duplicate_match`, `match_not_ready`, `match_not_playable`, `already_played` | Match visé.                                                            |
| `winner_not_in_match`, `score_mismatch`, `invalid_result`, `invalid_stats`                                      | Résultat incohérent (mêmes règles que #35).                            |
| `format_unsupported`, `unknown_game`                                                                            | Phase non saisissable, jeu inconnu (tournoi).                          |

**Avertissements** (n'empêchent pas la validation) : `formula_like` (valeur commençant par `=`,
`+`, `-` ou `@`, gardée telle quelle comme du texte) et `not_checked_in`.

**Flux** (409) : `imported`, `import_has_errors`, `preview_stale`, `preview_expired`,
`invalidation_required`, `already_committed`, `already_reverted`, `not_committed`,
`batch_cancelled`, `batch_expired`, `batch_reverted`, `revert_unsafe`, `import_in_progress`,
`concurrent_write`.

## Participants externes

Une équipe importée est un **participant externe** : `Team.origin = IMPORT`, rattachée à son lot
(`importBatchId`), avec sa référence dans `Team.externalId`. Elle n'a **ni compte utilisateur, ni
membre (`TeamMember`), ni inscription (`Registration`)**.

- Elle **occupe une place** : la capacité (#30) compte les inscriptions acceptées **et** les équipes
  importées.
- Elle participe à la génération (#35, #43) comme une équipe inscrite.
- **Check-in** (#32) : le fichier peut donner l'état (`checked_in`). Sinon, l'administrateur la
  confirme avec `POST /tournaments/{id}/teams/{teamId}/check-in` et annule avec
  `DELETE /tournaments/{id}/teams/{teamId}/check-in` (équipes importées seulement, avant la
  génération ; audit `team.checkedIn` / `team.checkInCancelled`). Le rapport du check-in la liste
  avec `registrationId: null` et `origin: "import"`. Tant qu'une équipe importée n'est pas
  confirmée, la génération répond 409 `check_in_pending` (`registrationId` et `deadline` à null),
  sauf avec `confirmExcludeUnchecked`. Elle n'a pas d'échéance et n'est jamais remplacée
  automatiquement : c'est l'administrateur qui décide.

## Résultats : même mécanique que la saisie

Un résultat importé **ne contourne rien** : chaque ligne appelle les mêmes fonctions que la saisie
manuelle, dans la même transaction que les autres lignes.

```mermaid
flowchart LR
  A["POST /matches/{id}/result (#35)"] --> E["enterResultIn"]
  B["POST /matches/{id}/result/correct (#49)"] --> C["correctResultIn"]
  F["POST /matches/{id}/forfeit (#45)"] --> G["forfeitIn"]
  I["POST /imports/{id}/commit"] --> E
  I --> C
  I --> G
  E & C & G --> R["ResultEvent (ajout seul)"]
  R --> S["recalcul de la phase (ADR 0005) : arbre, pronostics, verrou #54"]
```

- Mêmes contrôles (vainqueur dans le match, BO, statistiques), même `ResultEvent` en ajout seul
  (avec `importBatchId` dans sa charge), même recalcul de l'arbre, même résolution des pronostics,
  même verrou des pronostics (#54), même journal d'audit.
- L'aperçu **simule** les lignes avec le moteur pur (`resolveStageHistory`), dans l'ordre de
  l'arbre, sans rien écrire ; la validation rejoue ce plan sous verrou.
- Un test d'équivalence joue le même arbre (élimination simple et double) par la saisie et par
  l'import, et compare les arbres, les événements et les verrous : ils sont identiques.

## Corrections et retour arrière

- Par défaut, une ligne sur un match **déjà joué** est refusée (`already_played`). Avec
  `allowCorrections=true`, elle devient une **correction** (#49) : événement `CORRECTED`, jamais
  une réécriture silencieuse. Si elle invalide des résultats en aval, `confirmInvalidation` est
  exigé.
- **Retour arrière** (`POST /imports/{id}/revert`), quand c'est sûr :
  - participants et tournoi : tant qu'aucune phase n'est générée et qu'il n'y a pas d'activité ;
    les équipes du lot (et le tournoi) sont supprimées ;
  - seeding : tant que la phase n'est pas générée ; le mode et l'ordre précédents sont rétablis ;
  - résultats : un **événement de compensation** par match, en ordre inverse : `VOIDED` s'il n'y
    avait pas de résultat avant l'import, sinon `CORRECTED` avec l'ancien résultat ; puis le
    recalcul. Refusé (`revert_unsafe`) si un autre événement a suivi sur un de ces matchs ; un
    résultat en aval invalidé exige `confirmInvalidation`.
  - L'historique n'est jamais effacé : `ResultEvent` et `AuditLog` restent en ajout seul.

## Sécurité d'un fichier non fiable

Le fichier vient d'un administrateur, mais il est traité comme **non fiable** :

- **Rien n'est exécuté ni interprété** : pas de formule, pas de HTML, pas de chemin, pas d'URL
  suivie, aucun appel réseau pendant l'import. Une valeur comme `=SOMME(A1)` reste du texte
  (avertissement `formula_like`, utile si le fichier est réexporté vers un tableur).
- **Type reconnu par les octets** (signatures), pas par l'extension ni le `Content-Type`.
- **Taille bornée avant et pendant la lecture** : `Content-Length` contrôlé, puis lecture arrêtée
  au premier octet en trop (413) ; le fichier n'est jamais écrit sur disque.
- **UTF-8 strict**, octet nul refusé, caractères de contrôle, de largeur nulle et de direction du
  texte refusés dans les valeurs ; texte normalisé en NFC.
- **Analyseurs écrits pour l'import, sans dépendance** : CSV RFC 4180 strict ; JSON analysé par
  le moteur JavaScript puis parcouru **sans récursion** pour borner profondeur et nombre de clés,
  refuser `__proto__`, `constructor` et `prototype`, et les nombres non sûrs.
- **Schéma strict** : colonne ou champ inconnu refusé, types et bornes contrôlés.
- **Messages sans écho** : les messages d'erreur ne recopient jamais le texte du moteur JSON ; la
  valeur fautive est tronquée à 40 caractères et ses caractères invisibles sont rendus visibles.
- **Tout ou rien** : la validation est une transaction ; une erreur n'écrit rien.
- **Robustesse vérifiée** par un fuzz déterministe (graines fixes) : quel que soit l'octet, une
  réponse 400/413/415 bornée ou un aperçu, jamais d'exception non gérée.

## Vie privée

- Le **fichier brut n'est jamais stocké** : seules les lignes normalisées vivent dans le lot, le
  temps de l'aperçu ; elles sont **effacées** à la validation, à l'annulation et à l'expiration.
- Le lot garde seulement l'empreinte SHA-256 du fichier, sa taille, les comptes et le résumé.
- **Aucune valeur du fichier** n'est écrite dans les journaux de l'application ni dans l'audit
  (`import.previewed`, `import.committed`, `import.cancelled`, `import.expired`,
  `import.reverted` : identifiants, comptes, empreinte). Un test espionne le journal pour le
  vérifier.
- Les colonnes et champs qui ressemblent à une donnée personnelle (e-mail, téléphone, adresse,
  date de naissance, prénom, nom de famille, réseaux sociaux, IP…) sont **refusés**
  (`personal_data_column`) : un participant importé n'est qu'un nom affiché et une référence.
- Exemples et modèles : noms fictifs évidents (« Exemple Alpha », références `EX-001`).

## Configuration

Variables d'environnement facultatives (voir le tableau des limites) : `IMPORT_MAX_BYTES`,
`IMPORT_MAX_ROWS`, `IMPORT_MAX_COLUMNS`, `IMPORT_MAX_CELL_LENGTH`, `IMPORT_MAX_JSON_DEPTH`,
`IMPORT_MAX_JSON_KEYS`, `IMPORT_MAX_ISSUES`, `IMPORT_PREVIEW_TTL_MINUTES`,
`IMPORT_SWEEP_INTERVAL_MINUTES`, `IMPORT_TRANSACTION_TIMEOUT_SECONDS`. Sans Redis, l'expiration
tourne en mémoire ; avec Redis, sur la file BullMQ `seedline-imports`.

Les exemples de cette page sont des **fixtures** : un test (`apps/api/src/imports/formats.test.ts`)
analyse chaque bloc précédé de `<!-- fixture: … -->` et vérifie qu'il est identique au modèle
servi par l'API.
