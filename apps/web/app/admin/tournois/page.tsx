import type { Source } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { nextEdition } from "@/lib/api/admin-api";
import { duplicateTournament } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import {
  AdminPageHeader,
  DataTable,
  Empty,
  LinkButton,
  Unavailable,
} from "@/components/admin/admin-page";
import { Chip } from "@/components/ui/chip";
import { controlClass } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { getAdminApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";
import {
  formatDateRange,
  sourceLabel,
  tournamentStatus,
  type TournamentStatus,
} from "@/lib/tournament/format";

export const metadata: Metadata = { title: "Tournois · Seedline admin" };

const STATUS_LABELS: Record<TournamentStatus, string> = {
  live: "En direct",
  upcoming: "À venir",
  done: "Terminé",
};
const SOURCES: Source[] = ["internal", "file_import", "startgg"];

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function AdminTournamentsPage({ searchParams }: Props) {
  const params = await searchParams;
  const pick = (key: string) => (typeof params[key] === "string" ? params[key] : "");
  const filters = { statut: pick("statut"), source: pick("source"), jeu: pick("jeu") };

  const api = await getAdminApi();
  const [tournaments, games] = await Promise.all([api.listTournaments(), api.listGames()]);
  const now = Date.now();
  // shortcut: filtrage côté Next sur la liste complète, à passer en paramètres d'API au-delà de quelques centaines de tournois
  const visible = (tournaments ?? [])
    .filter((t) => !filters.statut || tournamentStatus(t, now) === filters.statut)
    .filter((t) => !filters.source || t.source === filters.source)
    .filter((t) => !filters.jeu || t.gameId === filters.jeu)
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt));

  const select = (name: string, label: string, options: [string, string][]) => (
    <div className="flex min-w-44 flex-col gap-1.5">
      <label htmlFor={`filtre-${name}`} className="type-label text-fg-secondary">
        {label}
      </label>
      <select
        id={`filtre-${name}`}
        name={name}
        defaultValue={filters[name as keyof typeof filters]}
        className={cx(controlClass, "type-body-m")}
      >
        <option value="">Tous</option>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Tournois"
        intro="Tournois internes et importés. Les tournois importés sont en lecture seule."
        actions={
          <>
            <LinkButton href="/admin/imports">Importer</LinkButton>
            <LinkButton href="/admin/tournois/nouveau" variant="primary">
              Créer un tournoi
            </LinkButton>
          </>
        }
      />

      <form
        method="get"
        role="search"
        aria-label="Filtrer les tournois"
        className="flex flex-wrap items-end gap-4 rounded-card border border-line bg-surface p-5"
      >
        {select("statut", "Statut", Object.entries(STATUS_LABELS))}
        {select(
          "source",
          "Source",
          SOURCES.map((source) => [source, sourceLabel(source)]),
        )}
        {select(
          "jeu",
          "Jeu",
          (games ?? []).map((game) => [game.id, game.name]),
        )}
        <button
          type="submit"
          className="h-11 rounded-control border-2 border-line-strong px-5.5 type-label text-fg"
        >
          Filtrer
        </button>
        {(filters.statut || filters.source || filters.jeu) && (
          <Link href="/admin/tournois" className="flex h-11 items-center type-label text-lime-text">
            Effacer les filtres
          </Link>
        )}
      </form>

      {tournaments === null ? (
        <Unavailable what="les tournois" />
      ) : visible.length === 0 ? (
        <Empty>Aucun tournoi ne correspond à ces filtres.</Empty>
      ) : (
        <>
          <p role="status" className="type-body-s text-fg-muted">
            {plural(visible.length, "tournoi")}
          </p>
          <DataTable caption="Tournois">
            <thead>
              <tr>
                <th scope="col">Tournoi</th>
                <th scope="col">Dates</th>
                <th scope="col">Statut</th>
                <th scope="col">Source</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((tournament) => {
                const manage = `/admin/tournois/${encodeURIComponent(tournament.id)}`;
                return (
                  <tr key={tournament.id}>
                    <td>
                      <Link
                        href={manage}
                        className="type-body-m-strong underline-offset-2 hover:underline"
                      >
                        {tournament.name}
                      </Link>
                      <span className="block type-caption text-fg-muted">
                        {tournament.game} · {plural(tournament.participantCount, "inscrit")}
                      </span>
                    </td>
                    <td className="whitespace-nowrap">
                      {formatDateRange(tournament.startsAt, tournament.endsAt)}
                    </td>
                    <td>{STATUS_LABELS[tournamentStatus(tournament, now)]}</td>
                    <td>
                      <span className="flex flex-col items-start gap-1">
                        {sourceLabel(tournament.source)}
                        {tournament.readOnly && (
                          <Chip icon={<Icon name="lock" size={14} />} className="type-caption">
                            Lecture seule
                          </Chip>
                        )}
                      </span>
                    </td>
                    <td>
                      <div className="flex flex-wrap items-start gap-2">
                        <LinkButton href={manage} variant="small">
                          {tournament.readOnly ? "Consulter" : "Modifier"}
                          <span className="sr-only"> {tournament.name}</span>
                        </LinkButton>
                        <LinkButton
                          href={`/tournois/${encodeURIComponent(tournament.id)}`}
                          variant="small"
                        >
                          Ouvrir
                          <span className="sr-only"> la page publique de {tournament.name}</span>
                        </LinkButton>
                        {tournament.sourceUrl && (
                          <LinkButton href={tournament.sourceUrl} variant="small" external>
                            Source
                          </LinkButton>
                        )}
                        {!tournament.readOnly && (
                          <ActionForm
                            action={duplicateTournament}
                            hidden={{ tournamentId: tournament.id, ...nextEdition(tournament) }}
                            submitLabel={
                              <>
                                Dupliquer<span className="sr-only"> {tournament.name}</span>
                              </>
                            }
                            pendingLabel="Duplication…"
                            variant="small"
                          />
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        </>
      )}
    </div>
  );
}
