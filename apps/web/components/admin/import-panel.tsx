"use client";

import type { FileImportKind, FileImportSummary } from "@lislestart/shared";
import { useState, type ChangeEvent } from "react";
import { importFile, undoImport } from "@/app/admin/actions";
import { Segmented } from "@/components/ui/choice";
import { controlClass, Field } from "@/components/ui/field";
import { parseImport } from "@/lib/admin/import-rows";
import { formatDateTime } from "@/lib/admin/paris-time";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";
import { ActionForm } from "./action-form";
import { DataTable } from "./admin-page";

const KIND_LABELS: Record<FileImportKind, string> = {
  participants: "Participants et seeding",
  results: "Résultats",
};

const EXAMPLES: Record<FileImportKind, string> = {
  participants: "nom,tete_de_serie,joueurs\nLes Hiboux,1,Ana|Bo|Cyd\nBrise-Glace,2,",
  results: "match,score\nm-qf1,2-1",
};

/**
 * Import CSV/JSON : fichier ou texte collé, contrôlé ligne par ligne dans le navigateur, aperçu,
 * puis envoi (l'action serveur refait le même contrôle). Le dernier import est annulable.
 */
export function ImportPanel({
  tournamentId,
  matchIds,
  imports,
}: {
  tournamentId: string;
  matchIds: string[];
  imports: FileImportSummary[];
}) {
  const [kind, setKind] = useState<FileImportKind>("participants");
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const format = content.trimStart().startsWith("[") ? "json" : "csv";
  const parsed = content.trim() ? parseImport(content, format, kind, new Set(matchIds)) : null;
  const errorCount = parsed?.lines.filter((line) => line.errors.length > 0).length ?? 0;
  const ready = parsed !== null && !parsed.fatal && errorCount === 0;

  const readFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setContent(await file.text());
  };

  return (
    <div className="flex flex-col gap-5">
      <Segmented
        label="Contenu du fichier"
        name="import-kind"
        value={kind}
        onValueChange={setKind}
        options={Object.entries(KIND_LABELS).map(([value, label]) => ({
          value: value as FileImportKind,
          label,
        }))}
      />
      <p className="type-body-s text-fg-muted">
        CSV avec en-tête (séparateur « , » ou « ; ») ou tableau JSON. Exemple :
      </p>
      <pre className="overflow-x-auto rounded-field bg-night p-3 type-mono-s text-fg-secondary">
        {EXAMPLES[kind]}
      </pre>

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
                setFileName(null);
                setContent(event.target.value);
              }}
              className={cx(controlClass, "h-auto py-2 type-mono-s")}
            />
          )}
        </Field>
      </div>

      {parsed && (
        <div className="flex flex-col gap-3">
          <p
            role="status"
            className={cx("type-body-m", ready ? "text-lime-text" : "text-alert-text")}
          >
            {parsed.fatal ? (
              <>
                <span aria-hidden="true">⚠ </span>
                {parsed.fatal}
              </>
            ) : ready ? (
              <>
                <span aria-hidden="true">✓ </span>
                {plural(parsed.lines.length, "ligne")} prête{parsed.lines.length > 1 ? "s" : ""} à
                importer.
              </>
            ) : (
              <>
                <span aria-hidden="true">⚠ </span>
                {plural(errorCount, "ligne")} en erreur sur {parsed.lines.length} : corrige-les pour
                importer.
              </>
            )}
          </p>
          {!parsed.fatal && (
            <DataTable caption="Aperçu de l'import">
              <thead>
                <tr>
                  <th scope="col">Ligne</th>
                  <th scope="col">Contenu</th>
                  <th scope="col">Contrôle</th>
                </tr>
              </thead>
              <tbody>
                {parsed.lines.map((line) => (
                  <tr key={line.line}>
                    <td className="type-mono-s">{line.line}</td>
                    <td>
                      {line.row?.kind === "participants" &&
                        `${line.row.name}${line.row.seed ? ` · tête de série ${line.row.seed}` : ""}${line.row.players.length ? ` · ${line.row.players.join(", ")}` : ""}`}
                      {line.row?.kind === "results" &&
                        `${line.row.matchId} : ${line.row.scores.join("-")}`}
                    </td>
                    <td className={line.errors.length ? "text-alert-text" : "text-lime-text"}>
                      {line.errors.length ? (
                        <>
                          <span aria-hidden="true">⚠ </span>
                          {line.errors.join(" ")}
                        </>
                      ) : (
                        <>
                          <span aria-hidden="true">✓ </span>OK
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </div>
      )}

      {ready && (
        <ActionForm
          action={importFile}
          hidden={{ tournamentId, kind, format, content }}
          submitLabel={`Importer ${plural(parsed.lines.length, "ligne")}`}
          pendingLabel="Import…"
          variant="primary"
        >
          {matchIds.map((matchId) => (
            <input key={matchId} type="hidden" name="matchId" value={matchId} />
          ))}
        </ActionForm>
      )}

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
