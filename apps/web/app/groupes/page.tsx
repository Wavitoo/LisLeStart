import type { FriendGroup, LeaderboardResponse } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CreateGroupDialog, JoinGroupDialog } from "@/components/groups/group-dialogs";
import { SiteShell } from "@/components/site/site-shell";
import { SectionError } from "@/components/tournament/section";
import { Button } from "@/components/ui/button";
import { TintedIcon } from "@/components/ui/icon";
import { getCurrentUser, getGroupsApi } from "@/lib/api/server";
import { plural } from "@/lib/plural";

export const metadata: Metadata = { title: "Groupes · Seedline" };
export const dynamic = "force-dynamic";

const points = (n: number) => `${n.toLocaleString("fr-FR")} pts`;

function GroupCard({ group, board }: { group: FriendGroup; board: LeaderboardResponse | null }) {
  const leader = board?.entries[0];
  return (
    <li>
      <Link
        href={`/groupes/${group.id}`}
        className="flex h-full flex-col gap-3.5 rounded-card border border-line bg-surface px-6 py-5.5 hover:border-violet"
      >
        <span className="flex items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-control bg-raised">
            <TintedIcon name="users" size={22} className="text-fg-secondary" />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate type-headline text-fg">{group.name}</span>
            <span className="type-caption text-fg-muted">
              {plural(group.memberCount, "membre")}
            </span>
          </span>
        </span>
        {board?.me && (
          <span className="flex items-baseline gap-2">
            <span className="type-mono-l text-fg">
              {board.me.rank}
              {board.me.rank === 1 ? "er" : "e"}
            </span>
            <span className="type-body-s text-fg-muted">sur {board.participantCount}</span>
            <span className="sr-only">au classement du groupe</span>
          </span>
        )}
        <span aria-hidden="true" className="h-px bg-line" />
        <span className="flex items-center gap-2 type-caption text-fg-secondary">
          <TintedIcon name="crown" size={16} />
          <span className="flex-1">
            {leader ? `En tête : ${leader.displayName} · ${points(leader.points)}` : "Classement"}
          </span>
          <TintedIcon name="chevron-right" size={16} />
        </span>
      </Link>
    </li>
  );
}

type Props = { searchParams: Promise<{ code?: string | string[] }> };

export default async function GroupsPage({ searchParams }: Props) {
  const { code } = await searchParams;
  const inviteCode = typeof code === "string" ? code : "";
  if (!(await getCurrentUser())) {
    // Après connexion, retour sur le lien d'invitation lui-même
    const back = inviteCode ? `/groupes?code=${encodeURIComponent(inviteCode)}` : "/groupes";
    redirect(`/connexion?suite=${encodeURIComponent(back)}`);
  }

  const api = await getGroupsApi();
  const groups = await api.mine().catch(() => null);
  // Quelques groupes par personne : un classement par carte, chargés en parallèle
  const boards = await Promise.all(
    (groups ?? []).map((g) => api.leaderboard(g.id).catch(() => null)),
  );

  return (
    <SiteShell>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="type-display-xl break-words text-fg">Groupes</h1>
          <p className="type-body-m text-fg-muted">
            Des classements privés entre amis, avec les points de tes pronostics.
          </p>
        </div>
        <JoinGroupDialog
          initialCode={inviteCode}
          trigger={<Button variant="secondary">Rejoindre avec un code</Button>}
        />
        <CreateGroupDialog trigger={<Button variant="primary">Créer un groupe</Button>} />
      </div>

      {groups === null ? (
        <SectionError what="tes groupes" />
      ) : (
        <section aria-labelledby="mes-groupes">
          <h2 id="mes-groupes" className="sr-only">
            Mes groupes
          </h2>
          <ul className="grid gap-5 sm:grid-cols-[repeat(auto-fill,minmax(20rem,1fr))]">
            {groups.map((group, i) => (
              <GroupCard key={group.id} group={group} board={boards[i] ?? null} />
            ))}
            <li>
              <CreateGroupDialog
                trigger={
                  <button
                    type="button"
                    className="flex h-full min-h-45 w-full flex-col items-center justify-center gap-2.5 rounded-card border border-dashed border-line-strong py-6 hover:border-lime-line"
                  >
                    <TintedIcon name="plus" size={28} className="text-lime-text" />
                    <span className="type-body-m-strong text-lime-text">Créer un groupe</span>
                    <span className="type-caption text-fg-muted">
                      Invite tes amis par lien ou par code
                    </span>
                  </button>
                }
              />
            </li>
          </ul>
        </section>
      )}
    </SiteShell>
  );
}
