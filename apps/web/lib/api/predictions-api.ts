import type {
  AuthUser,
  BracketMatch,
  FriendPrediction,
  BracketPickInput,
  LeaderboardEntry,
  LeaderboardResponse,
  LeaderboardScope,
  MatchCrowd,
  MyBracketPrediction,
  MyPrediction,
  MyPredictionEntry,
  MyPredictionsResponse,
  PredictionInput,
  TournamentCrowdResponse,
  TournamentFriendPredictionsResponse,
} from "@lislestart/shared";
import { MESSAGES, MOCK_SPECTATOR_ID } from "./auth-api";
import { mockTournamentData } from "./mock-tournaments";
import { isEliminationFormat } from "@/lib/tournament/format";
import { PublicApiError } from "./public-api";
import { apiFetch } from "./forward";

export interface PredictionsApi {
  crowd(tournamentId: string): Promise<MatchCrowd[]>;
  /** Demande une session : à n'appeler que pour un utilisateur connecté. */
  friends(tournamentId: string): Promise<TournamentFriendPredictionsResponse>;
  /** Classement des pronostiqueurs du tournoi (`GET /leaderboards?scope=tournament&id=…`). */
  leaderboard(tournamentId: string): Promise<LeaderboardEntry[]>;
  /** `GET /leaderboards?scope=…` ; `id` pour un tournoi ou un groupe. */
  leaderboards(scope: LeaderboardScope, id?: string): Promise<LeaderboardResponse>;
  /** Mes pronostics de match (`GET /predictions/me`), filtrés par tournoi si `tournamentId`. */
  mine(tournamentId?: string): Promise<MyPredictionEntry[]>;
  /** `PUT /matches/:id/prediction` : crée ou remplace mon pronostic. */
  predict(matchId: string, input: PredictionInput): Promise<WriteResult<MyPrediction>>;
  /** Mon arbre sur une phase (`GET /stages/:id/bracket-prediction`), null si aucun. */
  myBracket(stageId: string): Promise<MyBracketPrediction | null>;
  /** `PUT /stages/:id/bracket-prediction` : remplace tous mes choix de la phase. */
  saveBracket(
    stageId: string,
    picks: BracketPickInput[],
  ): Promise<WriteResult<MyBracketPrediction>>;
}

/** Résultat d'une écriture : `message` (et `field` si l'API le précise) s'affiche au formulaire. */
export type WriteResult<T> = { ok: true; data: T } | { ok: false; message: string; field?: string };

/** Refus de l'API (400 par champ, 409 verrouillé, 404) : son message en français fait foi. */
export function writeFailure(
  status: number | null,
  body: unknown,
): { ok: false; message: string; field?: string } {
  if (status === null) return { ok: false, message: MESSAGES.network };
  if (status === 401) return { ok: false, message: "Ta session a expiré : reconnecte-toi." };
  if (status === 429) return { ok: false, message: MESSAGES.tooMany };
  const b = body as {
    message?: unknown;
    errors?: { field?: unknown; message?: unknown }[];
  } | null;
  const first = b?.errors?.[0];
  const detail = first?.message ?? b?.message;
  if (status < 500 && typeof detail === "string") {
    return typeof first?.field === "string"
      ? { ok: false, message: detail, field: first.field }
      : { ok: false, message: detail };
  }
  return { ok: false, message: "Le serveur n'a pas pu enregistrer : réessaie dans un instant." };
}

export interface TournamentPredictions {
  crowd: MatchCrowd[] | null;
  /** null sans session ou si l'API ne répond pas. */
  friends: TournamentFriendPredictionsResponse | null;
  signedIn: boolean;
  /** Tournoi de la page : les actions de pronostic en ont besoin pour rafraîchir la page. */
  tournamentId: string;
  /** Mes pronostics de match sur ce tournoi (pré-remplissage) ; null sans session ou en panne. */
  mine: MyPredictionEntry[] | null;
  /** Mon arbre enregistré par phase (identifiant de phase → choix). */
  brackets?: Record<string, Record<string, string>>;
}

export function createHttpPredictionsApi(
  baseUrl: string,
  sessionCookie: string | null,
): PredictionsApi {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sessionCookie) headers.cookie = sessionCookie;

  async function get<T>(path: string): Promise<T> {
    let response: Response;
    try {
      response = await apiFetch(`${baseUrl}${path}`, { headers, cache: "no-store" });
    } catch {
      throw new PublicApiError(null);
    }
    if (!response.ok) throw new PublicApiError(response.status);
    return (await response.json()) as T;
  }

  /** 404 = « rien enregistré » pour mes pronostics : null plutôt qu'une erreur. */
  async function getOrNull<T>(path: string): Promise<T | null> {
    try {
      return await get<T>(path);
    } catch (error) {
      if (error instanceof PublicApiError && error.status === 404) return null;
      throw error;
    }
  }

  async function put<T>(path: string, payload: object): Promise<WriteResult<T>> {
    let response: Response;
    try {
      response = await apiFetch(`${baseUrl}${path}`, {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
        cache: "no-store",
      });
    } catch {
      return writeFailure(null, null);
    }
    const body: unknown = await response.json().catch(() => null);
    return response.ok ? { ok: true, data: body as T } : writeFailure(response.status, body);
  }
  const enc = encodeURIComponent;
  const leaderboards = (scope: LeaderboardScope, id?: string) => {
    const query = new URLSearchParams({ scope, ...(id ? { id } : {}) });
    return get<LeaderboardResponse>(`/leaderboards?${query.toString()}`);
  };
  return {
    async crowd(id) {
      return (await get<TournamentCrowdResponse>(`/tournaments/${enc(id)}/predictions/crowd`))
        .matches;
    },
    friends: (id) =>
      get<TournamentFriendPredictionsResponse>(`/tournaments/${enc(id)}/predictions/friends`),
    async leaderboard(id) {
      return (await leaderboards("tournament", id)).entries;
    },
    leaderboards,
    async mine(tournamentId) {
      const query = tournamentId ? `?tournamentId=${enc(tournamentId)}` : "";
      return (await get<MyPredictionsResponse>(`/predictions/me${query}`)).predictions;
    },
    predict: (matchId, input) => put(`/matches/${enc(matchId)}/prediction`, input),
    myBracket: (stageId) => getOrNull(`/stages/${enc(stageId)}/bracket-prediction`),
    saveBracket: (stageId, picks) => put(`/stages/${enc(stageId)}/bracket-prediction`, { picks }),
  };
}

function lockedMocks(tournamentId: string): BracketMatch[] {
  // Répartition simulée sur les arbres seulement : les poules (toutes jouées) ne la noieraient pas
  const stages = (mockTournamentData()[tournamentId]?.bracket ?? []).filter((stage) =>
    isEliminationFormat(stage.format),
  );
  return stages
    .flatMap((stage) => stage.rounds.flatMap((round) => round.matches))
    .filter(
      (m) =>
        m.status !== "scheduled" &&
        m.status !== "called" &&
        m.slots.length === 2 &&
        m.slots.every((s) => s.participantId && !s.isBye),
    );
}

// Pseudos inventés, ceux de la maquette du dashboard.
const MOCK_LEADERS: [string, string, number][] = [
  ["renard", "renard_bleu", 1240],
  ["mila", "Mila.K", 1185],
  ["zero", "zéro_tilt", 1120],
  [MOCK_SPECTATOR_ID, "Pacôme", 1090],
  ["byte", "byte_size", 1060],
];

const ids = (m: BracketMatch) => m.slots.map((s) => s.participantId ?? "");

// Saisies faites avec l'API simulée (clé « user:match ») : rangées sur globalThis, comme les
// sessions simulées, pour survivre aux rechargements de modules du serveur de développement.
const mockSaves = ((globalThis as { __seedlineMockPicks?: object }).__seedlineMockPicks ??= {
  picks: new Map<string, MyPredictionEntry>(),
  brackets: new Map<string, MyBracketPrediction>(),
}) as {
  picks: Map<string, MyPredictionEntry>;
  brackets: Map<string, MyBracketPrediction>;
};
const mockPicks = mockSaves.picks;
const mockBrackets = mockSaves.brackets;

function findMockMatch(matchId: string) {
  for (const [tournamentId, data] of Object.entries(mockTournamentData())) {
    for (const stage of data.bracket) {
      for (const round of stage.rounds) {
        const match = round.matches.find((m) => m.id === matchId);
        if (match) return { tournamentId, stageId: stage.id, round: round.round, match };
      }
    }
  }
  return null;
}

/** Mêmes règles que l'API : vainqueur du match, score possible en BO et cohérent avec lui. */
export function checkPrediction(
  match: BracketMatch,
  input: PredictionInput,
): { message: string; field: string } | null {
  const index = match.slots.findIndex((s) => s.participantId === input.winnerId);
  if (index < 0) return { field: "winnerId", message: "Ce participant ne joue pas ce match." };
  if (!input.score) return null;
  const needed = Math.ceil(match.bestOf / 2);
  const [a, b] = input.score;
  const winner = index === 0 ? a : b;
  const loser = index === 0 ? b : a;
  if (winner !== needed || loser >= needed) {
    return {
      field: "score",
      message: `En BO${match.bestOf}, le vainqueur gagne ${needed} manche${needed > 1 ? "s" : ""} et l'autre moins.`,
    };
  }
  return null;
}

/**
 * `me` : utilisateur connecté. Le spectateur simulé (Pacôme) est dans le groupe « LAN du jeudi »
 * avec deux amis ; tout autre compte (l'administrateur simulé) n'a ni groupe ni pronostic.
 */
export function createMockPredictionsApi(me: AuthUser | null = null): PredictionsApi {
  async function leaderboards(scope: LeaderboardScope, id?: string): Promise<LeaderboardResponse> {
    const entries = MOCK_LEADERS.map(([userId, displayName, points], i) => ({
      rank: i + 1,
      userId,
      displayName,
      points,
    }));
    const title =
      scope === "global"
        ? "Classement général"
        : scope === "tournament"
          ? (mockTournamentData()[id ?? ""]?.detail.name ?? "Tournoi")
          : "Groupe";
    const mine = entries.find((e) => e.userId === me?.id) ?? null;
    return { scope, title, entries, me: mine, participantCount: 1384 };
  }

  return {
    async crowd(tournamentId) {
      return lockedMocks(tournamentId).map((m, i): MatchCrowd => {
        const total = 1384 - i * 211;
        const first = Math.round((total * (72 - i * 9)) / 100);
        const [a = "", b = ""] = ids(m);
        const scores: [number, number][] = [
          [2, 0],
          [2, 1],
          [1, 2],
          [0, 2],
        ];
        const scorePercents = [41, 31, 18, 10];
        return {
          matchId: m.id,
          predictionCount: total,
          winners: [
            { participantId: a, count: first, percent: Math.round((first * 100) / total) },
            {
              participantId: b,
              count: total - first,
              percent: 100 - Math.round((first * 100) / total),
            },
          ],
          scores: scores.map((score, k) => ({
            score,
            percent: scorePercents[k] ?? 0,
            count: Math.round((total * (scorePercents[k] ?? 0)) / 100),
          })),
        };
      });
    },
    async friends(tournamentId) {
      if (!me) throw new PublicApiError(401);
      if (me.id !== MOCK_SPECTATOR_ID) {
        const matches = lockedMocks(tournamentId).map((m) => ({ matchId: m.id, predictions: [] }));
        return { groupNames: [], matches };
      }
      const pick = (
        userId: string,
        displayName: string,
        winnerId: string,
        score: [number, number],
      ): FriendPrediction => ({ userId, displayName, isMe: userId === me.id, winnerId, score });
      return {
        groupNames: ["LAN du jeudi"],
        matches: lockedMocks(tournamentId).map((m) => {
          const [a = "", b = ""] = ids(m);
          return {
            matchId: m.id,
            predictions: [
              pick(me.id, me.displayName, a, [2, 1]),
              pick("mila", "Mila.K", a, [2, 0]),
              pick("zero", "zéro_tilt", b, [1, 2]),
            ],
          };
        }),
      };
    },
    async leaderboard(tournamentId) {
      if (!mockTournamentData()[tournamentId]) throw new PublicApiError(404);
      return (await leaderboards("tournament", tournamentId)).entries;
    },
    leaderboards,
    async mine(tournamentId) {
      if (!me) throw new PublicApiError(401);
      return [...mockPicks]
        .filter(
          ([key, p]) =>
            key.startsWith(`${me.id}:`) && (!tournamentId || p.tournamentId === tournamentId),
        )
        .map(([, p]) => p);
    },
    async predict(matchId, input) {
      if (!me) return { ok: false, message: "Ta session a expiré : reconnecte-toi." };
      const found = findMockMatch(matchId);
      if (!found) return { ok: false, message: "Match introuvable." };
      const { match, tournamentId, stageId, round } = found;
      if (match.status !== "scheduled" && match.status !== "called") {
        return { ok: false, message: "Pronostic fermé : le match a commencé." };
      }
      const refused = checkPrediction(match, input);
      if (refused) return { ok: false, ...refused };
      const key = `${me.id}:${matchId}`;
      const now = new Date().toISOString();
      const entry: MyPredictionEntry = {
        tournamentId,
        stageId,
        round,
        matchId,
        number: match.number,
        bestOf: match.bestOf,
        status: match.status,
        participantIds: match.slots.map((s) => s.participantId),
        matchDate: match.scheduledAt,
        winnerId: input.winnerId,
        score: input.score,
        points: null,
        createdAt: mockPicks.get(key)?.createdAt ?? now,
        updatedAt: now,
        lock: {
          open: true,
          reason: null,
          locksAt: null,
          code: "OUVERT",
          lockAt: match.scheduledAt,
        },
      };
      mockPicks.set(key, entry);
      return { ok: true, data: entry };
    },
    async myBracket(stageId) {
      return me ? (mockBrackets.get(`${me.id}:${stageId}`) ?? null) : null;
    },
    async saveBracket(stageId, picks) {
      if (!me) return { ok: false, message: "Ta session a expiré : reconnecte-toi." };
      const now = new Date().toISOString();
      const key = `${me.id}:${stageId}`;
      const saved: MyBracketPrediction = {
        stageId,
        mode: "BOTH",
        lock: { open: true, reason: "OUVERT", lockAt: null },
        serverTime: now,
        picks,
        bracket: [],
        championId: null,
        completeness: {
          picked: picks.length,
          expected: picks.length,
          complete: true,
          missingMatchIds: [],
        },
        points: { total: null, max: 0, breakdown: [] },
        summary: { matchPoints: null, bracketPoints: null, total: null },
        warnings: [],
        createdAt: mockBrackets.get(key)?.createdAt ?? now,
        updatedAt: now,
      };
      mockBrackets.set(key, saved);
      return { ok: true, data: saved };
    },
  };
}
