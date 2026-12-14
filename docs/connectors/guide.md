# Écrire un connecteur

Un connecteur branche une source externe de tournois sans toucher au cœur du produit. start.gg est le seul livré ; ce guide permet d'en écrire un autre.

## Interface (prévisionnelle, à figer au sprint 3)

```ts
export interface TournamentConnector {
  /** Identifiant court : "startgg". */
  readonly id: string;
  /** Retrouve un tournoi à partir d'une URL ou d'une recherche. */
  find(query: string): Promise<ExternalTournamentRef[]>;
  /** Récupère phases, participants, matchs, manches et classements disponibles. */
  fetch(ref: ExternalTournamentRef): Promise<ExternalTournament>;
  /** Données que la source fournit (pour ne proposer que les Pick'em résolubles). */
  capabilities(): ConnectorCapabilities;
}
```

## À documenter

1. Correspondance des données avec le modèle de la plateforme
2. Synchronisation régulière, cache, reprise automatique
3. Limites de requêtes et backoff
4. ~~Tests avec des réponses enregistrées (mocks)~~ : voir [Tests hors ligne et mocks start.gg](#tests-hors-ligne-et-mocks-startgg)
5. Tutoriel complet : un connecteur minimal lisant un fichier JSON distant

## Tests hors ligne et mocks start.gg

Issue #58. Les tests du connecteur start.gg tournent **sans aucune connexion** : ils rejouent des réponses enregistrées. Le connecteur lui-même arrive avec l'issue #56, la synchronisation et le cache avec #57.

### Où sont les fichiers

| Chemin                                                 | Rôle                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `apps/api/test/startgg/fixtures/*.json`                | Réponses GraphQL (corps exact renvoyé par start.gg), une par fichier               |
| `apps/api/test/startgg/fixtures/manifest.json`         | Manifeste : version, et pour chaque fichier l'opération, les variables, le statut… |
| `apps/api/test/startgg/queries.ts`                     | Requêtes GraphQL de référence (forme des fixtures)                                 |
| `apps/api/test/startgg/fake-transport.ts`              | Faux transport qui rejoue les fixtures                                             |
| `apps/api/src/connectors/startgg/startgg.transport.ts` | Interface de transport (types seuls), **proposition pour #56**                     |
| `apps/api/test/startgg/sanitize.ts`                    | Module de nettoyage des vraies réponses                                            |
| `apps/api/test/startgg/secret-scan.ts`                 | Détecteur de jetons et de données personnelles                                     |
| `apps/api/test/startgg/record.ts`, `record-cli.ts`     | Script d'enregistrement facultatif                                                 |
| `apps/api/test/startgg/raw/`                           | Réponses brutes locales, **ignorées par Git**                                      |

Les fixtures livrées sont **synthétiques** : elles reproduisent la forme de l'[API GraphQL publique de start.gg](https://developer.start.gg/docs/intro) avec des données entièrement fictives (« Joueur 1 », « Tournoi Exemple », « Carte Nord »), des identifiants entiers courts (≤ 9 999) et aucune URL d'avatar. Elles forment un jeu cohérent :

- le **tournoi 1** (`tournament/tournoi-exemple`) et son événement 10, une **double élimination à 8**. Il comprend 14 sets sur deux pages de 8 et 6 sets, avec manches, personnages, cartes, scores et vainqueurs, ainsi que les inscrits et leurs seeds, la phase 100 et son groupe 1000, et le classement final ;
- des **cas limites** : set non joué (scores nuls), disqualification (`DQ`, score -1), set sans manches, tournoi introuvable (`data.tournament` à `null`), phase vide, tournoi aux champs facultatifs absents, classement indisponible ;
- des **erreurs** : limite de requêtes (429 + `retry-after`), jeton refusé (401, sans jeton), erreur GraphQL (`errors`), réponse mal formée.

Hypothèses, à vérifier avec de vraies réponses dans #56 :

- Pour un champ demandé mais vide, GraphQL renvoie `null` : les « champs absents » sont donc à `null`.
- Le corps exact des réponses 429 et 401 de start.gg n'est pas documenté. On suppose `{ success: false, message }`.
- La présence de l'en-tête `retry-after` dans les réponses 429 n'est pas garantie : le connecteur doit prévoir un délai par défaut.

### Manifeste et version des fixtures

```json
{
  "version": 1,
  "documentation": "https://developer.start.gg/docs/intro",
  "notice": "Réponses synthétiques : données entièrement fictives…",
  "fixtures": [
    {
      "file": "event-sets-page-1.json",
      "operationName": "EventSets",
      "variables": { "eventId": 10, "page": 1, "perPage": 8 },
      "status": 200,
      "headers": {},
      "kind": "data",
      "recordedAt": "2026-12-01T00:00:00.000Z",
      "source": "synthétique",
      "anonymized": true,
      "description": "Sets de la double élimination à 8, page 1 sur 2."
    }
  ]
}
```

- `kind` vaut `data`, `errors` (tableau GraphQL), `http-error` (statut ≥ 400) ou `malformed`.
- `recordedAt` est une **date fixe**, jamais la date du jour : les tests restent reproductibles.
- **Règle d'évolution** : un changement **incompatible** incrémente `version` dans le manifeste **et** `FIXTURES_FORMAT_VERSION` dans `fake-transport.ts`. Est incompatible un champ du manifeste retiré, renommé ou de sens modifié, une forme de corps modifiée, ou une règle de correspondance changée. Ajouter une fixture ou corriger une description ne change pas la version. Si les deux numéros diffèrent, le faux transport refuse de démarrer avec un message explicite, et la CI échoue.
- Les tests vérifient que le manifeste liste exactement les fichiers présents, que chaque fichier est du JSON valide, que les dates sont fixes, que tout est anonymisé, que les formes sont conformes et que le tournoi à 8 est cohérent : seeds, vainqueurs repris par les sets suivants, deux défaites par joueur sauf le champion, classement.

### Utiliser le faux transport dans un test de connecteur

Le connecteur ne parle jamais directement au réseau : il reçoit un `StartggTransport` (opération + variables → statut, en-têtes, corps, durée). Cette interface est une **proposition pour #56**.

```ts
import { FakeClock, FakeStartggTransport, simulate } from "../test/startgg/fake-transport";
import { useNoNetwork } from "../test/startgg/no-network";
import { STARTGG_QUERIES } from "../test/startgg/queries";

useNoNetwork(); // fetch, http et https font échouer le test s'ils sont appelés

it("reprend après une limite de requêtes", async () => {
  const clock = new FakeClock();
  const transport = new FakeStartggTransport({ clock });
  transport.queue("TournamentBySlug", simulate.rateLimited(30)); // 1er appel : 429, puis rejeu normal

  const request = {
    operationName: "TournamentBySlug",
    query: STARTGG_QUERIES.TournamentBySlug,
    variables: { slug: "tournament/tournoi-exemple" },
  };
  expect((await transport.execute(request)).status).toBe(429);
  clock.advance(30_000); // le temps passe sans attendre réellement
  expect((await transport.execute(request)).status).toBe(200);
});
```

La correspondance porte sur l'opération et l'**égalité exacte des variables** (l'ordre des clés est ignoré, mais `10` ≠ `"10"`). Sans correspondance, le faux transport lève une erreur en français qui liste les variables connues pour cette opération. Chaque réponse est une copie : un test ne peut pas en modifier un autre. `transport.calls` garde l'historique des appels.

### Pannes simulables

| Simulation                  | Effet                                                             |
| --------------------------- | ----------------------------------------------------------------- |
| `simulate.rateLimited(s)`   | statut 429, en-tête `retry-after: s`                              |
| `simulate.unauthorized()`   | statut 401 (jeton refusé), aucun jeton dans la réponse            |
| `simulate.graphqlError()`   | statut 200 avec un tableau `errors`                               |
| `simulate.malformed()`      | JSON valide mais types inattendus                                 |
| `simulate.malformed(texte)` | corps qui n'est pas du JSON (page HTML d'une passerelle…)         |
| `simulate.slow(ms)`         | réponse normale, `latencyMs` renseigné et horloge simulée avancée |
| `simulate.file(nom)`        | rejoue une fixture précise                                        |
| `simulate.fixture()`        | rejeu normal (utile pour alterner succès et erreurs)              |

`transport.queue(opération, ...simulations)` consomme les simulations dans l'ordre, pour cette opération seulement, puis revient au rejeu normal. On peut ainsi enchaîner limite de requêtes puis succès, alterner succès et erreurs, ou couper au milieu d'une pagination. Il n'y a **jamais de vraie attente** : aucun `setTimeout` ni lecture de l'horloge système, ce qui est vérifié par les tests. Cela permettra à #57 de tester la reprise automatique.

### Enregistrer de vraies réponses (facultatif)

Lors de #56, on peut compléter les fixtures synthétiques par de vraies réponses **nettoyées** :

```bash
export STARTGG_API_TOKEN=…   # dans le terminal uniquement : jamais dans un fichier commité
pnpm --filter @lislestart/api startgg:record EventPhases event-phases-reel.json '{"eventId": 123}' 2026-12-20 "Phases d'un vrai événement public"
unset STARTGG_API_TOKEN
```

1. Le jeton est lu **uniquement** dans `STARTGG_API_TOKEN`. `.env.example` le laisse vide. Il n'est écrit nulle part : ni dans les fichiers, ni dans les journaux, ni dans les messages d'erreur.
2. La réponse brute, débarrassée du jeton, va dans `apps/api/test/startgg/raw/`, qui est ignoré par Git.
3. Le **module de nettoyage** fait le reste :
   - il supprime les en-têtes d'authentification, les e-mails, les utilisateurs, les joueurs, les avatars, les adresses et les préfixes de sponsor ;
   - il remplace les pseudos par « Joueur N », les équipes par « Équipe N », les tournois par « Tournoi Exemple N » et les slugs par `tournoi-exemple-N` ;
   - il renumérote les identifiants en entiers courts en gardant les références ;
   - il remplace par `[retiré]` toute chaîne qui ressemble à un jeton, un e-mail ou une URL.

   Il est **déterministe** et **idempotent**.

4. Le détecteur repasse sur le résultat. **S'il reste un motif sensible, rien n'est écrit** et le script s'arrête.
5. La fixture est écrite, et le manifeste est mis à jour avec `source: "enregistré puis nettoyé"` et la date passée en argument.

Relisez toujours le fichier produit avant de le commiter. Gitleaks tourne aussi en pre-commit et en CI.

### Règles

- Uniquement des **données publiques** de start.gg, conformément à ses conditions d'utilisation, avec un lien vers la source : le champ `documentation` du manifeste.
- **Aucune donnée personnelle réelle** : pseudos, e-mails, avatars et identifiants sont fictifs ou nettoyés.
- **Aucun jeton** dans le dépôt. Un test parcourt toutes les fixtures et le manifeste et échoue s'il trouve :
  - un en-tête `Authorization` ou `Bearer` ;
  - une chaîne hexadécimale ou opaque longue, ou une clé d'API ;
  - un e-mail, une URL d'image ou une URL non autorisée ;
  - un identifiant de plus de 4 chiffres, une clé interdite ou un pseudo non fictif.
- **Aucun appel réseau** dans les tests : `fetch`, `http` et `https` sont bloqués et la suite vérifie qu'ils n'ont jamais été appelés.
