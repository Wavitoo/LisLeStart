import type { BracketStage, MyPredictionEntry, TournamentSummary } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SiteShell } from "@/components/site/site-shell";
import { EmptyState, SectionError } from "@/components/tournament/section";
import { Chip } from "@/components/ui/chip";
import { Icon } from "@/components/ui/icon";
import { formatDateTime } from "@/lib/admin/paris-time";
import { getCurrentUser, getPredictionsApi, getPublicApi } from "@/lib/api/server";
import { plural } from "@/lib/plural";
import { matchName, pickLabel, tournamentStatus } from "@/lib/tournament/format";

export const metadata: Metadata = { title: "Mes pronostics · Seedline" };
export const dynamic = "force-dynamic";

const th = "px-3 py-2 text-left type-overline text-fg-muted";
const td = "border-t border-line px-3 py-2.5";

/** État d'un pronostic : une icône et un mot, jamais la couleur seule. */
function PickStatus({ entry }: { entry: MyPredictionEntry }) {
  if (entry.lock.open) return <Chip variant="predict">Modifiable</Chip>;
  if (entry.points === null) return <Chip icon={<Icon name="lock" size={14} />}>Verrouillé</Chip>;
  return entry.points > 0 ? (
    <Chip variant="success" icon="✓">
      Prono juste
    </Chip>
  ) : (
    <Chip variant="alert" icon="✕">
      Prono faux
    </Chip>
  );
}

interface TournamentPicks {
  tournament: TournamentSummary;
  stages: BracketStage[];
  mine: MyPredictionEntry[];
}

/** Nom d'un participant d'après l'arbre ; l'identifiant brut si l'arbre est indisponible. */
function nameIn(stages: BracketStage[], id: string | null) {
  if (!id) return "À déterminer";
  for (const round of stages.flatMap((s) => s.rounds)) {
    for (const m of round.matches) {
      const slot = m.slots.find((s) => s.participantId === id);
      if (slot?.name) return slot.name;
    }
  }
  return id;
}

function roundOf(stages: BracketStage[], matchId: string) {
  for (const round of stages.flatMap((s) => s.rounds)) {
    const match = round.matches.find((m) => m.id === matchId);
    if (match) return { round, match };
  }
  return null;
}

/** Mes pronostics, et les matchs encore ouverts que je n'ai pas pronostiqués. */
export default async function MyPredictionsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/connexion?suite=/pronostics");

  const api = await getPredictionsApi();
  const publicApi = getPublicApi();
  const [mine, list] = await Promise.all([
    api.mine().catch(() => null),
    publicApi.list().catch(() => null),
  ]);
  const now = Date.now();
  const ids = new Set([
    ...(mine ?? []).map((p) => p.tournamentId),
    ...(list ?? []).filter((t) => tournamentStatus(t, now) !== "done").map((t) => t.id),
  ]);
  // Arbres et répartition (verrouillage) de chaque tournoi concerné, en parallèle
  const tournaments: (TournamentPicks & { locked: string[] | null })[] = await Promise.all(
    [...ids].map(async (id) => {
      const [detail, stages, crowd] = await Promise.all([
        publicApi.tournament(id).catch(() => null),
        publicApi.bracket(id).catch(() => [] as BracketStage[]),
        api.crowd(id).catch(() => null),
      ]);
      const tournament =
        detail ?? list?.find((t) => t.id === id) ?? ({ id, name: "Tournoi" } as TournamentSummary);
      return {
        tournament,
        stages,
        mine: (mine ?? []).filter((p) => p.tournamentId === id),
        locked: crowd?.map((c) => c.matchId) ?? null,
      };
    }),
  );
  const todo = tournaments.flatMap((t) =>
    t.stages.flatMap((stage) =>
      stage.rounds.flatMap((round) =>
        round.matches
          .filter((match) => pickLabel(match, t.locked, t.mine) === "À pronostiquer")
          .map((match) => ({ tournament: t.tournament, round, match })),
      ),
    ),
  );

  return (
    <SiteShell>
      <div className="flex flex-col gap-1">
        <h1 className="type-display-xl text-fg">Mes pronostics</h1>
        <p className="type-body-m text-fg-muted">
          Les matchs qui t&apos;attendent, puis tes choix et les points gagnés.
        </p>
      </div>

      <section aria-labelledby="a-pronostiquer" className="flex flex-col gap-4">
        <h2 id="a-pronostiquer" className="type-display-m text-fg">
          À pronostiquer{" "}
          <span className="type-body-m text-fg-muted">
            ({plural(todo.length, "match", "matchs")})
          </span>
        </h2>
        {todo.length === 0 ? (
          <EmptyState>Aucun match ouvert sans pronostic de ta part. Reviens bientôt !</EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {todo.map(({ tournament, round, match }) => (
              <li
                key={match.id}
                className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4"
              >
                <span className="type-caption text-fg-muted">
                  {tournament.name} · {matchName(round, match)}
                  {match.scheduledAt && ` · ${formatDateTime(match.scheduledAt)}`}
                </span>
                <span className="type-body-m-strong text-fg">
                  {match.slots.map((s) => s.name).join(" contre ")}
                </span>
                <Link
                  href={`/tournois/${encodeURIComponent(tournament.id)}#arbre`}
                  className="self-start text-lime-text underline underline-offset-2"
                >
                  Pronostiquer
                  <span className="sr-only">
                    {" "}
                    {match.slots.map((s) => s.name).join(" contre ")}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="mes-choix" className="flex flex-col gap-4">
        <h2 id="mes-choix" className="type-display-m text-fg">
          Mes choix
        </h2>
        {mine === null ? (
          <SectionError what="tes pronostics" />
        ) : mine.length === 0 ? (
          <EmptyState>
            Tu n&apos;as encore rien pronostiqué : ouvre un match à venir depuis la page d&apos;un
            tournoi.
          </EmptyState>
        ) : (
          tournaments
            .filter((t) => t.mine.length > 0)
            .map(({ tournament, stages, mine: picks }) => (
              <div key={tournament.id} className="overflow-x-auto">
                <table className="w-full min-w-xl border-collapse">
                  <caption className="pb-2 text-left">
                    <Link
                      href={`/tournois/${encodeURIComponent(tournament.id)}`}
                      className="type-headline text-fg underline-offset-2 hover:underline"
                    >
                      {tournament.name}
                    </Link>
                    <span className="type-caption text-fg-muted">
                      {" "}
                      · {plural(picks.length, "pronostic")}
                    </span>
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" className={th}>
                        Match
                      </th>
                      <th scope="col" className={th}>
                        Mon choix
                      </th>
                      <th scope="col" className={th}>
                        État
                      </th>
                      <th scope="col" className={`${th} text-right`}>
                        Points
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {picks.map((entry) => {
                      const found = roundOf(stages, entry.matchId);
                      return (
                        <tr key={entry.matchId}>
                          <th scope="row" className={`${td} text-left type-body-m-strong`}>
                            {found
                              ? matchName(found.round, found.match)
                              : `Tour ${entry.round} · match ${entry.number}`}
                            <span className="block type-caption font-normal text-fg-muted">
                              {entry.participantIds
                                .map((id) => nameIn(stages, id))
                                .join(" contre ")}
                            </span>
                          </th>
                          <td className={td}>
                            {nameIn(stages, entry.winnerId)}
                            {entry.score && (
                              <span className="type-mono-s"> {entry.score.join("-")}</span>
                            )}
                          </td>
                          <td className={td}>
                            <PickStatus entry={entry} />
                          </td>
                          <td className={`${td} text-right type-mono-s`}>
                            {entry.points === null ? "—" : `${entry.points} pts`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))
        )}
      </section>
    </SiteShell>
  );
}
