"use client";

import type { PickemTemplate, Source, StatDefinition } from "@lislestart/shared";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { useState } from "react";
import { createPickem } from "@/app/admin/actions";
import { Button } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/field";
import { Icon, TintedIcon } from "@/components/ui/icon";
import { Select } from "@/components/ui/select";
import { closingLabel, pickemTemplates } from "@/lib/admin/pickem-builder";
import { cx } from "@/lib/cx";
import { ResultMessage, useAnnouncedAction } from "./action-form";

/**
 * Constructeur de question Pick'em (maquette « Admin — questions Pick'em ») : 1 · modèle,
 * 2 · réglages et aperçu côté spectateur. Un modèle sans sujet résoluble est désactivé, et ce qui
 * manque est écrit au lieu d'être proposé.
 */
export function PickemBuilder({
  tournamentId,
  source,
  statistics,
  stages,
}: {
  tournamentId: string;
  source: Source;
  statistics: StatDefinition[];
  stages: { id: string; name: string }[];
}) {
  const templates = pickemTemplates(statistics);
  const firstAvailable = templates.find((info) => info.subjects.length > 0)?.template ?? "ranking";
  const [template, setTemplate] = useState<PickemTemplate>(firstAvailable);
  const info = templates.find((candidate) => candidate.template === template) ?? templates[0];
  const [subjectValue, setSubjectValue] = useState(info?.subjects[0]?.value ?? "");
  const [stageId, setStageId] = useState("");
  const [points, setPoints] = useState("30");
  const [closing, setClosing] = useState<"start" | "custom">("start");
  const [closesAt, setClosesAt] = useState("");
  const [state, formAction, pending] = useAnnouncedAction(createPickem);

  if (!info) return null;
  const subject =
    info.subjects.find((candidate) => candidate.value === subjectValue) ?? info.subjects[0];
  const stageName = stages.find((stage) => stage.id === stageId)?.name ?? null;

  const chooseTemplate = (next: PickemTemplate) => {
    setTemplate(next);
    setSubjectValue(
      templates.find((candidate) => candidate.template === next)?.subjects[0]?.value ?? "",
    );
  };

  return (
    <form action={formAction} className="grid gap-5 lg:grid-cols-[270px_minmax(0,1fr)]">
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="template" value={template} />
      <input type="hidden" name="title" value={subject?.title ?? ""} />
      <input type="hidden" name="subject" value={subject?.value ?? ""} />

      <section className="flex flex-col gap-2 self-start rounded-card border border-line bg-surface p-5">
        <h2 id="pickem-template-label" className="type-headline text-fg">
          1 · Modèle
        </h2>
        <RadioGroupPrimitive.Root
          aria-labelledby="pickem-template-label"
          value={template}
          onValueChange={(value) => chooseTemplate(value as PickemTemplate)}
          className="flex flex-col gap-2"
        >
          {templates.map((candidate) => {
            const disabled = candidate.subjects.length === 0;
            return (
              <RadioGroupPrimitive.Item
                key={candidate.template}
                value={candidate.template}
                disabled={disabled}
                aria-describedby={`pickem-${candidate.template}-desc`}
                className={cx(
                  "group flex items-center gap-3 rounded-control border-2 border-transparent bg-raised px-3 py-2.5 text-left",
                  "data-[state=checked]:border-lime-line data-[state=checked]:bg-lime-soft",
                  "disabled:cursor-not-allowed disabled:border-dashed disabled:border-line-strong disabled:bg-transparent",
                )}
              >
                <TintedIcon
                  name={candidate.icon}
                  size={18}
                  className="text-fg-muted group-data-[state=checked]:text-lime-text"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="type-body-m-strong text-fg group-data-[state=checked]:text-lime-text">
                    {candidate.label}
                  </span>
                  <span
                    id={`pickem-${candidate.template}-desc`}
                    className="type-caption text-fg-muted group-data-[state=checked]:text-lime-text"
                  >
                    {disabled ? "Indisponible : donnée non relevée" : candidate.example}
                  </span>
                </span>
                <TintedIcon
                  name="check"
                  size={16}
                  className="hidden text-lime-text group-data-[state=checked]:block"
                />
              </RadioGroupPrimitive.Item>
            );
          })}
        </RadioGroupPrimitive.Root>
      </section>

      <section
        aria-labelledby="pickem-settings-title"
        className="flex min-w-0 flex-col gap-4.5 rounded-card border border-line bg-surface px-6 pt-5.5 pb-6"
      >
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="pickem-settings-title" className="min-w-0 flex-1 type-headline text-fg">
            2 · Réglages · {info.label.toLowerCase()}
          </h2>
          <p className="flex items-center gap-2 rounded-full border border-line bg-surface py-2 pr-3.5 pl-3 type-body-s text-fg-secondary">
            <Icon name="file" size={16} />
            Données : {source === "startgg" ? "importées de start.gg" : "saisies sur la plateforme"}
          </p>
        </div>

        <Field
          id="pickem-subject"
          label={
            template === "most_picked" || template === "best_on_stat" ? "Statistique" : "Sujet"
          }
          hint="Seules les données relevées pour ce tournoi sont proposées."
        >
          {(a11y) => (
            <Select
              {...a11y}
              value={subject?.value ?? ""}
              onValueChange={setSubjectValue}
              options={info.subjects.map(({ value, label }) => ({ value, label }))}
            />
          )}
        </Field>

        {info.missing && (
          <p className="flex items-center gap-2.5 rounded-control bg-raised px-3 py-2.5 type-body-s text-fg-muted">
            <Icon name="lock" size={16} />
            {info.missing}
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="pickem-scope" label="Portée" hint="Phase ou tournoi.">
            {(a11y) => (
              <select
                {...a11y}
                name="stageId"
                value={stageId}
                onChange={(event) => setStageId(event.target.value)}
                className={cx(controlClass, "type-body-m")}
              >
                <option value="">Tournoi</option>
                {stages.map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field id="pickem-points" label="Points" hint="De 10 à 50.">
            {(a11y) => (
              <input
                {...a11y}
                type="number"
                name="points"
                min={10}
                max={50}
                required
                value={points}
                onChange={(event) => setPoints(event.target.value)}
                className={controlClass}
              />
            )}
          </Field>
          <Field id="pickem-closing" label="Clôture" hint="Horloge du serveur.">
            {(a11y) => (
              <select
                {...a11y}
                value={closing}
                onChange={(event) => setClosing(event.target.value as "start" | "custom")}
                className={cx(controlClass, "type-body-m")}
              >
                <option value="start">Au début</option>
                <option value="custom">Date précise</option>
              </select>
            )}
          </Field>
        </div>
        {closing === "custom" && (
          <Field id="pickem-closes-at" label="Date de clôture (heure de Paris)">
            {(a11y) => (
              <input
                {...a11y}
                type="datetime-local"
                name="closesAt"
                required
                value={closesAt}
                onChange={(event) => setClosesAt(event.target.value)}
                className={cx(controlClass, "max-w-xs")}
              />
            )}
          </Field>
        )}

        <div className="flex flex-col gap-2 rounded-panel border border-violet bg-violet-soft px-4.5 py-4">
          <p className="flex items-center gap-1.5 type-overline text-violet-text">
            <TintedIcon name="eye" size={14} />
            Aperçu côté spectateur
          </p>
          <p className="type-display-s text-fg">{subject?.title ?? "Aucune question possible"}</p>
          <p className="type-body-s text-violet-text">
            {points || "?"} pts · {closingLabel(closing === "custom" ? closesAt : "", stageName)}
          </p>
        </div>

        <ul className="flex flex-col gap-2 type-body-s text-fg-secondary">
          <li className="flex items-start gap-2.5">
            <Icon name="check" size={16} />
            Résolu automatiquement dès que les résultats de la portée sont connus.
          </li>
          <li className="flex items-start gap-2.5">
            <Icon name="alert" size={16} />
            Donnée manquante à la fin : la question est annulée et les participants sont prévenus.
          </li>
          <li className="flex items-start gap-2.5">
            <Icon name="file" size={16} />
            Création, modification et résolution inscrites au journal d&apos;audit.
          </li>
        </ul>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <ResultMessage state={state} />
          <Button type="submit" name="publish" value="0" loading={pending} disabled={!subject}>
            Enregistrer en brouillon
          </Button>
          <Button
            type="submit"
            name="publish"
            value="1"
            variant="primary"
            loading={pending}
            disabled={!subject}
          >
            Publier la question
          </Button>
        </div>
      </section>
    </form>
  );
}
