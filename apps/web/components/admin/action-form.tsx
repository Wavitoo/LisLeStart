"use client";

import { useActionState, type ReactNode } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import type { WriteResult } from "@/lib/api/admin-api";
import { cx } from "@/lib/cx";
import { useAnnounce } from "./announcer";

export type FormAction = (state: WriteResult | null, formData: FormData) => Promise<WriteResult>;

/** useActionState dont le résultat est aussi annoncé par la zone de statut du gabarit. */
export function useAnnouncedAction(action: FormAction) {
  const announce = useAnnounce();
  return useActionState(async (state: WriteResult | null, form: FormData) => {
    const result = await action(state, form);
    announce(result.ok ? result.message : `Erreur : ${result.message}`);
    return result;
  }, null);
}

/**
 * Formulaire relié à une action serveur. Le résultat s'affiche à côté du bouton (icône en plus de
 * la couleur) et il est annoncé par la zone de statut du gabarit, sans voler le focus.
 */
export function ActionForm({
  action,
  submitLabel,
  pendingLabel,
  variant = "secondary",
  hidden = {},
  className,
  children,
}: {
  action: FormAction;
  submitLabel: ReactNode;
  pendingLabel?: string;
  variant?: ButtonProps["variant"];
  /** Valeurs envoyées sans champ visible (identifiants). */
  hidden?: Record<string, string>;
  className?: string;
  children?: ReactNode;
}) {
  const [state, formAction, pending] = useAnnouncedAction(action);
  return (
    <form action={formAction} className={cx("flex flex-col gap-3", className)}>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant={variant} loading={pending} loadingLabel={pendingLabel}>
          {submitLabel}
        </Button>
        <ResultMessage state={state} />
      </div>
    </form>
  );
}

export function ResultMessage({ state }: { state: WriteResult | null }) {
  return (
    <p className={cx("min-w-0 type-body-s", state?.ok ? "text-lime-text" : "text-alert-text")}>
      {state &&
        (state.ok ? (
          <>
            <span aria-hidden="true">✓ </span>
            {state.message}
          </>
        ) : (
          <>
            <span aria-hidden="true">⚠ </span>
            <span className="sr-only">Erreur : </span>
            {state.message}
          </>
        ))}
    </p>
  );
}
