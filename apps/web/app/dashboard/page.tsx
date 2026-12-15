import type { Metadata } from "next";
import Link from "next/link";
import { SiteShell } from "@/components/site/site-shell";
import { EmptyState, SectionError } from "@/components/tournament/section";
import { Chip } from "@/components/ui/chip";
import { TintedIcon } from "@/components/ui/icon";
import { getPublicApi } from "@/lib/api/server";
import { formatDateRange, tournamentStatus } from "@/lib/tournament/format";

export const metadata: Metadata = { title: "Dashboard · Seedline" };
export const dynamic = "force-dynamic";

/** Choix du tournoi à projeter : le dashboard plein écran existe par tournoi (`/tournois/:id/direct`). */
export default async function DashboardIndexPage() {
  const list = await getPublicApi()
    .list()
    .catch(() => null);
  const now = Date.now();
  // En direct d'abord, puis à venir ; les tournois terminés n'ont plus rien à projeter
  const shown = (list ?? [])
    .map((t) => ({ t, status: tournamentStatus(t, now) }))
    .filter(({ status }) => status !== "done")
    .sort((a, b) => Number(b.status === "live") - Number(a.status === "live"));

  return (
    <SiteShell>
      <div className="flex flex-col gap-1">
        <h1 className="type-display-xl text-fg">Dashboard</h1>
        <p className="type-body-m text-fg-muted">
          Choisis un tournoi à projeter en plein écran : match en cours, arbre ou classement, top
          pronostiqueurs, prochains matchs.
        </p>
      </div>
      {list === null ? (
        <SectionError what="les tournois" />
      ) : shown.length === 0 ? (
        <EmptyState>Aucun tournoi en cours ou à venir.</EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map(({ t, status }) => (
            <li key={t.id}>
              <Link
                href={`/tournois/${encodeURIComponent(t.id)}/direct`}
                className="flex h-full flex-col gap-3 rounded-card border border-line bg-surface px-6 py-5 hover:border-lime-line"
              >
                <span className="flex items-center gap-2">
                  {status === "live" ? <Chip variant="live">En direct</Chip> : <Chip>À venir</Chip>}
                </span>
                <span className="type-headline text-fg">{t.name}</span>
                <span className="type-caption text-fg-muted">
                  {t.game} · {formatDateRange(t.startsAt, t.endsAt)}
                </span>
                <span className="flex items-center gap-2 type-label text-lime-text">
                  <TintedIcon name="expand" size={16} />
                  Ouvrir le dashboard
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SiteShell>
  );
}
