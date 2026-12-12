import type { BadgeProgress, RecentPrediction, UserProfile } from "@lislestart/shared";
import { MESSAGES } from "./auth-api";

export type SetTitleResult = { ok: true } | { ok: false; message: string };

/**
 * Profil de l'utilisateur connecté : badges, statistiques et titre affiché (`GET /me/profile`,
 * `PUT /me/title`, voir docs/web.md). HTTP vers l'API ou version simulée (API_MOCK=true).
 */
export interface ProfileApi {
  /** null si l'API ne répond pas ou refuse. */
  profile(): Promise<UserProfile | null>;
  setTitle(badgeId: string | null): Promise<SetTitleResult>;
}

export function createHttpProfileApi(baseUrl: string, sessionCookie: string | null): ProfileApi {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sessionCookie) headers.cookie = sessionCookie;

  return {
    async profile() {
      try {
        const response = await fetch(`${baseUrl}/me/profile`, { headers, cache: "no-store" });
        return response.ok ? ((await response.json()) as UserProfile) : null;
      } catch {
        return null;
      }
    },
    async setTitle(badgeId) {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/me/title`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ badgeId }),
          cache: "no-store",
        });
      } catch {
        return { ok: false, message: MESSAGES.network };
      }
      if (response.ok) return { ok: true };
      if (response.status === 401) {
        return { ok: false, message: "Ta session a expiré : reconnecte-toi puis réessaie." };
      }
      const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
      return {
        ok: false,
        message:
          response.status === 400 && typeof body?.message === "string"
            ? body.message
            : "Le titre n'a pas pu être enregistré : réessaie dans un instant.",
      };
    },
  };
}

const badge = (
  id: string,
  name: string,
  description: string,
  progress: number,
  target: number,
  earnedAt: string | null = null,
  tournamentName: string | null = null,
): BadgeProgress => ({ id, name, description, tournamentName, earnedAt, progress, target });

const recent = (
  n: number,
  matchName: string,
  pick: string,
  correct: boolean,
): RecentPrediction => ({
  matchId: `mock-match-${n}`,
  matchName,
  pick,
  correct,
});

/** Données fictives (aucune personne ni marque réelle) ; le titre choisi est gardé en mémoire. */
export function createMockProfileApi(): ProfileApi {
  // TODO(backend): Œil de lynx (exact-5), Arbre parfait (perfect-bracket) et Rassembleur (group-5)
  // sont simulés ici seulement. À calculer dans apps/api/src/badges/badges.rules.ts quand les
  // scores exacts, les pronostics d'arbre et les groupes d'amis existeront côté API.
  const badges = [
    badge("exact-5", "Œil de lynx", "5 scores exacts", 5, 5, "2026-11-21T20:00:00.000Z"),
    badge(
      "top-predictor:mock-1",
      "Meilleur pronostiqueur",
      "1er d'un tournoi",
      1,
      1,
      "2026-11-21T18:00:00.000Z",
      "Coupe d'automne",
    ),
    badge("streak-5", "En feu", "Série de 5", 5, 5, "2026-11-14T20:00:00.000Z"),
    badge("group-5", "Rassembleur", "Groupe de 5 membres", 5, 5, "2026-11-02T20:00:00.000Z"),
    badge("perfect-bracket", "Arbre parfait", "Tout l'arbre juste", 0, 1),
    badge("streak-10", "Inarrêtable", "Série de 10", 9, 10),
    badge("pickem-20", "Oracle du Pick'em", "20 Pick'em justes", 12, 20),
    badge("marathon-5", "Marathonien", "5 tournois pronostiqués", 3, 5),
  ];
  const recentPredictions = [
    recent(1, "Pixel Fury – Échec et Mat", "Pixel Fury 2 – 0", true),
    recent(2, "Team Orage – Les Grizzlis", "Les Grizzlis", false),
    recent(3, "Kraken Club – Nova 5", "Kraken Club", true),
    recent(4, "Les Hiboux – Brise-Glace", "Les Hiboux 2 – 0", true),
  ];
  // Sur globalThis, comme l'API simulée d'auth : page et action serveur ne partagent pas le module
  const store = globalThis as typeof globalThis & { __seedlineMockTitle?: string | null };
  if (store.__seedlineMockTitle === undefined) store.__seedlineMockTitle = "top-predictor:mock-1";
  const profile = (): UserProfile => ({
    title: badges.find((b) => b.id === store.__seedlineMockTitle) ?? null,
    stats: { points: 1090, resolved: 212, correct: 136, bestStreak: 9, currentStreak: 4 },
    badges,
    // TODO(backend): rank et recentPredictions sont simulés ; GET /me/profile ne les renvoie pas
    // encore (classement général et pronostics à brancher, voir UserProfile dans @lislestart/shared)
    rank: { position: 4, total: 312 },
    recentPredictions,
  });
  return {
    profile: async () => profile(),
    async setTitle(badgeId) {
      if (badgeId !== null && !badges.some((b) => b.id === badgeId && b.earnedAt)) {
        return { ok: false, message: "Ce badge n'est pas encore obtenu." };
      }
      store.__seedlineMockTitle = badgeId;
      return { ok: true };
    },
  };
}
