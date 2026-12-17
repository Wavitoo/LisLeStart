# Déclaration des résultats, litiges et preuves (#44)

Les capitaines déclarent eux-mêmes le score d'un match ; le résultat compte quand **les deux camps sont d'accord** (double confirmation). En cas de désaccord, un **litige** s'ouvre : chaque camp peut joindre des preuves (captures, liens), puis un administrateur tranche. Toutes les actions sont tracées dans le journal d'audit.

Périmètre : tournois **internes**, phases à **élimination** simple ou double (comme la saisie de #35). Un tournoi importé (start.gg) est en lecture seule : 409 `imported`. La FFA est prête dans le moteur (`reconcileDeclarations`, `kind: "ffa"`) mais sans route tant que la saisie FFA (#163) n'existe pas.

Hors périmètre (assumé) : confirmation tacite après délai, notifications, vidéos hébergées, messagerie au-delà d'une déclaration écrite par camp, contestation d'un résultat déjà confirmé (passer par l'administrateur : correction #49), classement de fiabilité des joueurs, interface web et mobile.

## Parcours d'une déclaration

```mermaid
stateDiagram-v2
  [*] --> Aucune
  Aucune --> EnAttente : un capitaine déclare
  EnAttente --> EnAttente : il remplace ou retire sa déclaration
  EnAttente --> Confirmé : l'autre capitaine confirme ou déclare la même chose
  EnAttente --> Litige : l'autre capitaine déclare autre chose ou conteste
  Litige --> Résolu : l'administrateur tranche (accepter, fixer, forfait)
  Litige --> Aucune : l'administrateur fait rejouer (déclarations archivées)
  EnAttente --> Remplacé : l'administrateur saisit le résultat (#35) ou un forfait (#45)
  Litige --> Remplacé : idem, le litige passe à SUPERSEDED
  Confirmé --> [*]
  Résolu --> [*]
  Remplacé --> [*]
```

1. **Qui** : le **capitaine** d'une des deux équipes du match (`Team.captainId`, #31). Un simple membre reçoit 403 `not_captain`, un capitaine d'une autre équipe ou un spectateur 403 `not_a_side`. Un administrateur ne déclare pas : il saisit directement (#35).
2. **Quand** : le match est lancé (`POST /matches/{id}/start`, statut `live`) ; ni terminé (`already_decided`), ni gagné d'office (`walkover`), ni sans adversaire connu.
3. **Quoi** : exactement le corps de la saisie de #35 (`games: [{ scores, stats }]`), validé par les mêmes règles (`validateResult` : BO, égalités, statistiques du jeu). Une erreur de champ renvoie 400 sans rien écrire.
4. Un camp peut **remplacer** sa déclaration (l'ancienne passe à `SUPERSEDED`, l'autre camp ne peut plus la confirmer : 409 `declaration_changed`) ou la **retirer** (`WITHDRAWN`). Redéclarer la même chose ne fait rien (`alreadyApplied: true`).
5. **Accord** : l'autre capitaine confirme (`POST …/confirm` avec l'identifiant de la déclaration vue, ce qui évite de confirmer une version remplacée entre-temps) ou déclare le même résultat. Le résultat est alors enregistré **par le même chemin que la saisie de l'administrateur** (`MatchesService.recordResult`) : un `ResultEvent` de type `CONFIRMED`, identique à un `ENTERED` à l'auteur près, avec `payload.declarationIds` ; l'arbre avance, les pronostics et les arbres pronostiqués sont recalculés (#52, #53, #55).
6. **Pas de confirmation tacite** : le temps qui passe ne valide rien. L'administrateur voit les déclarations en attente avec leur ancienneté et peut saisir le résultat lui-même.

### Règle de réconciliation (moteur)

`reconcileDeclarations` (`packages/engine/src/result-declarations.ts`, pur) compare les déclarations **normalisées** par `computeMatchOutcome` (les règles du BO ne sont pas recopiées) :

- vainqueur, puis score de chaque manche, puis nombre de manches ;
- les **statistiques** ne sont comparées que si **les deux camps** les ont fournies pour une manche ; une statistique donnée par un seul camp n'est pas une contradiction, mais seules les statistiques communes et identiques sont gardées dans le résultat ;
- en FFA : même classement (permutation complète) et même nombre de manches.

Le résultat est `pending` (camps manquants), `agreement` (résultat commun) ou `conflict` (liste des champs en désaccord : `winnerId`, `games.0.scores`, `games.1.stats.carte`…). Aucune horloge, aucun hasard : mêmes entrées, même sortie.

## Litige

Un litige s'ouvre **automatiquement** sur un conflit (`trigger: "conflict"`, avec les différences) ou par **contestation** (`trigger: "contest"`) d'une déclaration adverse, éventuellement avec une déclaration écrite. Un seul litige `OPEN` par match (index unique partiel). Pendant le litige, plus de déclaration, de retrait ni de contestation (409 `dispute_open`).

- Chaque camp peut écrire **une** déclaration (2 000 caractères, caractères de contrôle et invisibles retirés) et joindre jusqu'à **5 fichiers** et **3 liens**. Il peut retirer ses propres preuves tant que le litige est ouvert.
- **Lecture** : les membres des deux équipes et les administrateurs. Tout autre compte reçoit **404** (l'existence du litige n'est pas révélée). Le public ne voit que l'état (`GET /matches/{id}/result-declaration/status` : `none`, `awaiting_confirmation` ou `disputed`), sans détail.
- Le `Match.status` **ne passe pas** à `DISPUTED` : l'état du litige vit dans la table `Dispute`. Ainsi #35, #45 et #54 gardent leur comportement, et l'administrateur peut toujours saisir directement.

### Décisions de l'administrateur

`POST /disputes/{id}/resolve`, rôle administrateur, **note obligatoire** (gardée sur le litige, jamais dans le journal) :

| Décision             | Effet                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCEPT_DECLARATION` | Le résultat déclaré par `teamId` est enregistré (`ResultEvent` `ENTERED`, `payload.disputeId`)                                               |
| `SET_RESULT`         | L'administrateur saisit le résultat (`games`), validé comme en #35                                                                           |
| `FORFEIT`            | Forfait d'un camp (`forfeitingTeamId`) ou double (`both: true`) par le chemin de #45 (`ForfeitsService.forfeitIn`), avec `payload.disputeId` |
| `REPLAY`             | Aucun résultat : les déclarations sont archivées (`ARCHIVED`), le match reste `live` et peut être redéclaré                                  |

Tout se fait dans **une transaction** (verrou de la phase) : en cas d'erreur, ni résultat, ni clôture, ni audit. Rejouer la même décision répond `alreadyApplied: true` ; une décision différente sur un litige clos : 409 `dispute_closed`. Le litige garde `resultEventId`, et le `ResultEvent` garde `disputeId` : on remonte de l'un à l'autre.

### Interactions

- **Saisie directe (#35) ou forfait (#45)** pendant une déclaration ou un litige : `StageRecomputeService` appelle `ResultClaimsCloser` dans la même transaction ; les déclarations actives passent à `SUPERSEDED`, le litige ouvert aussi (`dispute.superseded`), et la conservation des preuves démarre. La réponse de #35 est inchangée.
- **Correction (#49)** : un résultat confirmé se corrige comme tout résultat (`CORRECTED`), jamais en silence.
- **Disqualification (#45)** : un match gagné d'office n'est pas déclarable (`walkover`).
- **Pronostics** : verrouillés au lancement (#54) ; un résultat confirmé ou tranché les résout exactement comme une saisie.

## Preuves : types, limites et sécurité

| Règle          | Valeur et raison                                                                                                                                                                                                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Types acceptés | **PNG, JPEG, WebP**, reconnus par leurs **octets** (signature et structure), jamais par l'extension ni le `Content-Type` envoyé. SVG (peut contenir du script), HTML, PDF, exécutables, archives : **415** `unsupported_type`                                                                                                       |
| Taille         | 5 Mo par défaut (`EVIDENCE_MAX_BYTES`, plafond 20 Mo), **imposée pendant la lecture** : la lecture s'arrête au premier octet de trop (**413** `file_too_large`), le fichier n'est jamais chargé en entier                                                                                                                           |
| Dimensions     | 8 192 px par côté, 40 Mpx au total (protège contre les « bombes » de décompression) : 413 `image_too_large`                                                                                                                                                                                                                         |
| Nombre         | 5 fichiers et 3 liens par camp (409 `too_many_files`, `too_many_links`) ; une requête = un fichier, parties multipart bornées                                                                                                                                                                                                       |
| Nom du fichier | **Ignoré** : jamais utilisé comme chemin, jamais stocké, jamais journalisé. Le fichier est rangé sous une clé **UUID aléatoire**                                                                                                                                                                                                    |
| Métadonnées    | **Retirées** à l'écriture (EXIF, GPS, XMP, commentaires, textes PNG) par un parcours des blocs de l'image ; seuls les blocs nécessaires à l'affichage sont gardés. Une image mal formée est refusée (400 `malformed_image`)                                                                                                         |
| Empreinte      | SHA-256 des octets stockés, gardée en base et dans le journal (preuve d'intégrité)                                                                                                                                                                                                                                                  |
| Liens          | `https://` seulement, sans identifiants, 2 048 caractères. **Jamais suivis** par le serveur (aucune requête sortante, donc pas de SSRF)                                                                                                                                                                                             |
| Débit          | 10 ajouts ou retraits par minute et par client (429)                                                                                                                                                                                                                                                                                |
| Lecture        | Uniquement par l'API, après contrôle des droits (404 pour un tiers), **jamais d'URL directe** du stockage. En-têtes : `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin` |

Un envoi qui échoue après l'écriture du fichier le supprime aussitôt ; un fichier resté sans ligne en base (arrêt brutal) est supprimé par le balayage des orphelins après `EVIDENCE_ORPHAN_GRACE_MINUTES`.

### Conservation et vie privée

Les preuves sont des captures d'écran de parties : elles peuvent montrer des pseudos. Elles sont donc gardées **le temps nécessaire** : à la clôture du litige (résolu ou remplacé), chaque preuve reçoit une date d'expiration (`EVIDENCE_RETENTION_DAYS`, **90 jours** par défaut, à valider par l'équipe), puis une tâche planifiée (BullMQ, file `seedline-evidence`, reprise au redémarrage) supprime le fichier puis la ligne, et trace `dispute.evidence.expired`. La suppression est idempotente. La suppression d'un tournoi supprime ses litiges en cascade, et le balayage des orphelins efface leurs fichiers (branché aussi sur la purge de #56).

## Routes

| Route                                               | Qui                      | Rôle                                                          |
| --------------------------------------------------- | ------------------------ | ------------------------------------------------------------- |
| `PUT /matches/{id}/result-declaration`              | Capitaine d'un camp      | Déclarer ou remplacer sa déclaration                          |
| `POST /matches/{id}/result-declaration/confirm`     | Capitaine adverse        | Confirmer `{ declarationId }`                                 |
| `POST /matches/{id}/result-declaration/contest`     | Capitaine adverse        | Contester `{ statement? }` : ouvre un litige                  |
| `DELETE /matches/{id}/result-declaration`           | Capitaine d'un camp      | Retirer sa déclaration                                        |
| `GET /matches/{id}/result-declaration`              | Camps, administrateurs   | État détaillé                                                 |
| `GET /matches/{id}/result-declaration/status`       | Public                   | État sans détail                                              |
| `GET /disputes/{id}`                                | Camps, administrateurs   | Litige, différences, déclarations, textes, preuves            |
| `POST /disputes/{id}/statements`                    | Capitaine d'un camp      | Déclaration écrite (une par camp)                             |
| `POST /disputes/{id}/evidence`                      | Capitaine d'un camp      | Fichier (multipart, champ `file`)                             |
| `POST /disputes/{id}/evidence-links`                | Capitaine d'un camp      | Lien `{ url }`                                                |
| `GET /disputes/{id}/evidence/{evidenceId}`          | Camps, administrateurs   | Télécharger un fichier                                        |
| `DELETE /disputes/{id}/evidence/{evidenceId}`       | Capitaine du camp auteur | Retirer sa preuve avant la décision                           |
| `POST /disputes/{id}/resolve`                       | Administrateur           | Trancher                                                      |
| `GET /tournaments/{id}/disputes?status=open`        | Administrateur           | File des litiges (les plus anciens d'abord, avec leur âge)    |
| `GET /tournaments/{id}/result-declarations/pending` | Administrateur           | Déclarations en attente de confirmation, avec leur ancienneté |

Schémas, exemples et codes d'erreur : OpenAPI sur `/docs`, rubriques « déclarations de résultat » et « litiges ».

## Journal d'audit

`result.declared`, `result.declaration.withdrawn`, `result.declaration.superseded`, `result.confirmed`, `result.contested`, `dispute.opened`, `dispute.statement.added`, `dispute.evidence.added` (type, format, taille, SHA-256), `dispute.evidence.removed`, `dispute.resolved` (décision, équipe retenue, événement), `dispute.superseded`, `dispute.evidence.expired`. Seulement des identifiants (acteur, tournoi, phase, match, litige, déclaration, événement) : **jamais** de pseudo, de texte libre, de note, de lien ni de nom de fichier.

## Configuration

Variables d'environnement (toutes facultatives, valeurs par défaut entre parenthèses) :

| Variable                          | Sens                                                                     |
| --------------------------------- | ------------------------------------------------------------------------ |
| `EVIDENCE_STORAGE`                | `local` (défaut) : disque ; `memory` : tests ; `s3` : réservé, pas livré |
| `EVIDENCE_STORAGE_DIR`            | Dossier du stockage local (`.storage/evidence`, ignoré par Git)          |
| `EVIDENCE_MAX_BYTES`              | Taille maximale d'un fichier (5 242 880)                                 |
| `EVIDENCE_MAX_FILES_PER_TEAM`     | Fichiers par camp et par litige (5)                                      |
| `EVIDENCE_MAX_LINKS_PER_TEAM`     | Liens par camp et par litige (3)                                         |
| `EVIDENCE_MAX_DIMENSION`          | Côté maximal d'une image en pixels (8 192)                               |
| `EVIDENCE_MAX_PIXELS`             | Pixels maximum d'une image (40 000 000)                                  |
| `EVIDENCE_RETENTION_DAYS`         | Conservation après clôture du litige (90)                                |
| `EVIDENCE_SWEEP_INTERVAL_MINUTES` | Fréquence de la tâche de conservation (60)                               |
| `EVIDENCE_ORPHAN_GRACE_MINUTES`   | Âge minimal d'un fichier orphelin avant suppression (60)                 |

### Hébergement : choix à faire

Le disque d'un service Render **sans disque persistant est effacé à chaque déploiement** : le stockage `local` convient au développement et à une démo, pas à la production. Deux options, à trancher par le responsable de l'hébergement :

1. **Disque persistant Render** monté sur `EVIDENCE_STORAGE_DIR` : aucun code à ajouter, mais une seule instance d'API (le disque n'est pas partagé).
2. **Stockage objet compatible S3** (Cloudflare R2, Backblaze B2…) : une implémentation `EvidenceStorage` de plus (put, get, delete, list), bucket **privé**, lecture toujours par l'API. Les identifiants iraient dans les secrets de Render et de GitHub, **jamais** dans le dépôt ; noms réservés : `EVIDENCE_S3_ENDPOINT`, `EVIDENCE_S3_BUCKET`, `EVIDENCE_S3_REGION`, `EVIDENCE_S3_ACCESS_KEY_ID`, `EVIDENCE_S3_SECRET_ACCESS_KEY`. Aujourd'hui `EVIDENCE_STORAGE=s3` fait échouer le démarrage avec un message clair.

## Limites connues

- Pas de confirmation tacite ni de rappel : un camp absent bloque la déclaration ; l'administrateur voit l'attente et saisit lui-même.
- FFA, poules et ronde suisse : pas de déclaration tant que leur saisie n'existe pas.
- Les images sont vérifiées et nettoyées, pas recompressées : un contenu d'image hostile mais bien formé reste servi en téléchargement, jamais affiché en ligne par l'API.
