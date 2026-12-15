"use client";

import * as Tabs from "@radix-ui/react-tabs";
import { useState, type ReactNode } from "react";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";

export type ViewKind = "arbre" | "grille" | "parcours" | "manches";

export const VIEW_LABELS: Record<ViewKind, string> = {
  arbre: "Arbre",
  grille: "Grille (poules)",
  parcours: "Parcours",
  manches: "Classement par manche",
};

const KINDS = Object.keys(VIEW_LABELS) as ViewKind[];

// Même contrôle segmenté que la bascule Graphique / Liste : l'onglet actif est en relief, pas que coloré.
const trigger =
  "flex h-11 items-center rounded-nav border border-transparent px-4 type-body-m-strong text-fg-muted " +
  "data-[state=active]:border-line-strong data-[state=active]:bg-raised data-[state=active]:text-fg data-[state=active]:shadow-md";

/**
 * Un seul graphique à la fois : l'utilisateur choisit la phase (s'il y en a plusieurs) et le type
 * de vue. Les vues sont rendues côté serveur et passées toutes prêtes.
 */
export function GraphicPicker({
  stages,
  views,
  initialStageId,
}: {
  stages: { id: string; name: string; defaultView: ViewKind }[];
  views: Record<string, Record<ViewKind, ReactNode>>;
  /** Phase ouverte d'abord (celle en cours) ; la première sinon. */
  initialStageId?: string;
}) {
  const [stageId, setStageId] = useState(initialStageId ?? stages[0]?.id ?? "");
  const stage = stages.find((s) => s.id === stageId);
  const [kind, setKind] = useState<ViewKind>(stage?.defaultView ?? "arbre");

  return (
    <Tabs.Root
      value={kind}
      onValueChange={(next) => setKind(next as ViewKind)}
      className="flex flex-col gap-5"
    >
      <div className="flex flex-wrap items-end gap-4">
        {stages.length > 1 && (
          <Field id="graphique-phase" label="Phase" className="w-64">
            {(a11y) => (
              <Select
                {...a11y}
                value={stageId}
                onValueChange={(next) => {
                  setStageId(next);
                  // Chaque phase s'ouvre sur la vue de son format
                  setKind(stages.find((s) => s.id === next)?.defaultView ?? "arbre");
                }}
                options={stages.map((s) => ({ value: s.id, label: s.name }))}
              />
            )}
          </Field>
        )}
        <Tabs.List
          aria-label="Type de graphique"
          className="flex w-fit flex-wrap gap-0.5 rounded-control bg-sidebar p-0.75"
        >
          {KINDS.map((value) => (
            <Tabs.Trigger key={value} value={value} className={trigger}>
              {VIEW_LABELS[value]}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </div>
      {/* Radix ne monte que le panneau actif : un seul graphique dans la page */}
      {KINDS.map((value) => (
        <Tabs.Content key={value} value={value} tabIndex={-1}>
          {stage && views[stage.id]?.[value]}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
