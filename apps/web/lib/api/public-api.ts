import type {
  BracketStage,
  ScheduledMatch,
  StageStandings,
  TournamentBracketResponse,
  TournamentDetail,
  TournamentListResponse,
  TournamentParticipantsResponse,
  TournamentSummary,
} from "@lislestart/shared";
import { mockTournamentData } from "./mock-tournaments";
import { apiFetch } from "./forward";

/**
 * Lecture publique d'un tournoi (sans session). Deux implémentations derrière la même interface :
 * HTTP vers l'API (contrat dans docs/web.md) et une version simulée (`API_MOCK=true`, jamais en
 * production). Chaque méthode lève une erreur si la donnée est indisponible : la page affiche
 * alors l'erreur dans la seule section concernée.
 */
export interface PublicApi {
  /** Tournois publics (`GET /tournaments`). */
  list(): Promise<TournamentSummary[]>;
  /** null : tournoi inexistant ou non public (404). */
  tournament(id: string): Promise<TournamentDetail | null>;
  bracket(id: string): Promise<BracketStage[]>;
  participants(id: string): Promise<TournamentParticipantsResponse>;
  schedule(id: string): Promise<ScheduledMatch[]>;
  standings(id: string): Promise<StageStandings[]>;
}

/** Match tel que le sert `GET /tournaments/:id/schedule` (#46, détail dans docs/schedule.md). */
interface ApiScheduledMatch {
  matchId: string;
  status: ScheduledMatch["status"];
  scheduledAt: string | null;
  station: { name: string } | null;
  participants: ({ teamId: string; name: string } | null)[];
}

export interface ApiSchedule {
  days: { rounds: { matches: ApiScheduledMatch[] }[] }[];
  unscheduled: ApiScheduledMatch[];
}

/**
 * Planning du web : les matchs planifiés de l'API (par horaire), complétés par l'arbre (étape,
 * tour, scores, vainqueur, emplacements à déterminer), que le planning ne porte pas.
 */
export function toScheduledMatches(
  schedule: ApiSchedule,
  stages: readonly BracketStage[],
): ScheduledMatch[] {
  const fromBracket = new Map(
    stages.flatMap((stage) =>
      stage.rounds.flatMap((round) =>
        round.matches.map((match) => [match.id, { stage, round, match }] as const),
      ),
    ),
  );
  return schedule.days
    .flatMap((day) => day.rounds.flatMap((round) => round.matches))
    .flatMap((m): ScheduledMatch[] => {
      const known = fromBracket.get(m.matchId);
      if (!m.scheduledAt) return [];
      return [
        {
          id: m.matchId,
          stageName: known?.stage.name ?? "",
          roundLabel: known?.round.label ?? "",
          scheduledAt: m.scheduledAt,
          station: m.station?.name ?? null,
          status: m.status,
          slots: m.participants.map((p, i) => {
            const slot = known?.match.slots[i];
            return {
              participantId: p?.teamId ?? null,
              name: p?.name ?? null,
              score: slot?.score ?? null,
              placeholder: slot?.placeholder ?? null,
            };
          }),
          winnerId: known?.match.winnerId ?? null,
        },
      ];
    });
}

export class PublicApiError extends Error {
  constructor(readonly status: number | null) {
    super(status ? `L'API a répondu ${status}` : "L'API ne répond pas");
    this.name = "PublicApiError";
  }
}

export function createHttpPublicApi(baseUrl: string): PublicApi {
  async function get<T>(path: string): Promise<T> {
    let response: Response;
    try {
      // Données en direct : pas de cache entre deux visites
      response = await apiFetch(`${baseUrl}${path}`, { cache: "no-store" });
    } catch {
      throw new PublicApiError(null);
    }
    if (!response.ok) throw new PublicApiError(response.status);
    return (await response.json()) as T;
  }
  const encoded = (id: string) => encodeURIComponent(id);

  return {
    async list() {
      return (await get<TournamentListResponse>("/tournaments")).tournaments;
    },
    async tournament(id) {
      try {
        return await get<TournamentDetail>(`/tournaments/${encoded(id)}`);
      } catch (error) {
        if (error instanceof PublicApiError && error.status === 404) return null;
        throw error;
      }
    },
    async bracket(id) {
      return (await get<TournamentBracketResponse>(`/tournaments/${encoded(id)}/bracket`)).stages;
    },
    participants: (id) =>
      get<TournamentParticipantsResponse>(`/tournaments/${encoded(id)}/participants`),
    async schedule(id) {
      const [schedule, bracket] = await Promise.all([
        get<ApiSchedule>(`/tournaments/${encoded(id)}/schedule`),
        get<TournamentBracketResponse>(`/tournaments/${encoded(id)}/bracket`),
      ]);
      return toScheduledMatches(schedule, bracket.stages);
    },
    async standings(id) {
      return (await get<{ stages: StageStandings[] }>(`/tournaments/${encoded(id)}/standings`))
        .stages;
    },
  };
}

/** Version simulée : mêmes types, données fictives (aucune personne ni marque réelle). */
export function createMockPublicApi(): PublicApi {
  const data = mockTournamentData();
  const find = (id: string) => {
    const tournament = data[id];
    if (!tournament) throw new PublicApiError(404);
    return tournament;
  };
  return {
    async list() {
      return Object.values(data).map(({ detail }) => detail);
    },
    async tournament(id) {
      return data[id]?.detail ?? null;
    },
    bracket: async (id) => find(id).bracket,
    participants: async (id) => find(id).participants,
    schedule: async (id) => find(id).schedule,
    standings: async (id) => find(id).standings,
  };
}
