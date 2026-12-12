import type { LeaderboardEntry } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { InviteLink } from "@/components/groups/group-dialogs";
import { SiteShell } from "@/components/site/site-shell";
import { SectionError } from "@/components/tournament/section";
import { TintedIcon } from "@/components/ui/icon";
import { PublicApiError } from "@/lib/api/public-api";
import { getCurrentUser, getGroupsApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";

export const metadata: Metadata = { title: "Groupe · Seedline" };
export const dynamic = "force-dynamic";

function Row({ entry, isMe }: { entry: LeaderboardEntry; isMe: boolean }) {
  return (
    <li
      className={cx(
        "flex min-h-14 items-center gap-3 rounded-control pr-4 pl-3",
        isMe && "border border-violet bg-violet-soft",
      )}
    >
      <span className="w-7 shrink-0 text-right type-mono-s text-fg-muted">
        <span className="sr-only">Rang </span>
        {entry.rank}
      </span>
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-full border border-violet bg-violet-soft type-label text-violet-text"
      >
        {entry.displayName.charAt(0).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1 truncate type-body-m-strong text-fg">
        {entry.displayName}
        {isMe && " (moi)"}
      </span>
      <span className="type-mono-s whitespace-nowrap text-fg">
        {entry.points.toLocaleString("fr-FR")}
        <span className="sr-only"> points</span>
      </span>
    </li>
  );
}

type Props = { params: Promise<{ id: string }> };

export default async function GroupPage({ params }: Props) {
  const { id } = await params;
  if (!(await getCurrentUser()))
    redirect(`/connexion?suite=${encodeURIComponent(`/groupes/${id}`)}`);

  const api = await getGroupsApi();
  let board;
  try {
    board = await api.leaderboard(id);
  } catch (error) {
    // Non-membre : même réponse qu'un groupe inexistant, l'existence du groupe ne fuit pas
    if (error instanceof PublicApiError && (error.status === 403 || error.status === 404)) {
      notFound();
    }
    board = null;
  }
  const group = (await api.mine().catch(() => [])).find((g) => g.id === id);
  // Le moi hors du top 10 est ajouté en fin de liste, comme sur mobile
  const rows =
    board?.me && !board.entries.some((e) => e.userId === board.me?.userId)
      ? [...board.entries, board.me]
      : (board?.entries ?? []);

  return (
    <SiteShell>
      <nav aria-label="Fil d'Ariane">
        <ol className="flex items-center gap-1.5 type-body-m">
          <li>
            <Link href="/groupes" className="text-fg-muted hover:text-fg">
              Groupes
            </Link>
          </li>
          <li aria-hidden="true">
            <TintedIcon name="chevron-right" size={14} className="block text-fg-muted" />
          </li>
          <li aria-current="page" className="type-body-m-strong text-fg-secondary">
            {board?.title ?? group?.name ?? "Groupe"}
          </li>
        </ol>
      </nav>

      <div className="flex flex-col gap-1">
        <h1 className="type-display-xl break-words text-fg">
          {board?.title ?? group?.name ?? "Groupe"}
        </h1>
        {board && (
          <p className="type-body-m text-fg-muted">{plural(board.participantCount, "membre")}</p>
        )}
      </div>

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <section
          aria-labelledby="classement"
          className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-card border border-line bg-surface px-6 py-5.5"
        >
          <h2 id="classement" className="pb-2 type-headline text-fg">
            Classement du groupe
          </h2>
          {board === null ? (
            <SectionError what="le classement" />
          ) : (
            <ol className="flex flex-col gap-1.5">
              {rows.map((entry) => (
                <Row key={entry.userId} entry={entry} isMe={entry.userId === board.me?.userId} />
              ))}
            </ol>
          )}
          <p className="pt-2 type-caption text-fg-muted">
            Points des pronostics et des Pick&apos;em résolus, tous tournois confondus.
          </p>
        </section>

        {group && (
          <section
            aria-labelledby="inviter"
            className="flex flex-col gap-3 rounded-card border border-line bg-surface px-6 py-5.5 lg:w-85"
          >
            <h2 id="inviter" className="type-headline text-fg">
              Inviter des amis
            </h2>
            <InviteLink code={group.inviteCode} />
          </section>
        )}
      </div>
    </SiteShell>
  );
}
