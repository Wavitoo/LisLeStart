import type { Metadata } from "next";
import Link from "next/link";
import { AdminPageHeader, DataTable, Empty, Unavailable } from "@/components/admin/admin-page";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/field";
import { formatDateTime } from "@/lib/admin/paris-time";
import { AUDIT_ACTION_LABELS, AUDIT_PAGE_SIZE, type AuditEntry } from "@/lib/api/admin-api";
import { getAdminApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";

export const metadata: Metadata = { title: "Journal d'audit · Seedline admin" };

const one = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.trim() || undefined;

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const action = one(params.action);
  const target = one(params.cible);
  const cursor = one(params.apres);
  const entries = await (await getAdminApi()).auditLog({ action, target, cursor });
  const last = entries?.at(-1);
  const next = new URLSearchParams({
    ...(action && { action }),
    ...(target && { cible: target }),
    ...(last && { apres: last.id }),
  });

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Journal d'audit"
        intro="Corrections de score, litiges tranchés, Pick'em créés et résolus, imports : chaque action sensible est inscrite ici et ne peut être ni modifiée ni effacée."
      />
      {/* Aide sous toute la ligne : les libellés et les champs restent alignés */}
      <form method="get" className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-56 flex-col gap-1.5">
            <span className="type-label text-fg-secondary">Action</span>
            <select
              name="action"
              defaultValue={action ?? ""}
              className={cx(controlClass, "type-body-m")}
            >
              <option value="">Toutes les actions</option>
              {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-56 flex-col gap-1.5">
            <span className="type-label text-fg-secondary">Cible</span>
            <input
              name="cible"
              defaultValue={target ?? ""}
              placeholder="match:…"
              aria-describedby="cible-aide"
              className={cx(controlClass, "type-body-m")}
            />
          </label>
          <Button type="submit" variant="secondary">
            Filtrer
          </Button>
          {(action || target || cursor) && (
            <Link href="/admin/audit" className="type-body-m text-lime-text underline">
              Tout afficher
            </Link>
          )}
        </div>
        <p id="cible-aide" className="type-body-s text-fg-muted">
          Cible : match:ch-q2, pickem:q1, tournament:coupe-hiver…
        </p>
      </form>

      {entries === null ? (
        <Unavailable what="le journal d'audit" />
      ) : entries.length === 0 ? (
        <Empty>Aucune entrée ne correspond à ces filtres.</Empty>
      ) : (
        <DataTable caption="Entrées du journal d'audit, les plus récentes d'abord">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Action</th>
              <th scope="col">Acteur</th>
              <th scope="col">Cible</th>
              <th scope="col">Changement</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <AuditRow key={entry.id} entry={entry} />
            ))}
          </tbody>
        </DataTable>
      )}
      {entries && entries.length === AUDIT_PAGE_SIZE && (
        <Link href={`/admin/audit?${next}`} className="type-body-m text-lime-text underline">
          Entrées plus anciennes
        </Link>
      )}
    </div>
  );
}

const json = (value: unknown) => (value == null ? "—" : JSON.stringify(value, null, 2));

function AuditRow({ entry }: { entry: AuditEntry }) {
  return (
    <tr>
      <td className="whitespace-nowrap font-mono">
        <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
      </td>
      <td>{AUDIT_ACTION_LABELS[entry.action] ?? entry.action}</td>
      <td>{entry.actorId ?? <span className="text-fg-muted">Automatique</span>}</td>
      <td className="font-mono">{entry.target}</td>
      <td>
        <details>
          <summary className="cursor-pointer text-lime-text">Avant / après</summary>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2">
            <div>
              <dt className="type-caption text-fg-muted">Avant</dt>
              <dd>
                <pre className="overflow-x-auto font-mono type-body-s">{json(entry.before)}</pre>
              </dd>
            </div>
            <div>
              <dt className="type-caption text-fg-muted">Après</dt>
              <dd>
                <pre className="overflow-x-auto font-mono type-body-s">{json(entry.after)}</pre>
              </dd>
            </div>
          </dl>
        </details>
      </td>
    </tr>
  );
}
