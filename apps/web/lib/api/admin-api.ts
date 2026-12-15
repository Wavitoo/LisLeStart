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
  FileImportKind,
  FileImportRow,
  Game,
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

/** Réponses des connecteurs (`GET /connectors/:id/search`, `POST /connectors/:id/resolve`). */
interface ConnectorSearchPage {
  results: {
    reference: string;
    name: string;
    startsAt: string | null;
    participants: number | null;
    url: string | null;
  }[];
}
interface ConnectorPreview {
  events: { reference: string }[];
  selected: { event: { reference: string } } | null;
}

/** Résultat d'une création : le formulaire affiche `message` en haut de page en cas d'échec. */
export type CreateTournamentResult =
  { ok: true; tournament: CreatedTournament } | { ok: false; message: string };

/** Résultat d'une écriture du back-office, affiché à côté du bouton qui l'a lancée. */
export type WriteResult = { ok: boolean; message: string };

export interface MatchScheduleInput {
  scheduledAt: string | null;
  durationMinutes: number | null;
  station: string | null;
}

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
  setSeeding(id: string, mode: SeedingMode, order: string[]): Promise<WriteResult>;
  scheduleMatch(matchId: string, input: MatchScheduleInput): Promise<WriteResult>;
  /** `correction` : motif obligatoire pour corriger un match déjà terminé. */
  recordResult(
    matchId: string,
    input: MatchResultInput,
    match: { bestOf: number; correction: string | null },
  ): Promise<WriteResult>;
  importRows(id: string, kind: FileImportKind, rows: FileImportRow[]): Promise<WriteResult>;
  undoImport(importId: string): Promise<WriteResult>;

  predictionSettings(id: string): Promise<PredictionSettings[] | null>;
  savePredictionSettings(settings: PredictionSettings): Promise<WriteResult>;
  pickem(id: string): Promise<AdminPickemResponse | null>;
  createPickem(id: string, input: PickemQuestionInput): Promise<WriteResult>;
  cancelPickem(questionId: string, reason: string): Promise<WriteResult>;

  disputes(): Promise<Dispute[] | null>;
  auditLog(query: AuditQuery): Promise<AuditEntry[] | null>;
  decideDispute(id: string, input: DisputeDecisionInput): Promise<WriteResult>;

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
  const message = (body as { message?: unknown } | null)?.message;
  if (!message) return null;
  return Array.isArray(message) ? message.join(" ") : String(message);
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
      const response = await fetch(`${baseUrl}${path}`, { headers, cache: "no-store" });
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
      response = await fetch(`${baseUrl}${path}`, {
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

    // shortcut: routes /admin/* ci-dessous absentes de l'API (lectures du back-office, inscriptions,
    // check-in, seeding, planning, import fichier, Pick'em, litiges) ; à brancher quand Martin les publie
    overview: () => read<AdminOverview>("/admin/overview"),
    listTournaments: () => read<AdminTournamentSummary[]>("/admin/tournaments"),
    tournament: (id) => read<AdminTournamentDetail>(`/admin/tournaments/${enc(id)}`),

    async createTournament(input) {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/tournaments`, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
          cache: "no-store",
        });
      } catch {
        return { ok: false, message: MESSAGES.network };
      }
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) return { ok: false, message: errorMessage(response.status, body) };
      return { ok: true, tournament: body as CreatedTournament };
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
    setRegistrationStatus: (tournamentId, registrationId, status) =>
      write(
        "PATCH",
        `/admin/tournaments/${enc(tournamentId)}/registrations/${enc(registrationId)}`,
        { status },
      ),
    setCheckIn: (id, window) => write("PUT", `/admin/tournaments/${enc(id)}/check-in`, { window }),
    replaceAbsent: (id) => write("POST", `/admin/tournaments/${enc(id)}/check-in/replace-absent`),
    setSeeding: (id, mode, order) =>
      write("PUT", `/admin/tournaments/${enc(id)}/seeding`, { mode, order }, "Seeding enregistré."),
    scheduleMatch: (matchId, input) =>
      write("PATCH", `/admin/matches/${enc(matchId)}/schedule`, input),
    async recordResult(matchId, input, { bestOf, correction }) {
      if (input.outcome !== "score") {
        // shortcut: pas de route API pour forfait, disqualification et retard ; à brancher quand Martin la publie
        return {
          ok: false,
          message:
            "Forfait, disqualification et retard ne sont pas encore gérés par l'API : saisis le score.",
        };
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
    importRows: (id, kind, rows) =>
      write(
        "POST",
        `/admin/tournaments/${enc(id)}/imports`,
        { kind, rows },
        `${rows.length} lignes importées.`,
      ),
    undoImport: (importId) =>
      write("DELETE", `/admin/file-imports/${enc(importId)}`, undefined, "Import annulé."),

    predictionSettings: (id) =>
      read<PredictionSettings[]>(`/admin/tournaments/${enc(id)}/prediction-settings`),
    // shortcut: l'API ne stocke que le mode (barème non exposé) ; envoyer points et bonus quand la route existera
    savePredictionSettings: (settings) =>
      write(
        "PUT",
        `/stages/${enc(settings.stageId)}/prediction-mode`,
        {
          mode:
            settings.matchMode && settings.bracketMode
              ? "BOTH"
              : settings.bracketMode
                ? "BRACKET"
                : "MATCH",
        },
        "Mode de pronostic enregistré.",
      ),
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
    decideDispute: (id, input) =>
      write(
        "POST",
        `/admin/disputes/${enc(id)}/decision`,
        input,
        "Décision enregistrée, recalcul lancé.",
      ),

    // shortcut: pas de route d'état global du connecteur (quota, imports) ; à brancher quand elle existera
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
