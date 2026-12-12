import type { TournamentSummary } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import {
  AdminPageHeader,
  AdminPanel,
  Empty,
  LinkButton,
  Unavailable,
} from "@/components/admin/admin-page";
import { SyncChip } from "@/components/admin/sync-chip";
import { formatDateTime } from "@/lib/admin/paris-time";
import { getAdminApi } from "@/lib/api/server";
import { plural } from "@/lib/plural";
import { formatDateRange, sourceLabel, tournamentStatus } from "@/lib/tournament/format";

export const metadata: Metadata = { title: "Vue d'ensemble · Seedline admin" };

const manageHref = (id: string) => `/admin/tournois/${encodeURIComponent(id)}`;

export default async function AdminHomePage() {
  const overview = await (await getAdminApi()).overview();
  const now = overview ? Date.parse(overview.serverTime) : Date.now();
  const live = overview?.tournaments.filter((t) => tournamentStatus(t, now) === "live") ?? [];
  const upcoming =
    overview?.tournaments
      .filter((t) => tournamentStatus(t, now) === "upcoming")
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt)) ?? [];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Vue d'ensemble"
        intro="Ce qui demande ton attention maintenant."
        actions={
          <>
            <LinkButton href="/admin/imports">Importer</LinkButton>
            <LinkButton href="/admin/tournois/nouveau" variant="primary">
              Créer un tournoi
            </LinkButton>
          </>
        }
      />

      {!overview ? (
        <Unavailable what="la vue d'ensemble" />
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          <AdminPanel id="en-direct" title={`En direct · ${live.length}`}>
            <TournamentList items={live} empty="Aucun tournoi en cours." />
          </AdminPanel>

          <AdminPanel id="a-venir" title={`À venir · ${upcoming.length}`}>
            <TournamentList items={upcoming.slice(0, 5)} empty="Aucun tournoi à venir." />
          </AdminPanel>

          <AdminPanel
            id="resultats"
            title={`Résultats attendus · ${overview.awaitingResults.length}`}
            description="Matchs appelés ou en cours dont le résultat n'est pas encore saisi."
          >
            {overview.awaitingResults.length === 0 ? (
              <Empty>Aucun résultat en attente.</Empty>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {overview.awaitingResults.map((match) => (
                  <li key={match.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                    <span className="min-w-0 flex-1 type-body-m text-fg">
                      {match.slots.map((slot) => slot.name ?? "À déterminer").join(" contre ")}
                      <span className="block type-caption text-fg-muted">
                        {match.tournamentName} · {match.roundLabel}
                        {match.station ? ` · ${match.station}` : ""}
                      </span>
                    </span>
                    <Link
                      href={`${manageHref(match.tournamentId)}#resultats`}
                      className="type-label text-lime-text underline-offset-2 hover:underline"
                    >
                      Saisir le résultat
                      <span className="sr-only">
                        {" "}
                        de {match.roundLabel}, {match.tournamentName}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </AdminPanel>

          <AdminPanel id="litiges" title={`Litiges ouverts · ${overview.openDisputes.length}`}>
            {overview.openDisputes.length === 0 ? (
              <Empty>Aucun litige ouvert.</Empty>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {overview.openDisputes.map((dispute) => (
                  <li
                    key={dispute.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
                  >
                    <span className="min-w-0 flex-1 type-body-m text-fg">
                      {dispute.matchLabel} · {dispute.tournamentName}
                      <span className="block type-caption text-fg-muted">
                        Ouvert le {formatDateTime(dispute.openedAt)} ·{" "}
                        {dispute.declarations
                          .map((d) => `${d.participantName} ${d.scores.join("-")}`)
                          .join(" / ")}
                      </span>
                    </span>
                    <Link
                      href={`/admin/litiges#litige-${dispute.id}`}
                      className="type-label text-lime-text underline-offset-2 hover:underline"
                    >
                      Trancher<span className="sr-only"> le litige {dispute.matchLabel}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </AdminPanel>

          <AdminPanel id="imports" title="Imports récents" className="xl:col-span-2">
            {overview.recentImports.length === 0 ? (
              <Empty>Aucun tournoi importé.</Empty>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {overview.recentImports.map((entry) => (
                  <li key={entry.tournamentId} className="flex flex-wrap items-center gap-3 py-2.5">
                    <span className="min-w-0 flex-1 type-body-m text-fg">
                      {entry.name}
                      <span className="block type-caption text-fg-muted">
                        {entry.lastSyncAt
                          ? `Dernière synchro ${formatDateTime(entry.lastSyncAt)}`
                          : "Jamais synchronisé"}
                      </span>
                    </span>
                    <SyncChip status={entry.syncStatus} />
                  </li>
                ))}
              </ul>
            )}
          </AdminPanel>
        </div>
      )}
    </div>
  );
}

function TournamentList({ items, empty }: { items: TournamentSummary[]; empty: string }) {
  if (items.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="flex flex-col divide-y divide-line">
      {items.map((tournament) => (
        <li key={tournament.id} className="flex flex-wrap items-center gap-3 py-2.5">
          <span className="min-w-0 flex-1">
            <Link
              href={manageHref(tournament.id)}
              className="type-body-m-strong text-fg underline-offset-2 hover:underline"
            >
              {tournament.name}
            </Link>
            <span className="block type-caption text-fg-muted">
              {tournament.game} · {formatDateRange(tournament.startsAt, tournament.endsAt)} ·{" "}
              {plural(tournament.participantCount, "inscrit")} · {sourceLabel(tournament.source)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
