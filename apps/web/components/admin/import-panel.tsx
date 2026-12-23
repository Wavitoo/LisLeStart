"use client";

import type { FileImportSummary, ImportBatchView, ImportKind } from "@lislestart/shared";
import { useActionState, useState, type ChangeEvent } from "react";
import { cancelImport, commitImport, previewImport, undoImport } from "@/app/admin/actions";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/choice";
import { controlClass, Field } from "@/components/ui/field";
import type { ImportPreviewResult } from "@/lib/api/admin-api";
import { formatDateTime } from "@/lib/admin/paris-time";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";
import { ActionForm, ResultMessage } from "./action-form";
import { DataTable } from "./admin-page";
import { useAnnounce } from "./announcer";

const KIND_LABELS: Record<ImportKind, string> = {
  participants: "Participants",
  seeding: "Seeding",
  results: "Résultats",
  tournament: "Tournoi complet",
};

/** Exemples fictifs au format de l'API (docs/import.md). */
const EXAMPLES: Record<"participants" | "seeding" | "results", string> = {
  participants: "name,seed,external_ref,checked_in\nExemple Alpha,1,EX-001,true\nExemple Bravo,2,,",
  seeding: "rank,team\n1,EX-001\n2,Exemple Bravo",
  results: "bracket,round,match,winner,score,games,forfeit\nwinners,1,1,Exemple Alpha,2-1,,",
};

type PanelKind = keyof typeof EXAMPLES;

/**
 * Import CSV/JSON : le fichier part à l'API, qui le contrôle ligne par ligne et renvoie un aperçu
 * sans rien appliquer ; l'admin valide (même recalcul qu'une saisie) ou abandonne. Le dernier
 * import validé est annulable.
 */
export function ImportPanel({
  tournamentId,
  stages,
  imports,
}: {
  tournamentId: string;
  stages: { id: string; name: string }[];
  imports: FileImportSummary[];
}) {
  const announce = useAnnounce();
  const [kind, setKind] = useState<PanelKind>("participants");
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [state, formAction, pending] = useActionState(
    async (previous: ImportPreviewResult | null, form: FormData) => {
      const result = await previewImport(previous, form);
      announce(result.ok ? result.message : `Erreur : ${result.message}`);
      return result;
    },
    null,
  );

  const readFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setContent(await file.text());
  };

  return (
    <div className="flex flex-col gap-5">
      <form action={formAction} className="flex flex-col gap-4">
        <input type="hidden" name="tournamentId" value={tournamentId} />
        <input type="hidden" name="content" value={content} />
        <input type="hidden" name="fileName" value={fileName} />
        <input type="hidden" name="kind" value={kind} />
        <Segmented
          label="Contenu du fichier"
          name="import-kind"
          value={kind}
          onValueChange={setKind}
          options={(Object.keys(EXAMPLES) as PanelKind[]).map((value) => ({
            value,
            label: KIND_LABELS[value],
          }))}
        />
        <p className="type-body-s text-fg-muted">
          CSV avec en-tête ou document JSON (format décrit dans la documentation d&apos;import).
          Exemple :
        </p>
        <pre className="overflow-x-auto rounded-field bg-night p-3 type-mono-s text-fg-secondary">
          {EXAMPLES[kind]}
        </pre>

        {kind !== "participants" && (
          <div className="flex flex-wrap items-end gap-4">
            <Field id="import-stage" label="Phase concernée">
              {(a11y) => (
                <select
                  {...a11y}
                  name="stageId"
                  required
                  className={cx(controlClass, "w-auto type-body-m")}
                >
                  {stages.map((stage) => (
                    <option key={stage.id} value={stage.id}>
                      {stage.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {kind === "results" && (
              <label className="flex min-h-12 items-center gap-2 type-body-m text-fg">
                <input type="checkbox" name="allowCorrections" className="size-5" />
                Autoriser la correction de résultats déjà saisis
              </label>
            )}
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <Field
            id="import-file"
            label="Fichier (.csv ou .json)"
            hint={fileName ? `Fichier lu : ${fileName}` : undefined}
          >
            {(a11y) => (
              <input
                {...a11y}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                onChange={readFile}
                className={cx(controlClass, "h-auto py-2.5")}
              />
            )}
          </Field>
          <Field id="import-text" label="Ou colle le contenu">
            {(a11y) => (
              <textarea
                {...a11y}
                rows={4}
                value={content}
                onChange={(event) => {
                  setFileName("");
                  setContent(event.target.value);
                }}
                className={cx(controlClass, "h-auto py-2 type-mono-s")}
              />
            )}
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" loading={pending} loadingLabel="Vérification…">
            Vérifier le fichier
          </Button>
          <ResultMessage state={state} />
        </div>
      </form>

      {state?.batch && <ImportPreview batch={state.batch} />}

      {imports.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="type-body-m-strong text-fg">Imports appliqués</h3>
          <ul className="flex flex-col divide-y divide-line">
            {imports.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-0 flex-1 type-body-m text-fg">
                  {KIND_LABELS[entry.kind]} · {plural(entry.rowCount, "ligne")}
                  <span className="block type-caption text-fg-muted">
                    {formatDateTime(entry.importedAt)}
                  </span>
                </span>
                {entry.undoable ? (
                  <ActionForm
                    action={undoImport}
                    hidden={{ importId: entry.id }}
                    submitLabel={
                      <>
                        Annuler
                        <span className="sr-only">
                          {" "}
                          l&apos;import du {formatDateTime(entry.importedAt)}
                        </span>
                      </>
                    }
                    variant="small"
                  />
                ) : (
                  <span className="type-caption text-fg-muted">
                    Non annulable (import plus récent)
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Aperçu renvoyé par l'API : une ligne par entrée, erreurs liées à la ligne et à la colonne. */
function ImportPreview({ batch }: { batch: ImportBatchView }) {
  const fileIssues = batch.issues.filter((issue) => issue.line === null || !batch.rows?.length);
  return (
    <section aria-labelledby="import-preview-title" className="flex flex-col gap-3">
      <h3 id="import-preview-title" className="type-body-m-strong text-fg">
        Aperçu : {plural(batch.summary.validRows, "ligne")} valide
        {batch.summary.validRows > 1 ? "s" : ""}, {plural(batch.errorCount, "erreur")}
      </h3>
      {fileIssues.length > 0 && (
        <ul className="flex flex-col gap-1 type-body-s text-alert-text">
          {fileIssues.map((issue, index) => (
            <li key={index}>
              <span aria-hidden="true">⚠ </span>
              {issue.line !== null && `Ligne ${issue.line} : `}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
      {batch.rows && batch.rows.length > 0 && (
        <DataTable caption="Lignes du fichier">
          <thead>
            <tr>
              <th scope="col">Ligne</th>
              <th scope="col">Contenu</th>
              <th scope="col">Contrôle</th>
            </tr>
          </thead>
          <tbody>
            {batch.rows.map((row, index) => (
              <tr key={row.line ?? row.path ?? index}>
                <td className="type-mono-s">{row.line ?? row.path}</td>
                <td className="type-mono-s">
                  {Object.entries(row.data)
                    .filter(([, value]) => value !== "" && value !== null && value !== undefined)
                    .map(([key, value]) => `${key} : ${String(value)}`)
                    .join(" · ")}
                </td>
                <td className={row.valid ? "text-lime-text" : "text-alert-text"}>
                  {row.valid ? (
                    <>
                      <span aria-hidden="true">✓ </span>OK
                    </>
                  ) : (
                    <>
                      <span aria-hidden="true">⚠ </span>
                      {row.errors
                        .map((error) => (error.column ? `${error.column} : ` : "") + error.message)
                        .join(" ")}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      {batch.canCommit ? (
        <div className="flex flex-wrap items-start gap-4">
          <ActionForm
            action={commitImport}
            hidden={{ batchId: batch.id }}
            submitLabel={`Valider l'import (${plural(batch.summary.validRows, "ligne")})`}
            pendingLabel="Import…"
            variant="primary"
          >
            {batch.requiresConfirmation && (
              <label className="flex min-h-12 items-center gap-2 type-body-m text-fg">
                <input type="checkbox" name="confirmInvalidation" required className="size-5" />
                J&apos;accepte que des résultats ou pronostics en aval soient remis à zéro
              </label>
            )}
          </ActionForm>
          <ActionForm
            action={cancelImport}
            hidden={{ batchId: batch.id }}
            submitLabel="Abandonner"
            variant="small"
          />
        </div>
      ) : (
        <p className="type-body-s text-fg-muted">
          Corrige le fichier puis vérifie-le à nouveau : rien n&apos;a été appliqué.
        </p>
      )}
    </section>
  );
}
