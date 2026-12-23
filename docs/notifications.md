# Notifications (#46)

Socle commun des notifications : **boîte de réception** (API), **temps réel** (Socket.IO, salle privée de l'utilisateur) et **push mobile** (Expo, désactivé par défaut). Premiers usages : appel d'un match et changement d'horaire ou de poste ([schedule.md](schedule.md)).

Code : [`apps/api/src/notifications/`](../apps/api/src/notifications). Contrat : OpenAPI (`/docs`, tag « notifications »).

## Types

| Type                       | Quand                                                                   | Titre                                                                    |
| -------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `MATCH_CALLED`             | Appel ou rappel d'un match (`reminder`)                                 | « Ton match est appelé » / « Rappel : … »                                |
| `MATCH_CALL_CANCELLED`     | Appel annulé                                                            | « Appel annulé »                                                         |
| `MATCH_RESCHEDULED`        | Horaire déjà fixé changé d'au moins 1 minute, ou poste déjà fixé changé | « Ton match a changé »                                                   |
| `MATCH_RESCHEDULED_DIGEST` | Même cas, mais par lot (horaire de tour, décalage, lot)                 | « Planning modifié » (un seul par personne, 10 matchs détaillés au plus) |

Destinataires : tous les membres (titulaires et remplaçants) des équipes du match ; en solo, le joueur. La **première** planification d'un match est silencieuse (rien n'a « changé » pour le joueur). La charge utile (`payload`) porte les identifiants, l'adversaire, les horaires UTC et leurs libellés dans le fuseau du tournoi, le poste, et l'ancien horaire ou poste pour une reprogrammation. Titre et texte sont rendus en français au moment de la lecture (`renderNotification`).

## Patron outbox

```mermaid
sequenceDiagram
  participant A as Admin (HTTP)
  participant T as Transaction PostgreSQL
  participant J as Tâche « delivery » (BullMQ)
  participant S as Socket.IO (user:<id>)
  participant P as Expo push
  A->>T: horaire + audit + lignes Notification
  T-->>A: COMMIT (tout ou rien)
  A->>J: kick (après le COMMIT)
  J->>T: claim (bail 2 min)
  J->>S: notification:new (premier essai)
  J->>P: envoi (si push activé et appareils)
  J->>T: deliveredAt, ou nouvel essai (backoff)
```

1. **Écriture** : la ligne `Notification` est créée dans la **même transaction** que l'action métier (`NotificationsService.notify(tx.outbox, …)`). Si la transaction échoue, aucune notification n'existe ; si elle réussit, la notification ne peut pas être perdue. Une clé `dedupeKey` (unique par utilisateur) évite les doublons (par exemple `match-called:<match>:<numéro d'appel>`).
2. **Livraison** : après le COMMIT, `kick` déclenche la tâche `delivery` (file BullMQ `seedline-notifications`, planificateur de #57). Une passe répétable (30 s) rattrape ce qu'un `kick` aurait manqué (redémarrage, Redis indisponible).
3. **Bail** : chaque notification est « réservée » (`nextAttemptAt` = maintenant + 2 min) avant l'envoi, pour qu'une autre passe ne la traite pas en même temps. Un processus qui meurt en cours de route libère la ligne à l'expiration du bail.
4. **Réessais** : push en échec temporaire (429, 5xx, réseau) → nouvel essai après 30 s, 1 min, 2 min… plafonné à 15 min, 8 essais au plus ; ensuite la notification est close (elle reste dans la boîte de réception). Le temps réel n'est émis qu'au **premier** essai.
5. **Idempotence** : `deliveredAt` marque la fin ; une passe ne retraite jamais une notification livrée.
6. **Conservation** : tâche `retention` (toutes les 6 h) ; suppression au-delà de `NOTIFICATION_RETENTION_DAYS` (90 par défaut).

## Boîte de réception (API)

- `GET /notifications?unread=&cursor=&limit=` : les miennes, de la plus récente à la plus ancienne ; curseur opaque **propre à l'utilisateur** (le curseur d'un autre ne renvoie rien) ; `unreadCount`.
- `GET /notifications/unread-count`.
- `POST /notifications/read` : `{ ids: [...] }` (100 au plus) ou `{ all: true }` ; seules les miennes sont marquées.

## Appareils et push

- `POST /devices` `{ token, platform: "android" }` : enregistre le jeton Expo de l'appareil (16 à 255 caractères). 5 appareils par utilisateur : au-delà, le plus ancien est remplacé. Un jeton déjà connu change de propriétaire (téléphone partagé). **Le jeton n'est jamais renvoyé ni journalisé.**
- `DELETE /devices/{id}` : seulement un appareil à soi (404 sinon). À appeler à la déconnexion.
- Un ticket Expo `DeviceNotRegistered` supprime l'appareil.

Configuration (`.env`, noms seulement dans `.env.example`) :

| Variable                      | Défaut | Rôle                                                                                                    |
| ----------------------------- | ------ | ------------------------------------------------------------------------------------------------------- |
| `PUSH_ENABLED`                | vide   | `true` pour envoyer via Expo ; sinon aucun appel externe                                                |
| `EXPO_ACCESS_TOKEN`           | vide   | **Secret** (sécurité renforcée d'Expo), à fournir via les secrets de l'hébergeur ; jamais dans le dépôt |
| `NOTIFICATION_RETENTION_DAYS` | 90     | Conservation, 1 à 365                                                                                   |

Les identifiants Expo/FCM du projet mobile sont gérés par le pôle mobile (Arslan) dans EAS et les secrets GitHub/Render.

## Temps réel

Chaque socket authentifiée rejoint automatiquement la salle `user:<id>` ; elle ne compte pas dans la limite d'abonnements. Événement `notification:new` `{ notification, unreadCount }`, envoyé **seulement** à cette salle ([realtime.md](realtime.md)).

## Sécurité

- Lecture, marquage et appareils toujours filtrés par l'utilisateur de la session (côté serveur).
- Limites de débit : 60 requêtes/min sur `/notifications`, 10/min sur `/devices` (par client).
- Aucun jeton dans les réponses, l'audit ou les journaux (testé) ; le jeton d'accès Expo est un `SecretToken` qui s'affiche masqué.
- Tests hors ligne : faux transport push, `fetch` global remplacé par une fonction qui échoue (`push.test.ts`).

## Pour ajouter une notification

1. Ajouter le type et sa charge utile dans `packages/shared` (`NotificationType`, `NotificationPayload`), et le rendu dans `notifications.text.ts`.
2. Dans la transaction métier : `await notifications.notify(tx.outbox, userIds, type, payload, dedupeKey, now)`.
3. Après le COMMIT : `await notifications.kick()`.

Suites prévues : notifications du check-in (#32) et des litiges (#44), préférences par type.

## Pick'em : annulation et points gagnés

Deux types s'ajoutent aux notifications d'appel, écrits dans l'outbox **dans la transaction** qui résout ou annule la question (donc jamais de notification sans changement, ni de changement sans notification) :

| Type               | Quand                                                             | Destinataires             | Charge utile                                    |
| ------------------ | ----------------------------------------------------------------- | ------------------------- | ----------------------------------------------- |
| `PICKEM_CANCELLED` | donnée manquante au recalcul, ou annulation par un administrateur | tous ceux qui ont répondu | `questionId`, `tournamentId`, `title`, `reason` |
| `PICKEM_RESOLVED`  | question résolue                                                  | bonnes réponses seulement | `questionId`, `tournamentId`, `title`, `points` |

Clé de dédoublonnage `pickem:<question>:<type>` : un recalcul qui rend la même décision ne renotifie personne. Après une correction qui change la bonne réponse, les points sont recalculés mais le message déjà envoyé n'est pas répété.

## Diffusion temps réel des résultats

Chaque recalcul d'étape (saisie, correction, litige, import, synchro) diffuse, **après le COMMIT** (`MatchesTransaction.afterCommit`), un `match:updated` par match réécrit puis un `standings:updated` pour le tournoi. Une transaction annulée ne diffuse rien ; une diffusion qui échoue n'annule jamais un résultat.
