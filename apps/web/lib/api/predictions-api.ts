import type {
  AuthUser,
  BracketMatch,
  FriendPrediction,
  LeaderboardEntry,
  LeaderboardResponse,
  MatchCrowd,
  TournamentCrowdResponse,
  TournamentFriendPredictionsResponse,
} from "@lislestart/shared";
import { MOCK_SPECTATOR_ID } from "./auth-api";
import { mockTournamentData } from "./mock-tournaments";
import { PublicApiError } from "./public-api";

export interface PredictionsApi {
  crowd(tournamentId: string): Promise<MatchCrowd[]>;
  /** Demande une session : à n'appeler que pour un utilisateur connecté. */
  friends(tournamentId: string): Promise<TournamentFriendPredictionsResponse>;
  /** Classement des pronostiqueurs du tournoi (`GET /leaderboards?scope=tournament&id=…`). */
  leaderboard(tournamentId: string): Promise<LeaderboardEntry[]>;
}

export interface TournamentPredictions {
  crowd: MatchCrowd[] | null;
  /** null sans session ou si l'API ne répond pas. */
  friends: TournamentFriendPredictionsResponse | null;
  signedIn: boolean;
}

export function createHttpPredictionsApi(
  baseUrl: string,
  sessionCookie: string | null,
): PredictionsApi {
  async function get<T>(path: string): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        headers: sessionCookie ? { cookie: sessionCookie } : {},
        cache: "no-store",
      });
    } catch {
      throw new PublicApiError(null);
    }
    if (!response.ok) throw new PublicApiError(response.status);
    return (await response.json()) as T;
  }
  const base = (id: string) => `/tournaments/${encodeURIComponent(id)}/predictions`;
  return {
    async crowd(id) {
      return (await get<TournamentCrowdResponse>(`${base(id)}/crowd`)).matches;
    },
    friends: (id) => get<TournamentFriendPredictionsResponse>(`${base(id)}/friends`),
    async leaderboard(id) {
      const query = new URLSearchParams({ scope: "tournament", id });
      return (await get<LeaderboardResponse>(`/leaderboards?${query.toString()}`)).entries;
    },
  };
}

function lockedMocks(tournamentId: string): BracketMatch[] {
  const stages = mockTournamentData()[tournamentId]?.bracket ?? [];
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

/**
 * `me` : utilisateur connecté. Le spectateur simulé (Pacôme) est dans le groupe « LAN du jeudi »
 * avec deux amis ; tout autre compte (l'administrateur simulé) n'a ni groupe ni pronostic.
 */
export function createMockPredictionsApi(me: AuthUser | null = null): PredictionsApi {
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
      return MOCK_LEADERS.map(([userId, displayName, points], i) => ({
        rank: i + 1,
        userId,
        displayName,
        points,
      }));
    },
  };
}
