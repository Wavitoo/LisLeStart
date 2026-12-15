import type { LeaderboardResponse, LeaderboardScope } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { LeaderRow } from "@/components/groups/leader-row";
import { SiteShell } from "@/components/site/site-shell";
import { EmptyState, SectionError } from "@/components/tournament/section";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/field";
import { getCurrentUser, getGroupsApi, getPredictionsApi, getPublicApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";

export const metadata: Metadata = { title: "Classements · Seedline" };
export const dynamic = "force-dynamic";

const SCOPES: { key: string; scope: LeaderboardScope; label: string }[] = [
  { key: "general", scope: "global", label: "Général" },
  { key: "tournoi", scope: "tournament", label: "Par tournoi" },
  { key: "groupe", scope: "group", label: "Mes groupes" },
];

type Props = { searchParams: Promise<{ portee?: string; id?: string }> };

/**
 * Classements des pronostiqueurs (maquette « Classements ») : général, par tournoi, par groupe.
 * La portée est un lien et le choix du tournoi ou du groupe un formulaire GET : tout marche sans
 * JavaScript et chaque vue a son adresse.
 */
export default async function LeaderboardsPage({ searchParams }: Props) {
  const params = await searchParams;
  const current = SCOPES.find((s) => s.key === params.portee) ?? SCOPES[0]!;
  const user = await getCurrentUser();

  // Choix possibles pour la portée courante (tournois publics ou mes groupes)
  let choices: { id: string; name: string }[] = [];
  if (current.scope === "tournament") {
    choices = (
      await getPublicApi()
        .list()
        .catch(() => [])
    ).map((t) => ({ id: t.id, name: t.name }));
  } else if (current.scope === "group" && user) {
    choices = await (await getGroupsApi()).mine().catch(() => []);
  }
  const id = current.scope === "global" ? undefined : (params.id ?? choices[0]?.id);

  let board: LeaderboardResponse | null | "none" = "none";
  if (current.scope === "global" || id) {
    board = await (await getPredictionsApi()).leaderboards(current.scope, id).catch(() => null);
  }
  const rows =
    board &&
    board !== "none" &&
    board.me &&
    !board.entries.some((e) => e.userId === board.me?.userId)
      ? [...board.entries, board.me]
      : board && board !== "none"
        ? board.entries
        : [];

  return (
    <SiteShell>
      <div className="flex flex-col gap-1">
        <h1 className="type-display-xl text-fg">Classements</h1>
        <p className="type-body-m text-fg-muted">
          Les meilleurs pronostiqueurs, au général, par tournoi ou entre amis.
        </p>
      </div>

      <nav aria-label="Portée du classement">
        <ul className="flex w-fit flex-wrap gap-0.5 rounded-control bg-sidebar p-0.75">
          {SCOPES.map((s) => (
            <li key={s.key}>
              <Link
                href={`/classements?portee=${s.key}`}
                aria-current={s.key === current.key ? "page" : undefined}
                className={cx(
                  "flex h-11 items-center rounded-nav border border-transparent px-4 type-body-m-strong text-fg-muted",
                  s.key === current.key && "border-line-strong bg-raised text-fg shadow-md",
                )}
              >
                {s.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {current.scope === "group" && !user ? (
        <EmptyState>
          <Link
            href="/connexion?suite=/classements?portee=groupe"
            className="text-lime-text underline"
          >
            Connecte-toi
          </Link>{" "}
          pour voir le classement de tes groupes d&apos;amis.
        </EmptyState>
      ) : current.scope !== "global" && choices.length === 0 ? (
        <EmptyState>
          {current.scope === "group" ? (
            <>
              Tu n&apos;es dans aucun groupe :{" "}
              <Link href="/groupes" className="text-lime-text underline">
                crée ou rejoins un groupe
              </Link>
              .
            </>
          ) : (
            "Aucun tournoi public pour le moment."
          )}
        </EmptyState>
      ) : (
        <section aria-labelledby="classement" className="flex max-w-3xl flex-col gap-4">
          {current.scope !== "global" && (
            <form method="get" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="portee" value={current.key} />
              <label className="flex min-w-64 flex-1 flex-col gap-1.5">
                <span className="type-label text-fg-secondary">
                  {current.scope === "group" ? "Groupe" : "Tournoi"}
                </span>
                <select name="id" defaultValue={id} className={cx(controlClass, "type-body-m")}>
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" variant="secondary">
                Afficher
              </Button>
            </form>
          )}
          <h2 id="classement" className="type-display-m text-fg">
            {board && board !== "none" ? board.title : current.label}
          </h2>
          {board === null || board === "none" ? (
            <SectionError what="le classement" />
          ) : rows.length === 0 ? (
            <EmptyState>Personne n&apos;a encore marqué de points ici.</EmptyState>
          ) : (
            <>
              {board.me && (
                <p className="type-body-m text-fg-secondary">
                  Ma position :{" "}
                  <span className="type-mono-s text-fg">
                    {board.me.rank}
                    {board.me.rank === 1 ? "er" : "e"}
                  </span>{" "}
                  sur {board.participantCount.toLocaleString("fr-FR")}
                </p>
              )}
              <ol className="flex flex-col gap-1">
                {rows.map((entry) => (
                  <LeaderRow
                    key={entry.userId}
                    entry={entry}
                    isMe={entry.userId === board.me?.userId}
                  />
                ))}
              </ol>
            </>
          )}
        </section>
      )}
    </SiteShell>
  );
}
