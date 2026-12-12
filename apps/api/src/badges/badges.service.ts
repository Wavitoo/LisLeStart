import { BadRequestException, Injectable } from "@nestjs/common";
import type { Badge, BadgeProgress, UserProfile } from "@lislestart/shared";
import { BadgesRepository } from "./badges.repository";
import { computeBadges, type BadgeState } from "./badges.rules";

const toView = (badge: BadgeState): BadgeProgress => ({
  ...badge,
  earnedAt: badge.earnedAt?.toISOString() ?? null,
});

@Injectable()
export class BadgesService {
  constructor(private readonly repository: BadgesRepository) {}

  async profile(userId: string): Promise<UserProfile> {
    const [history, titleId] = await Promise.all([
      this.repository.history(userId, new Date()),
      this.repository.titleOf(userId),
    ]);
    const { badges, stats } = computeBadges(history);
    const views = badges.map(toView);
    // Un titre perdu après une correction de résultat n'est plus affiché
    const title = views.find((badge) => badge.id === titleId && badge.earnedAt) ?? null;
    return { title, stats, badges: views };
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
