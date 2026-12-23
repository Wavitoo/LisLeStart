import type {
  AdminOverview,
  AdminPickemResponse,
  AdminTournamentDetail,
  AdminTournamentSummary,
  AdminWriteResponse,
  CreatedTournament,
  CreateStatInput,
  CreateTournamentInput,
  Dispute,
  DisputeDecisionInput,
  Game,
  ImportBatchView,
  ImportKind,
  MatchResultInput,
  PickemQuestionInput,
  PredictionSettings,
  RegistrationStatus,
  SeedingMode,
  StartggSearchResult,
  StartggStatusResponse,
} from "@lislestart/shared";
import { MESSAGES } from "./auth-api";
import { createMockAdminStore } from "./mock-admin";
import { apiFetch } from "./forward";
import { toApiTournament } from "./tournament-payload";

/** Réponses des connecteurs (`GET /connectors/:id/search`, `POST /connectors/:id/resolve`). */
export interface ConnectorSearchPage {
  results: {
    reference: string;
    name: string;
    startsAt: string | null;
    participants: number | null;
    url: string | null;
  }[];
}
export interface ConnectorPreview {
  events: { reference: string }[];
  selected: { event: { reference: string } } | null;
}

/** Résultat d'une création : le formulaire affiche `message` en haut de page en cas d'échec. */
export type CreateTournamentResult =
  { ok: true; tournament: CreatedTournament; warning?: string } | { ok: false; message: string };

/** Résultat d'une écriture du back-office, affiché à côté du bouton qui l'a lancée. */
export type WriteResult = { ok: boolean; message: string };

/** Corps de `PATCH /matches/:id/schedule` : null retire la valeur. */
export interface MatchScheduleInput {
  scheduledAt: string | null;
  estimatedDurationMinutes: number | null;
  stationId: string | null;
}

/** Fichier envoyé à `POST /tournaments/:id/imports` pour en obtenir l'aperçu. */
export interface ImportFileInput {
  kind: ImportKind;
  /** Obligatoire pour le seeding et les résultats. */
  stageId: string | null;
  allowCorrections: boolean;
  fileName: string;
  content: string;
}

/** Aperçu calculé par l'API : lignes, erreurs par ligne et colonne, validation possible ou non. */
export type ImportPreviewResult = WriteResult & { batch?: ImportBatchView };

/** Nouvelle édition d'un tournoi dupliqué (`POST /tournaments/:id/duplicate`). */
export interface NewEdition {
  name: string;
  startsAt: string;
  endsAt: string;
}

/** Édition suivante proposée par défaut : même durée, une semaine plus tard, « (copie) » au nom. */
export function nextEdition(t: { name: string; startsAt: string; endsAt: string }): NewEdition {
  const week = 7 * 24 * 3600 * 1000;
  const shift = (iso: string) => new Date(new Date(iso).getTime() + week).toISOString();
  return { name: `${t.name} (copie)`, startsAt: shift(t.startsAt), endsAt: shift(t.endsAt) };
}

/**
 * Score par participant → manches de `POST /matches/:id/result`. En BO1 le score est celui de
 * l'unique manche (13-9) ; au-delà c'est un nombre de manches gagnées (2-1), rejouées une à une
 * en finissant par celles du vainqueur (l'API refuse une manche après la victoire).
 */
export function toGames(scores: number[], bestOf: number): { scores: [number, number] }[] {
  const [a = 0, b = 0] = scores;
  if (bestOf <= 1) return [{ scores: [a, b] }];
  const won = (first: boolean) => ({ scores: (first ? [1, 0] : [0, 1]) as [number, number] });
  const winnerFirst = a > b;
  return [
    ...Array.from({ length: Math.min(a, b) }, () => won(!winnerFirst)),
    ...Array.from({ length: Math.max(a, b) }, () => won(winnerFirst)),
  ];
}

/** Actions du journal d'audit, mêmes valeurs que `AUDIT_ACTIONS` de l'API (`apps/api/src/audit`). */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "tournament.created": "Tournoi créé",
  "score.entered": "Score saisi",
  "match.started": "Match lancé",
  "score.corrected": "Score corrigé",
  "result.invalidated": "Résultat invalidé (recalcul)",
  "dispute.decided": "Litige tranché",
  "pickem.created": "Pick'em créé",
  "pickem.resolved": "Pick'em résolu",
  "pickem.cancelled": "Pick'em annulé",
  "tournament.imported": "Tournoi importé",
  "tournament.purged": "Tournoi importé purgé",
  "participant.anonymized": "Participant anonymisé",
  "sync.enabled": "Synchro activée",
  "sync.disabled": "Synchro désactivée",
  "sync.paused": "Synchro en pause",
  "sync.resumed": "Synchro reprise",
  "sync.token_rejected": "Jeton start.gg refusé",
  "sync.finished": "Synchro terminée",
  "stage.predictionMode.changed": "Mode de pronostic changé",
};

/** Entrée de `GET /audit` (append-only, plus récente d'abord). */
export interface AuditEntry {
  id: string;
  /** null : action automatique (résolution de Pick'em, synchro start.gg). */
  actorId: string | null;
  action: string;
  /** « type:id », ex. « match:clx… ». */
  target: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface AuditQuery {
  action?: string;
  target?: string;
  /** Id de la dernière entrée reçue, pour la page suivante. */
  cursor?: string;
}

export const AUDIT_PAGE_SIZE = 50;

/**
 * Appels du back-office (contrat dans docs/web.md). Deux implémentations derrière la même
 * interface : HTTP vers l'API et une version simulée tant que les routes `/admin` n'existent pas.
 * Les lectures renvoient null si la donnée est indisponible ; la page l'affiche sans planter.
 */
export interface AdminApi {
  listGames(): Promise<Game[] | null>;
  createGame(name: string): Promise<WriteResult>;
  addStatistic(gameId: string, input: CreateStatInput): Promise<WriteResult>;

  overview(): Promise<AdminOverview | null>;
  listTournaments(): Promise<AdminTournamentSummary[] | null>;
  tournament(id: string): Promise<AdminTournamentDetail | null>;
  createTournament(input: CreateTournamentInput): Promise<CreateTournamentResult>;
  duplicateTournament(id: string, edition: NewEdition): Promise<WriteResult & { id?: string }>;
  saveTemplate(id: string, name: string): Promise<WriteResult>;
  setRegistrationStatus(
    tournamentId: string,
    registrationId: string,
    status: RegistrationStatus,
  ): Promise<WriteResult>;
  setCheckIn(
    id: string,
    window: { opensAt: string; closesAt: string } | null,
  ): Promise<WriteResult>;
  replaceAbsent(id: string): Promise<WriteResult>;
  /** `order` : identifiants d'équipe, de la tête de série 1 à la dernière (ignoré en auto). */
  setSeeding(stageId: string, mode: SeedingMode, order: string[]): Promise<WriteResult>;
  scheduleMatch(matchId: string, input: MatchScheduleInput): Promise<WriteResult>;
  createStation(tournamentId: string, name: string): Promise<WriteResult>;
  /** `correction` : motif obligatoire pour corriger un match déjà terminé. */
  recordResult(
    matchId: string,
    input: MatchResultInput,
    match: { tournamentId: string; bestOf: number; correction: string | null },
  ): Promise<WriteResult>;
  previewImport(tournamentId: string, input: ImportFileInput): Promise<ImportPreviewResult>;
  /** `confirmInvalidation` : accepter les résultats ou pronostics d'arbre invalidés. */
  commitImport(batchId: string, confirmInvalidation: boolean): Promise<WriteResult>;
  cancelImport(batchId: string): Promise<WriteResult>;
  undoImport(importId: string): Promise<WriteResult>;

  predictionSettings(id: string): Promise<PredictionSettings[] | null>;
  savePredictionSettings(settings: PredictionSettings): Promise<WriteResult>;
  pickem(id: string): Promise<AdminPickemResponse | null>;
  createPickem(id: string, input: PickemQuestionInput): Promise<WriteResult>;
  cancelPickem(questionId: string, reason: string): Promise<WriteResult>;

  disputes(): Promise<Dispute[] | null>;
  auditLog(query: AuditQuery): Promise<AuditEntry[] | null>;
  /** `bestOf` : pour retrouver les manches du score retenu. */
  decideDispute(id: string, input: DisputeDecisionInput, bestOf: number): Promise<WriteResult>;

  startgg(): Promise<StartggStatusResponse | null>;
  /** null : start.gg ne répond pas. */
  searchStartgg(query: string): Promise<StartggSearchResult[] | null>;
  importStartgg(slug: string): Promise<WriteResult>;
  syncStartgg(tournamentId: string): Promise<WriteResult>;
}

/** Aussi renvoyé par l'action serveur avant tout appel, quand le compte n'est pas administrateur. */
export const ADMIN_ONLY_MESSAGE =
  "Seul un administrateur peut créer un tournoi : connecte-toi avec un compte administrateur.";

export const ADMIN_ONLY_WRITE: WriteResult = {
  ok: false,
  message: "Action réservée aux administrateurs : connecte-toi avec un compte administrateur.",
};

function serverDetail(body: unknown): string | null {
  const { message, errors } = (body ?? {}) as { message?: unknown; errors?: unknown };
  if (!message) return null;
  const text = Array.isArray(message) ? message.join(" ") : String(message);
  // Erreurs par champ de l'API (400) : on les montre, sinon « Certains champs sont invalides » seul
  const details = Array.isArray(errors)
    ? errors
        .map((e: { field?: unknown; message?: unknown }) =>
          e?.message ? `${e.field ? `${String(e.field)} : ` : ""}${String(e.message)}` : null,
        )
        .filter(Boolean)
    : [];
  return details.length ? `${text} ${details.join(" ; ")}` : text;
}

function errorMessage(status: number, body: unknown): string {
  if (status === 401) return "Ta session a expiré : reconnecte-toi puis publie à nouveau.";
  if (status === 403) return ADMIN_ONLY_MESSAGE;
  if (status === 429) return "Trop de requêtes : patiente une minute puis réessaie.";
  const detail = serverDetail(body);
  if (status === 400 && detail) return `Le serveur a refusé le tournoi : ${detail}`;
  return "La publication a échoué côté serveur : réessaie dans un instant.";
}

function writeError(status: number, body: unknown): string {
  if (status === 401) return "Ta session a expiré : reconnecte-toi puis recommence.";
  if (status === 403) return ADMIN_ONLY_WRITE.message;
  if (status === 404) return "Élément introuvable : recharge la page, il a peut-être été supprimé.";
  if (status === 429) return "Trop de requêtes : patiente une minute puis réessaie.";
  const detail = serverDetail(body);
  if ((status === 400 || status === 409) && detail) return `Refusé par le serveur : ${detail}`;
  return "L'enregistrement a échoué côté serveur : réessaie dans un instant.";
}

/** Implémentation HTTP : la session de l'administrateur est relayée par le serveur Next. */
export function createHttpAdminApi(baseUrl: string, sessionCookie: string | null): AdminApi {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sessionCookie) headers.cookie = sessionCookie;
  const enc = encodeURIComponent;

  async function read<T>(path: string): Promise<T | null> {
    try {
      const response = await apiFetch(`${baseUrl}${path}`, { headers, cache: "no-store" });
      return response.ok ? ((await response.json()) as T) : null;
    } catch {
      return null;
    }
  }

  async function write(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    success = "Modification enregistrée.",
  ): Promise<WriteResult & { body?: unknown }> {
    let response: Response;
    try {
      response = await apiFetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
    } catch {
      return { ok: false, message: MESSAGES.network };
    }
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, message: writeError(response.status, json) };
    const message = (json as Partial<AdminWriteResponse> | null)?.message;
    return { ok: true, message: typeof message === "string" ? message : success, body: json };
  }

  return {
    listGames: () => read<Game[]>("/games"),
    createGame: (name) => write("POST", "/games", { name }, `Jeu « ${name} » créé.`),
    addStatistic: (gameId, input) =>
      write(
        "POST",
        `/games/${enc(gameId)}/statistics`,
        input,
        `Statistique « ${input.label} » ajoutée.`,
      ),

    // Lectures du back-office : routes /admin/* de l'API (#175)
    overview: () => read<AdminOverview>("/admin/overview"),
    listTournaments: () => read<AdminTournamentSummary[]>("/admin/tournaments"),
    tournament: (id) => read<AdminTournamentDetail>(`/admin/tournaments/${enc(id)}`),

    async createTournament(input) {
      const api = toApiTournament(input);
      let response: Response;
      try {
        response = await apiFetch(`${baseUrl}/tournaments`, {
          method: "POST",
          headers,
          body: JSON.stringify(api.body),
          cache: "no-store",
        });
      } catch {
        return { ok: false, message: MESSAGES.network };
      }
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) return { ok: false, message: errorMessage(response.status, body) };
      const tournament = body as CreatedTournament;
      // Réglages posés après coup : un échec ne doit pas faire republier (doublon), on l'annonce
      const path = `/tournaments/${enc(tournament.id)}`;
      const failed: string[] = [];
      const steps: [string, string, object | null][] = [
        ["le mode d'inscription", `${path}/registration-settings`, api.registration],
        ["le check-in", `${path}/check-in-settings`, api.checkIn],
        ["les champs personnalisés", `${path}/registration-fields`, api.fields],
      ];
      for (const [label, url, payload] of steps) {
        if (payload && !(await write("PUT", url, payload, "")).ok) failed.push(label);
      }
      return failed.length
        ? {
            ok: true,
            tournament,
            warning: `Le tournoi est créé, mais ${failed.join(", ")} n'a pas pu être enregistré : ne le republie pas, il existe déjà.`,
          }
        : { ok: true, tournament };
    },

    async duplicateTournament(id, edition) {
      const result = await write(
        "POST",
        `/tournaments/${enc(id)}/duplicate`,
        edition,
        "Tournoi dupliqué.",
      );
      return {
        ok: result.ok,
        message: result.message,
        id: (result.body as CreatedTournament | undefined)?.id,
      };
    },
    saveTemplate: (id, name) =>
      write("POST", `/tournaments/${enc(id)}/template`, { name }, `Modèle « ${name} » enregistré.`),
    setRegistrationStatus: async (tournamentId, registrationId, status) => {
      const path = `/tournaments/${enc(tournamentId)}/registrations/${enc(registrationId)}`;
      if (status === "approved")
        return write("POST", `${path}/accept`, undefined, "Inscription acceptée.");
      if (status === "refused") return write("POST", `${path}/reject`, {}, "Inscription refusée.");
      if (status === "waitlisted")
        return write("POST", `${path}/waitlist`, undefined, "Inscription mise en liste d'attente.");
      return write("POST", `${path}/reopen`, undefined, "Inscription remise à valider.");
    },
    setCheckIn: (id, window) =>
      write(
        "PUT",
        `/tournaments/${enc(id)}/check-in-settings`,
        window,
        window ? "Check-in enregistré." : "Check-in désactivé.",
      ),
    replaceAbsent: (id) =>
      write("POST", `/tournaments/${enc(id)}/check-in/process`, undefined, "Absents remplacés."),
    setSeeding: (stageId, mode, order) =>
      write(
        "PUT",
        `/stages/${enc(stageId)}/seeding`,
        mode === "manual" ? { mode: "MANUAL", order } : { mode: "AUTO" },
        "Seeding enregistré.",
      ),
    scheduleMatch: (matchId, input) =>
      write("PATCH", `/matches/${enc(matchId)}/schedule`, input, "Match planifié."),
    createStation: (tournamentId, name) =>
      write(
        "POST",
        `/tournaments/${enc(tournamentId)}/stations`,
        { name },
        `Poste « ${name} » créé.`,
      ),
    async recordResult(matchId, input, { tournamentId, bestOf, correction }) {
      // Les participants d'un match sont des équipes (une équipe solo par joueur)
      if (input.outcome === "disqualification") {
        return write(
          "POST",
          `/tournaments/${enc(tournamentId)}/teams/${enc(input.participantId)}/disqualify`,
          { scope: "tournament", policy: input.policy, reason: input.reason },
          "Disqualification enregistrée : arbre et points recalculés.",
        );
      }
      if (input.outcome !== "score") {
        return input.outcome === "forfeit"
          ? write(
              "POST",
              `/matches/${enc(matchId)}/forfeit`,
              { forfeitingTeamId: input.participantId },
              "Forfait enregistré : arbre et points recalculés.",
            )
          : write(
              "POST",
              `/matches/${enc(matchId)}/late`,
              { teamId: input.participantId },
              "Retard signalé.",
            );
      }
      const games = toGames(input.scores, bestOf);
      return correction
        ? write(
            "POST",
            `/matches/${enc(matchId)}/result/correct`,
            { games, reason: correction },
            "Résultat corrigé : arbre et points recalculés.",
          )
        : write(
            "POST",
            `/matches/${enc(matchId)}/result`,
            { games },
            "Résultat enregistré au journal d'audit.",
          );
    },
    async previewImport(tournamentId, { kind, stageId, allowCorrections, fileName, content }) {
      const query = new URLSearchParams({ kind });
      if (stageId) query.set("stageId", stageId);
      if (allowCorrections) query.set("allowCorrections", "true");
      const body = new FormData();
      const type = fileName.toLowerCase().endsWith(".json") ? "application/json" : "text/csv";
      body.append("file", new Blob([content], { type }), fileName);
      let response: Response;
      try {
        // Multipart : pas d'en-tête content-type, fetch pose la frontière lui-même
        response = await apiFetch(`${baseUrl}/tournaments/${enc(tournamentId)}/imports?${query}`, {
          method: "POST",
          headers: sessionCookie ? { cookie: sessionCookie } : {},
          body,
          cache: "no-store",
        });
      } catch {
        return { ok: false, message: MESSAGES.network };
      }
      const json: unknown = await response.json().catch(() => null);
      if (!response.ok) return { ok: false, message: writeError(response.status, json) };
      const batch = json as ImportBatchView;
      return {
        ok: batch.canCommit,
        message: batch.canCommit
          ? `${batch.summary.validRows} ligne(s) prête(s) : vérifie l'aperçu puis valide.`
          : `${batch.errorCount} erreur(s) dans le fichier : corrige-le puis vérifie à nouveau.`,
        batch,
      };
    },
    commitImport: (batchId, confirmInvalidation) =>
      write(
        "POST",
        `/imports/${enc(batchId)}/commit`,
        { confirmInvalidation },
        "Import validé : même recalcul qu'une saisie.",
      ),
    cancelImport: (batchId) =>
      write("DELETE", `/imports/${enc(batchId)}`, undefined, "Aperçu abandonné."),
    undoImport: (importId) =>
      write("POST", `/imports/${enc(importId)}/revert`, {}, "Import annulé."),

    predictionSettings: (id) =>
      read<PredictionSettings[]>(`/admin/tournaments/${enc(id)}/prediction-settings`),
    async savePredictionSettings(settings) {
      const mode =
        settings.matchMode && settings.bracketMode
          ? "BOTH"
          : settings.bracketMode
            ? "BRACKET"
            : "MATCH";
      const saved = await write("PUT", `/stages/${enc(settings.stageId)}/prediction-mode`, {
        mode,
      });
      if (!saved.ok) return saved;
      return write(
        "PUT",
        `/stages/${enc(settings.stageId)}/prediction-scoring`,
        {
          winnerPoints: settings.points,
          exactScoreBonus: settings.exactScoreBonus,
          // Points croissants : progression par défaut du moteur (+5 par tour)
          progression: settings.risingPoints ? { type: "linear", step: 5 } : { type: "none" },
        },
        "Mode et barème des pronostics enregistrés.",
      );
    },
    pickem: (id) => read<AdminPickemResponse>(`/admin/tournaments/${enc(id)}/pickem`),
    createPickem: (id, input) =>
      write(
        "POST",
        `/admin/tournaments/${enc(id)}/pickem`,
        input,
        input.publish ? "Question publiée." : "Question enregistrée en brouillon.",
      ),
    cancelPickem: (questionId, reason) =>
      write(
        "POST",
        `/admin/pickem/${enc(questionId)}/cancel`,
        { reason },
        "Question annulée, participants prévenus.",
      ),

    disputes: () => read<Dispute[]>("/admin/disputes"),
    auditLog(query) {
      const params = new URLSearchParams({ limit: String(AUDIT_PAGE_SIZE) });
      for (const key of ["action", "target", "cursor"] as const) {
        if (query[key]) params.set(key, query[key]);
      }
      return read<AuditEntry[]>(`/audit?${params}`);
    },
    decideDispute: (id, input, bestOf) =>
      write(
        "POST",
        `/disputes/${enc(id)}/resolve`,
        { decision: "SET_RESULT", games: toGames(input.scores, bestOf), note: input.comment },
        "Décision enregistrée, recalcul lancé.",
      ),

    startgg: () => read<StartggStatusResponse>("/admin/startgg"),
    async searchStartgg(query) {
      const page = await read<ConnectorSearchPage>(`/connectors/startgg/search?name=${enc(query)}`);
      return (
        page?.results.map((r) => ({
          slug: r.reference,
          name: r.name,
          startsAt: r.startsAt ?? "",
          entrantCount: r.participants ?? 0,
          url: r.url ?? "",
          alreadyImported: false,
        })) ?? null
      );
    },
    /** `slug` : référence du tournoi trouvée par la recherche ; on importe son événement principal. */
    async importStartgg(slug) {
      const preview = await write("POST", "/connectors/startgg/resolve", { reference: slug });
      if (!preview.ok) return preview;
      const body = preview.body as ConnectorPreview | undefined;
      const reference = body?.selected?.event.reference ?? body?.events[0]?.reference;
      if (!reference) return { ok: false, message: "Ce tournoi n'a aucun événement à importer." };
      return write("POST", "/connectors/startgg/import", { reference }, "Import terminé.");
    },
    syncStartgg: (tournamentId) =>
      write(
        "POST",
        `/tournaments/${enc(tournamentId)}/sync/run`,
        undefined,
        "Synchronisation lancée.",
      ),
  };
}

/** Implémentation simulée : mêmes types, données fictives, latence courte pour voir l'attente. */
export function createMockAdminApi(delayMs = 600): AdminApi {
  const store = createMockAdminStore();
  const wait = () => new Promise((resolve) => setTimeout(resolve, delayMs));
  let created = 0;
  return {
    ...store,
    async createTournament(input) {
      await wait();
      created += 1;
      return { ok: true, tournament: { id: `mock-${created}`, name: input.name } };
    },
  };
}
