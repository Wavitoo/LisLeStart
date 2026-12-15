import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BadgeGrid } from "@/components/profile/badge-grid";
import { RecentPredictions } from "@/components/profile/recent-predictions";
import { titleLabel } from "@/components/profile/badge-format";
import { TitleForm } from "@/components/profile/title-form";
import { SiteShell } from "@/components/site/site-shell";
import { SectionError } from "@/components/tournament/section";
import { TintedIcon } from "@/components/ui/icon";
import { getCurrentUser, getProfileApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";

export const metadata: Metadata = { title: "Badges et titres · Seedline" };
export const dynamic = "force-dynamic";

const ROLE_LABELS = { admin: "Administrateur", player: "Joueur", spectator: "Spectateur" };

function Stat({
  icon,
  label,
  value,
  detail,
}: Record<"icon" | "label" | "value" | "detail", string>) {
  return (
    <div className="flex flex-col gap-1.5 rounded-card border border-line bg-surface px-6 py-4.5">
      <dt className="flex items-center gap-2 type-body-s text-fg-muted">
        <TintedIcon name={icon} size={18} className="text-lime-line" />
        {label}
      </dt>
      <dd className="font-mono text-[2.125rem] leading-[1.1] font-bold text-fg">{value}</dd>
      <dd className="type-caption text-fg-muted">{detail}</dd>
    </div>
  );
}

/** Profil « Badges et titres » (maquette Profil — badges et titres), pour l'utilisateur connecté. */
export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/connexion?suite=/profil");
  const profile = await (await getProfileApi()).profile();
  const { stats } = profile ?? {};

  return (
    <SiteShell>
      <div className="flex flex-wrap items-center gap-6">
        <span
          aria-hidden="true"
          className="flex size-24 shrink-0 items-center justify-center rounded-full border-2 border-violet bg-violet-soft type-display-l text-violet-text"
        >
          {user.displayName.charAt(0).toUpperCase()}
        </span>
        <div className="flex min-w-0 flex-col items-start gap-2">
          <h1 className="type-display-xl break-words text-fg">{user.displayName}</h1>
          {profile?.title && (
            <p className="inline-flex items-center gap-2 rounded-full bg-lime-soft py-1.5 pr-3.5 pl-3 type-body-m-strong text-lime-text">
              <TintedIcon name="crown" size={16} />
              <span className="sr-only">Titre :</span>
              {titleLabel(profile.title)}
            </p>
          )}
          <p className="type-body-s text-fg-muted">{ROLE_LABELS[user.role]}</p>
        </div>
      </div>

      {!profile || !stats ? (
        <SectionError what="tes badges" />
      ) : (
        <>
          {/* TODO(backend): rang et derniers pronostics simulés (API_MOCK) ; masqués tant que
              GET /me/profile ne renvoie pas rank et recentPredictions. */}
          <dl
            className={cx(
              "grid gap-4 sm:grid-cols-2",
              profile.rank ? "xl:grid-cols-4" : "xl:grid-cols-3",
            )}
          >
            <Stat
              icon="chart"
              label="Points"
              value={stats.points.toLocaleString("fr-FR")}
              detail="pronostics et Pick'em"
            />
            {profile.rank && (
              <Stat
                icon="trophy"
                label="Rang général"
                value={`${profile.rank.position}e`}
                detail={`sur ${plural(profile.rank.total, "pronostiqueur")}`}
              />
            )}
            <Stat
              icon="target"
              label="Réussite"
              value={
                stats.resolved ? `${Math.round((100 * stats.correct) / stats.resolved)} %` : "–"
              }
              detail={plural(stats.resolved, "pronostic")}
            />
            <Stat
              icon="flame"
              label="Meilleure série"
              value={String(stats.bestStreak)}
              detail={`actuelle : ${stats.currentStreak}`}
            />
          </dl>
          <div className="flex flex-col gap-6 xl:flex-row xl:items-start">
            <BadgeGrid badges={profile.badges} />
            <div className="flex flex-col gap-5 xl:w-85 xl:shrink-0">
              <TitleForm
                earned={profile.badges.filter((badge) => badge.earnedAt)}
                current={profile.title?.id ?? null}
              />
              {profile.recentPredictions && profile.recentPredictions.length > 0 && (
                <RecentPredictions predictions={profile.recentPredictions} />
              )}
            </div>
          </div>
        </>
      )}
    </SiteShell>
  );
}
