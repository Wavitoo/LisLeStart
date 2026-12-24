import type { AdminPickemQuestion } from "@lislestart/shared";
import type { Metadata } from "next";
import { cancelPickem, savePredictionSettings } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader, AdminPanel, Empty, Unavailable } from "@/components/admin/admin-page";
import { PickemBuilder } from "@/components/admin/pickem-builder";
import { Chip } from "@/components/ui/chip";
import { controlClass, Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { getAdminApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";
import { STAGE_FORMAT_LABELS } from "@/lib/tournament-form/labels";

export const metadata: Metadata = { title: "Pronostics et Pick'em · Seedline admin" };

type Props = { searchParams: Promise<{ tournoi?: string | string[] }> };

export default async function PredictionsAdminPage({ searchParams }: Props) {
  const { tournoi } = await searchParams;
  const api = await getAdminApi();
  const tournaments = await api.listTournaments();
  const selectedId = (typeof tournoi === "string" ? tournoi : null) ?? tournaments?.[0]?.id ?? null;
  const selected = tournaments?.find((tournament) => tournament.id === selectedId) ?? null;
  const [settings, pickem] = selected
    ? await Promise.all([api.predictionSettings(selected.id), api.pickem(selected.id)])
    : [null, null];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Pronostics et Pick'em"
        intro="Modes et barème des pronostics par étape, questions Pick'em par tournoi."
      />

      {tournaments === null ? (
        <Unavailable what="les tournois" />
      ) : tournaments.length === 0 ? (
        <Empty>Aucun tournoi : crée ou importe un tournoi d&apos;abord.</Empty>
      ) : (
        <form method="get" className="flex flex-wrap items-end gap-3">
          <Field id="pronostics-tournoi" label="Tournoi">
            {(a11y) => (
              <select
                {...a11y}
                name="tournoi"
                defaultValue={selected?.id}
                className={cx(controlClass, "min-w-72 type-body-m")}
              >
                {tournaments.map((tournament) => (
                  <option key={tournament.id} value={tournament.id}>
                    {tournament.name}
                    {tournament.readOnly ? " (importé)" : ""}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <button
            type="submit"
            className="h-11 rounded-control border-2 border-line-strong px-5.5 type-label text-fg"
          >
            Afficher
          </button>
        </form>
      )}

      {selected && (
        <>
          <AdminPanel
            id="reglages"
            title={`Pronostics · ${selected.name}`}
            description="Verrouillage automatique au début de chaque match (pronostic par match) ou de l'étape (arbre complet), à l'heure du serveur."
          >
            {settings === null ? (
              <Unavailable what="les réglages des pronostics" />
            ) : settings.length === 0 ? (
              <Empty>Ce tournoi n&apos;a pas encore d&apos;étape.</Empty>
            ) : (
              <div className="grid gap-4 xl:grid-cols-2">
                {settings.map((stage) => {
                  const id = `reglages-${stage.stageId}`;
                  return (
                    <section
                      key={stage.stageId}
                      aria-labelledby={`${id}-title`}
                      className="rounded-panel border border-line bg-raised/40 p-4"
                    >
                      <h3 id={`${id}-title`} className="mb-3 type-body-m-strong text-fg">
                        {stage.stageName}
                        <span className="type-caption text-fg-muted">
                          {" "}
                          · {STAGE_FORMAT_LABELS[stage.format]}
                        </span>
                      </h3>
                      <ActionForm
                        action={savePredictionSettings}
                        hidden={{
                          stageId: stage.stageId,
                          stageName: stage.stageName,
                          format: stage.format,
                        }}
                        submitLabel={
                          <>
                            Enregistrer
                            <span className="sr-only"> les réglages de {stage.stageName}</span>
                          </>
                        }
                        variant="small"
                      >
                        <fieldset className="flex flex-col">
                          <legend className="type-label text-fg-secondary">Modes</legend>
                          <Toggle
                            name="matchMode"
                            checked={stage.matchMode}
                            label="Match par match (vainqueur et score exact)"
                          />
                          <Toggle
                            name="bracketMode"
                            checked={stage.bracketMode}
                            label="Arbre complet, rempli avant l'étape"
                          />
                          <Toggle
                            name="risingPoints"
                            checked={stage.risingPoints}
                            label="Points croissants dans l'arbre (+5 par tour)"
                          />
                        </fieldset>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field id={`${id}-points`} label="Points d'un bon vainqueur">
                            {(a11y) => (
                              <input
                                {...a11y}
                                type="number"
                                name="points"
                                min={1}
                                max={100}
                                required
                                defaultValue={stage.points}
                                className={controlClass}
                              />
                            )}
                          </Field>
                          <Field id={`${id}-bonus`} label="Bonus score exact">
                            {(a11y) => (
                              <input
                                {...a11y}
                                type="number"
                                name="exactScoreBonus"
                                min={0}
                                max={100}
                                required
                                defaultValue={stage.exactScoreBonus}
                                className={controlClass}
                              />
                            )}
                          </Field>
                        </div>
                      </ActionForm>
                    </section>
                  );
                })}
              </div>
            )}
          </AdminPanel>

          {pickem === null ? (
            <Unavailable what="les Pick'em" />
          ) : (
            <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_290px]">
              <PickemBuilder
                key={selected.id}
                tournamentId={selected.id}
                source={pickem.source}
                statistics={pickem.statistics}
                stages={pickem.stages}
              />
              <AdminPanel
                id="questions"
                title="Questions du tournoi"
                description={`${pickem.predictorCount} pronostiqueurs : base du taux de réponse.`}
                className="self-start"
              >
                {pickem.questions.length === 0 ? (
                  <Empty>Aucune question pour l&apos;instant.</Empty>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    {pickem.questions.map((question) => (
                      <QuestionItem
                        key={question.id}
                        question={question}
                        predictorCount={pickem.predictorCount}
                      />
                    ))}
                  </ul>
                )}
              </AdminPanel>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Toggle({ name, checked, label }: { name: string; checked: boolean; label: string }) {
  return (
    <label className="flex min-h-11 items-center gap-2.5 type-body-m text-fg">
      <input
        type="checkbox"
        name={name}
        defaultChecked={checked}
        className="size-5 shrink-0 accent-lime"
      />
      {label}
    </label>
  );
}

function QuestionItem({
  question,
  predictorCount,
}: {
  question: AdminPickemQuestion;
  predictorCount: number;
}) {
  const rate = predictorCount > 0 ? Math.round((question.answerCount / predictorCount) * 100) : 0;
  const answers = `${question.answerCount} réponse${question.answerCount > 1 ? "s" : ""} (${rate} %)`;
  const chip = {
    draft: <Chip icon={<Icon name="file" size={12} />}>Brouillon</Chip>,
    open: <Chip icon={<Icon name="clock" size={12} />}>Publiée · {answers}</Chip>,
    locked: <Chip icon={<Icon name="lock" size={12} />}>Verrouillée · {answers}</Chip>,
    resolved: (
      <Chip variant="success" icon="✓">
        Résolue · {question.correctPercent ?? 0} % justes
      </Chip>
    ),
    cancelled: (
      <Chip variant="alert" icon="⚠">
        Annulée
      </Chip>
    ),
  }[question.status];

  return (
    <li className="flex flex-col items-start gap-1.5 py-3">
      <p className="type-body-m-strong text-fg">{question.title}</p>
      {chip}
      <p className="type-caption text-fg-muted">
        {question.points} pts{question.status === "resolved" ? ` · ${answers}` : ""}
      </p>
      {question.cancelReason && (
        <p className="type-caption text-alert-text">Motif : {question.cancelReason}</p>
      )}
      {(question.status === "open" ||
        question.status === "locked" ||
        question.status === "draft") && (
        <details className="w-full">
          <summary className="cursor-pointer type-caption text-alert-text underline-offset-2 hover:underline">
            Annuler la question<span className="sr-only"> « {question.title} »</span>
          </summary>
          <ActionForm
            action={cancelPickem}
            hidden={{ questionId: question.id }}
            submitLabel="Confirmer l'annulation"
            variant="small"
            className="mt-2"
          >
            <Field
              id={`cancel-${question.id}`}
              label="Motif envoyé aux participants"
              size="compact"
            >
              {(a11y) => (
                <textarea
                  {...a11y}
                  name="reason"
                  required
                  minLength={10}
                  rows={2}
                  className={cx(controlClass, "h-auto py-2")}
                />
              )}
            </Field>
          </ActionForm>
        </details>
      )}
    </li>
  );
}
