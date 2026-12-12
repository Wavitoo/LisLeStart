/*
 * Règles des badges, sans accès à la base : l'historique résolu de l'utilisateur en entrée, l'état
 * de chaque badge en sortie. Rien n'est stocké : un recalcul en cascade (ADR 0005) met donc les
 * badges à jour tout seul.
 */

/** Pronostic ou réponse Pick'em résolu, daté du début du match (ou de la clôture de la question). */
export interface ResolvedPick {
  tournamentId: string;
  at: Date;
  points: number;
}

/** Tournoi terminé que l'utilisateur finit premier des pronostiqueurs (ex æquo compris). */
export interface TournamentWin {
  tournamentId: string;
  tournamentName: string;
  at: Date;
}

export interface BadgeHistory {
  predictions: ResolvedPick[];
  pickems: ResolvedPick[];
  wins: TournamentWin[];
}

export interface BadgeState {
  id: string;
  name: string;
  description: string;
  /** Tournoi concerné (Meilleur pronostiqueur), sinon null. */
  tournamentName: string | null;
  earnedAt: Date | null;
  progress: number;
  target: number;
}

// TODO(backend): badges affichés par le web mais pas encore calculés ici : exact-5 (Œil de lynx,
// 5 scores exacts), perfect-bracket (Arbre parfait), group-5 (Rassembleur, groupe de 5 membres).
// Simulés dans apps/web/lib/api/profile-api.ts en attendant.

export interface PredictorStats {
  points: number;
  resolved: number;
  correct: number;
  bestStreak: number;
  currentStreak: number;
}

// shortcut: « juste » = points > 0 ; à revoir si le barème donne un jour des points à un prono faux
const isCorrect = (pick: ResolvedPick) => pick.points > 0;
const byDate = (a: ResolvedPick, b: ResolvedPick) => a.at.getTime() - b.at.getTime();

/** Badge à seuil : obtenu à la date du N-ième événement compté, progression plafonnée sinon. */
function threshold(
  id: string,
  name: string,
  description: string,
  target: number,
  dates: Date[],
): BadgeState {
  return {
    id,
    name,
    description,
    tournamentName: null,
    earnedAt: dates[target - 1] ?? null,
    progress: Math.min(dates.length, target),
    target,
  };
}

export function computeBadges({ predictions, pickems, wins }: BadgeHistory): {
  badges: BadgeState[];
  stats: PredictorStats;
} {
  const sorted = [...predictions].sort(byDate);

  // Séries de pronostics justes : date à laquelle chaque longueur est atteinte pour la première fois
  const streakReachedAt: Date[] = [];
  let streak = 0;
  for (const pick of sorted) {
    streak = isCorrect(pick) ? streak + 1 : 0;
    if (streak > streakReachedAt.length) streakReachedAt.push(pick.at);
  }

  const firstPickInTournament = new Map<string, Date>();
  for (const pick of sorted) {
    if (!firstPickInTournament.has(pick.tournamentId)) {
      firstPickInTournament.set(pick.tournamentId, pick.at);
    }
  }

  const correctPickems = pickems
    .filter(isCorrect)
    .sort(byDate)
    .map((pick) => pick.at);

  const topName = "Meilleur pronostiqueur";
  const topDescription = "1er d'un tournoi";
  // Un badge par tournoi gagné ; aucun gagné : un seul badge verrouillé
  const topPredictor: BadgeState[] =
    wins.length > 0
      ? [...wins]
          .sort((a, b) => a.at.getTime() - b.at.getTime())
          .map((win) => ({
            id: `top-predictor:${win.tournamentId}`,
            name: topName,
            description: topDescription,
            tournamentName: win.tournamentName,
            earnedAt: win.at,
            progress: 1,
            target: 1,
          }))
      : [threshold("top-predictor", topName, topDescription, 1, [])];

  const badges = [
    ...topPredictor,
    threshold("streak-5", "En feu", "Série de 5", 5, streakReachedAt),
    threshold("streak-10", "Inarrêtable", "Série de 10", 10, streakReachedAt),
    threshold("pickem-20", "Oracle du Pick'em", "20 Pick'em justes", 20, correctPickems),
    threshold("marathon-5", "Marathonien", "5 tournois pronostiqués", 5, [
      ...firstPickInTournament.values(),
    ]),
  ];

  const all = [...predictions, ...pickems];
  return {
    badges,
    stats: {
      points: all.reduce((sum, pick) => sum + pick.points, 0),
      resolved: predictions.length,
      correct: predictions.filter(isCorrect).length,
      bestStreak: streakReachedAt.length,
      currentStreak: streak,
    },
  };
}
