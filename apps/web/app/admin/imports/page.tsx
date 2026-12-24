import type { Metadata } from "next";
import { importStartgg, syncStartgg } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import {
  AdminPageHeader,
  AdminPanel,
  Empty,
  LinkButton,
  Unavailable,
} from "@/components/admin/admin-page";
import { SyncChip } from "@/components/admin/sync-chip";
import { controlClass, Field } from "@/components/ui/field";
import { formatDateTime } from "@/lib/admin/paris-time";
import { getAdminApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";
import { formatTime } from "@/lib/tournament/format";

export const metadata: Metadata = { title: "Imports start.gg · Seedline admin" };

type Props = { searchParams: Promise<{ q?: string | string[] }> };

export default async function ImportsPage({ searchParams }: Props) {
  const { q } = await searchParams;
  const query = typeof q === "string" ? q.trim() : "";
  const api = await getAdminApi();
  const [status, results] = await Promise.all([
    api.startgg(),
    query ? api.searchStartgg(query) : Promise.resolve(undefined),
  ]);
  const down = status?.available === false || results === null;
  const notConfigured = status?.configured === false;

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Imports start.gg"
        intro="Tournois publics importés depuis start.gg, en lecture seule, synchronisés régulièrement. On peut y ouvrir des pronostics et des Pick'em."
      />

      {down && (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-panel border-2 border-alert bg-alert-soft p-4"
        >
          <p className="type-body-m-strong text-alert-text">
            <span aria-hidden="true">⚠ </span>
            {notConfigured ? "Connecteur start.gg non configuré" : "start.gg ne répond pas"}
          </p>
          <p className="type-body-m text-fg-secondary">
            {notConfigured
              ? "Aucun jeton start.gg sur ce serveur (STARTGG_API_TOKEN) : la recherche et l'import sont désactivés. Les tournois déjà importés restent affichés."
              : "Les tournois déjà importés restent affichés depuis le cache ; la synchronisation reprendra automatiquement. Réessaie la recherche dans quelques minutes."}
          </p>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <AdminPanel id="recherche" title="Importer un tournoi">
          <form method="get" role="search" className="flex flex-wrap items-end gap-3">
            <Field
              id="startgg-q"
              label="Nom du tournoi ou URL start.gg"
              hint="Par exemple « Coupe des Lucioles » ou https://www.start.gg/tournament/…"
              className="min-w-64 flex-1"
            >
              {(a11y) => (
                <input
                  {...a11y}
                  type="search"
                  name="q"
                  defaultValue={query}
                  required
                  className={controlClass}
                />
              )}
            </Field>
            <button
              type="submit"
              className="h-11 rounded-control border-2 border-line-strong px-5.5 type-label text-fg"
            >
              Rechercher
            </button>
          </form>

          {results === undefined ? null : results === null ? (
            <p className="type-body-m text-fg-secondary">
              Recherche impossible tant que start.gg ne répond pas.
            </p>
          ) : results.length === 0 ? (
            <Empty>Aucun tournoi public ne correspond à « {query} ».</Empty>
          ) : (
            <>
              <p role="status" className="type-body-s text-fg-muted">
                {plural(results.length, "résultat")} pour « {query} »
              </p>
              <ul className="flex flex-col divide-y divide-line">
                {results.map((result) => (
                  <li key={result.slug} className="flex flex-wrap items-center gap-3 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="block type-body-m-strong text-fg">{result.name}</span>
                      <span className="block type-caption text-fg-muted">
                        {formatDateTime(result.startsAt)} · {plural(result.entrantCount, "inscrit")}{" "}
                        ·{" "}
                        <a
                          href={result.url}
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-2"
                        >
                          voir sur start.gg<span className="sr-only"> (nouvel onglet)</span>
                        </a>
                      </span>
                    </span>
                    {result.alreadyImported ? (
                      <span className="type-caption text-fg-muted">Déjà importé</span>
                    ) : (
                      <ActionForm
                        action={importStartgg}
                        hidden={{ slug: result.slug }}
                        submitLabel={
                          <>
                            Importer<span className="sr-only"> {result.name}</span>
                          </>
                        }
                        pendingLabel="Import…"
                        variant="small"
                      />
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </AdminPanel>

        <AdminPanel id="connecteur" title="Connecteur" className="self-start">
          {!status ? (
            <Unavailable what="l'état du connecteur" />
          ) : (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 type-body-m">
              <dt className="text-fg-muted">État</dt>
              <dd className={status.available ? "text-lime-text" : "text-alert-text"}>
                {status.available
                  ? "✓ Répond"
                  : notConfigured
                    ? "⚠ Non configuré"
                    : "⚠ Ne répond pas"}
              </dd>
              <dt className="text-fg-muted">Vérifié à</dt>
              <dd>{formatTime(status.checkedAt)}</dd>
              {status.rateLimit && (
                <>
                  <dt className="text-fg-muted">Requêtes</dt>
                  <dd>
                    <span className="type-mono-s">
                      {status.rateLimit.remaining}/{status.rateLimit.limit}
                    </span>{" "}
                    restantes, remise à zéro à {formatTime(status.rateLimit.resetsAt)}
                  </dd>
                </>
              )}
            </dl>
          )}
        </AdminPanel>
      </div>

      <AdminPanel id="importes" title="Tournois importés">
        {!status ? (
          <Unavailable what="les tournois importés" />
        ) : status.imports.length === 0 ? (
          <Empty>Aucun tournoi importé pour l&apos;instant.</Empty>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {status.imports.map((entry) => (
              <li key={entry.tournamentId} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block type-body-m-strong text-fg">{entry.name}</span>
                  <span className="block type-caption text-fg-muted">
                    {entry.lastSyncAt
                      ? `Dernière synchro ${formatDateTime(entry.lastSyncAt)}`
                      : "Jamais synchronisé"}
                    {entry.nextSyncAt && ` · prochaine ${formatTime(entry.nextSyncAt)}`}
                  </span>
                  {entry.error && (
                    <span className="block type-caption text-alert-text">{entry.error}</span>
                  )}
                </span>
                <SyncChip status={entry.syncStatus} />
                <LinkButton href={entry.sourceUrl} variant="small" external>
                  Source<span className="sr-only"> de {entry.name}</span>
                </LinkButton>
                <LinkButton
                  href={`/admin/tournois/${encodeURIComponent(entry.tournamentId)}`}
                  variant="small"
                >
                  Consulter<span className="sr-only"> {entry.name}</span>
                </LinkButton>
                <ActionForm
                  action={syncStartgg}
                  hidden={{ tournamentId: entry.tournamentId }}
                  submitLabel={
                    <>
                      Synchroniser<span className="sr-only"> {entry.name}</span>
                    </>
                  }
                  pendingLabel="Synchro…"
                  variant="small"
                  className={cx(!status.available && "hidden")}
                />
              </li>
            ))}
          </ul>
        )}
      </AdminPanel>
    </div>
  );
}
