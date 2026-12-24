import type { Dispute } from "@lislestart/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { decideDispute } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader, AdminPanel, Empty, Unavailable } from "@/components/admin/admin-page";
import { Chip } from "@/components/ui/chip";
import { controlClass, Field } from "@/components/ui/field";
import { formatDateTime } from "@/lib/admin/paris-time";
import { getAdminApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";

export const metadata: Metadata = { title: "Litiges · Seedline admin" };

export default async function DisputesPage() {
  const disputes = await (await getAdminApi()).disputes();
  const open = disputes?.filter((dispute) => dispute.status === "open") ?? [];
  const resolved = disputes?.filter((dispute) => dispute.status === "resolved") ?? [];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Litiges"
        intro="Deux camps ont déclaré des scores différents. Ta décision est inscrite au journal d'audit, puis l'arbre, les pronostics, les Pick'em et les classements sont recalculés."
      />
      {disputes === null ? (
        <Unavailable what="les litiges" />
      ) : (
        <>
          <section aria-labelledby="litiges-ouverts" className="flex flex-col gap-4">
            <h2 id="litiges-ouverts" className="type-display-s text-fg">
              Ouverts · {open.length}
            </h2>
            {open.length === 0 ? (
              <Empty>Aucun litige ouvert.</Empty>
            ) : (
              open.map((dispute) => <DisputeCard key={dispute.id} dispute={dispute} />)
            )}
          </section>
          {resolved.length > 0 && (
            <section aria-labelledby="litiges-tranches" className="flex flex-col gap-4">
              <h2 id="litiges-tranches" className="type-display-s text-fg">
                Tranchés · {resolved.length}
              </h2>
              {resolved.map((dispute) => (
                <DisputeCard key={dispute.id} dispute={dispute} />
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function DisputeCard({ dispute }: { dispute: Dispute }) {
  // Ordre des emplacements, celui des scores ; l'adversaire qui conteste sans déclarer y figure aussi
  const names = dispute.participants.map((participant) => participant.name);
  const first = dispute.declarations[0];
  return (
    <AdminPanel
      id={`litige-${dispute.id}`}
      title={`${dispute.matchLabel} · ${names.join(" contre ")}`}
      description={
        <>
          <Link
            href={`/admin/tournois/${encodeURIComponent(dispute.tournamentId)}#resultats`}
            className="underline underline-offset-2"
          >
            {dispute.tournamentName}
          </Link>{" "}
          · ouvert le {formatDateTime(dispute.openedAt)}
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        {dispute.declarations.map((declaration) => (
          <section
            key={declaration.participantId}
            aria-label={`Déclaration de ${declaration.participantName}`}
            className="flex flex-col gap-2 rounded-panel border border-line bg-raised/40 p-4"
          >
            <p className="type-body-m-strong text-fg">{declaration.participantName}</p>
            <p className="type-mono-l text-fg">
              {declaration.scores
                .map((score, index) => `${names[index] ?? ""} ${score}`)
                .join(" · ")}
            </p>
            <p className="type-caption text-fg-muted">
              Déclaré par {declaration.declaredBy} le {formatDateTime(declaration.declaredAt)}
            </p>
            <div className="flex flex-col gap-1 border-t border-line pt-2">
              <p className="type-label text-fg-secondary">Preuve</p>
              {declaration.evidence.note && (
                <p className="type-body-m text-fg-secondary">{declaration.evidence.note}</p>
              )}
              {declaration.evidence.url && (
                <a
                  href={declaration.evidence.url}
                  target="_blank"
                  rel="noreferrer"
                  className="type-body-m text-lime-text underline underline-offset-2"
                >
                  Ouvrir la pièce jointe
                  <span className="sr-only"> de {declaration.participantName} (nouvel onglet)</span>
                </a>
              )}
              {!declaration.evidence.note && !declaration.evidence.url && (
                <p className="type-body-m text-fg-muted">Aucune preuve fournie.</p>
              )}
            </div>
          </section>
        ))}
      </div>

      {dispute.decision ? (
        <div className="flex flex-col items-start gap-2">
          <Chip variant="success" icon="✓">
            Tranché le {formatDateTime(dispute.decision.decidedAt)} :{" "}
            {dispute.decision.scores
              .map((score, index) => `${names[index] ?? ""} ${score}`)
              .join(" · ")}
          </Chip>
          <p className="type-body-m text-fg-secondary">{dispute.decision.comment}</p>
        </div>
      ) : (
        <ActionForm
          action={decideDispute}
          hidden={{ disputeId: dispute.id, bestOf: String(dispute.bestOf) }}
          submitLabel={
            <>
              Trancher<span className="sr-only"> le litige {dispute.matchLabel}</span>
            </>
          }
          pendingLabel="Recalcul…"
          variant="primary"
        >
          <fieldset className="flex flex-wrap items-end gap-3">
            <legend className="mb-2 type-label text-fg-secondary">Score retenu</legend>
            {names.map((name, index) => (
              <Field key={name} id={`${dispute.id}-score-${index}`} label={name} className="w-32">
                {(a11y) => (
                  <input
                    {...a11y}
                    type="number"
                    name="score"
                    min={0}
                    required
                    defaultValue={first?.scores[index] ?? ""}
                    className={controlClass}
                  />
                )}
              </Field>
            ))}
          </fieldset>
          <Field
            id={`${dispute.id}-comment`}
            label="Motif de la décision"
            hint="Inscrit au journal d'audit et visible par les deux camps."
          >
            {(a11y) => (
              <textarea
                {...a11y}
                name="comment"
                required
                minLength={10}
                rows={2}
                className={cx(controlClass, "h-auto max-w-2xl py-2")}
              />
            )}
          </Field>
        </ActionForm>
      )}
    </AdminPanel>
  );
}
