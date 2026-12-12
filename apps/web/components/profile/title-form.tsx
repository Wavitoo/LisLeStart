"use client";

import type { BadgeProgress } from "@lislestart/shared";
import { useActionState } from "react";
import { chooseTitle, type TitleFormState } from "@/app/profil/actions";
import { Button } from "@/components/ui/button";

function TitleOption({
  value,
  label,
  detail,
  checked,
}: {
  value: string;
  label: string;
  detail?: string | null;
  checked: boolean;
}) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-transparent px-3 py-2.5 has-checked:border-violet has-checked:bg-violet-soft">
      <input
        type="radio"
        name="badgeId"
        value={value}
        defaultChecked={checked}
        className="size-4.5 shrink-0 accent-violet"
      />
      <span className="flex min-w-0 flex-col">
        <span className="type-body-m-strong text-fg">{label}</span>
        {detail && <span className="type-caption text-fg-muted">{detail}</span>}
      </span>
    </label>
  );
}

/** Carte « Titre affiché » : choix parmi les badges obtenus, enregistré par l'API. */
export function TitleForm({
  earned,
  current,
}: {
  earned: BadgeProgress[];
  current: string | null;
}) {
  const [state, action, pending] = useActionState<TitleFormState, FormData>(chooseTitle, {
    status: "idle",
  });

  return (
    <form
      action={action}
      className="flex flex-col gap-2 rounded-card border border-line bg-surface px-6 py-5.5"
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="type-headline text-fg">Titre affiché</legend>
        <p className="type-caption text-fg-muted">Visible à côté de ton pseudo.</p>
        {earned.length === 0 && (
          <p className="type-body-s text-fg-secondary">
            Obtiens un badge pour pouvoir l&apos;afficher comme titre.
          </p>
        )}
        {earned.map((badge) => (
          <TitleOption
            key={badge.id}
            value={badge.id}
            label={badge.name}
            detail={badge.tournamentName}
            checked={badge.id === current}
          />
        ))}
        <TitleOption value="" label="Aucun titre" checked={current === null} />
      </fieldset>
      <Button type="submit" loading={pending} loadingLabel="Enregistrement…" className="self-start">
        Enregistrer le titre
      </Button>
      <p role="status" aria-live="polite" className="type-body-s">
        {state.status === "saved" && <span className="text-lime-text">Titre enregistré.</span>}
        {state.status === "error" && <span className="text-alert-text">{state.message}</span>}
      </p>
    </form>
  );
}
