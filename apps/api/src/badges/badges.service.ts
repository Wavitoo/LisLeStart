import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import type { Badge, BadgeProgress, RecentPrediction, UserProfile } from "@lislestart/shared";
import { GroupsService } from "../groups/groups.service";
import { BadgesRepository, type RecentPredictionRow } from "./badges.repository";
import { computeBadges, type BadgeState } from "./badges.rules";

const RECENT_COUNT = 5;

/** « Pixel Fury – Échec et Mat » et « Pixel Fury 2 – 0 » (score du point de vue du choix). */
export function recentView(row: RecentPredictionRow): RecentPrediction {
  const [a, b] = row.teams.map((name) => name ?? "À déterminer");
  const winner = row.winnerIndex === 1 ? b : row.winnerIndex === 0 ? a : "Équipe retirée";
  const games = row.score?.split("-") ?? [];
  if (row.winnerIndex === 1) games.reverse();
  return {
    matchId: row.matchId,
    matchName: `${a} – ${b}`,
    pick: games.length === 2 ? `${winner} ${games[0]} – ${games[1]}` : winner!,
    correct: row.points > 0,
  };
}

const toView = (badge: BadgeState): BadgeProgress => ({
  ...badge,
  earnedAt: badge.earnedAt?.toISOString() ?? null,
});

@Injectable()
export class BadgesService {
  constructor(
    private readonly repository: BadgesRepository,
    @Optional() private readonly groups?: GroupsService,
  ) {}

  async profile(userId: string): Promise<UserProfile> {
    const [history, titleId, recent, ranking] = await Promise.all([
      this.repository.history(userId, new Date()),
      this.repository.titleOf(userId),
      this.repository.recentPredictions(userId, RECENT_COUNT),
      this.groups?.ranking({ scope: "global" }, userId, { limit: 1, offset: 0 }) ?? null,
    ]);
    const { badges, stats } = computeBadges(history);
    const views = badges.map(toView);
    // Un titre perdu après une correction de résultat n'est plus affiché
    const title = views.find((badge) => badge.id === titleId && badge.earnedAt) ?? null;
    const rank =
      ranking?.me && ranking.participantCount > 0
        ? { position: ranking.me.rank, total: ranking.participantCount }
        : null;
    return { title, stats, badges: views, rank, recentPredictions: recent.map(recentView) };
  }

  /** Badges obtenus seulement (contrat mobile, docs/mobile.md). */
  async earned(userId: string): Promise<Badge[]> {
    const { badges } = await this.profile(userId);
    return badges.flatMap(({ id, name, description, tournamentName, earnedAt }) =>
      earnedAt
        ? [
            {
              id,
              name,
              description: tournamentName ? `${description} : ${tournamentName}` : description,
              earnedAt,
            },
          ]
        : [],
    );
  }

  /** Choisit le titre affiché parmi les badges obtenus ; null retire le titre. */
  async setTitle(userId: string, badgeId: string | null): Promise<UserProfile> {
    if (badgeId !== null) {
      const { badges } = await this.profile(userId);
      if (!badges.some((badge) => badge.id === badgeId && badge.earnedAt)) {
        throw new BadRequestException(
          "Ce badge n'est pas encore obtenu : choisis un titre parmi tes badges débloqués.",
        );
      }
    }
    await this.repository.setTitle(userId, badgeId);
    return this.profile(userId);
  }
}
