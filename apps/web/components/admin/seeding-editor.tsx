"use client";

import type { SeedingMode } from "@lislestart/shared";
import { useState } from "react";
import { setSeeding } from "@/app/admin/actions";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/choice";
import { ActionForm } from "./action-form";

interface Entry {
  id: string;
  name: string;
}

/**
 * Seeding manuel au clavier : boutons Monter / Descendre (le focus suit la ligne déplacée, qui garde
 * sa clé), nouvelle position annoncée. L'ordre part en champs cachés « order », dans l'ordre affiché.
 */
export function SeedingEditor({
  tournamentId,
  mode,
  entries,
}: {
  tournamentId: string;
  mode: SeedingMode;
  entries: Entry[];
}) {
  const [selected, setSelected] = useState<SeedingMode>(mode);
  const [order, setOrder] = useState(entries);
  const [announce, setAnnounce] = useState("");

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    const entry = order[index];
    if (!entry || target < 0 || target >= order.length) return;
    const next = [...order];
    next.splice(index, 1);
    next.splice(target, 0, entry);
    setOrder(next);
    setAnnounce(`${entry.name} : tête de série ${target + 1} sur ${next.length}.`);
  };

  return (
    <ActionForm
      action={setSeeding}
      hidden={{ tournamentId }}
      submitLabel="Enregistrer le seeding"
      pendingLabel="Enregistrement…"
    >
      <RadioGroup
        label="Mode de seeding"
        name="mode"
        value={selected}
        onValueChange={setSelected}
        options={[
          { value: "manual", label: "Manuel (ordre ci-dessous)" },
          { value: "auto", label: "Automatique (calculé par la plateforme)" },
        ]}
      />
      {selected === "manual" &&
        (order.length === 0 ? (
          <p className="type-body-m text-fg-secondary">Aucune inscription acceptée à classer.</p>
        ) : (
          <ol className="flex flex-col divide-y divide-line rounded-field border border-line">
            {order.map((entry, index) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <input type="hidden" name="order" value={entry.id} />
                <span className="w-8 type-mono-s text-fg-muted" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 type-body-m text-fg">
                  <span className="sr-only">Tête de série {index + 1} : </span>
                  {entry.name}
                </span>
                <Button
                  variant="small"
                  // aria-disabled : le bouton garde le focus quand la ligne arrive en tête
                  aria-disabled={index === 0}
                  className="aria-disabled:border-dashed aria-disabled:text-fg-muted"
                  onClick={() => move(index, -1)}
                >
                  Monter<span className="sr-only"> {entry.name}</span>
                </Button>
                <Button
                  variant="small"
                  aria-disabled={index === order.length - 1}
                  className="aria-disabled:border-dashed aria-disabled:text-fg-muted"
                  onClick={() => move(index, 1)}
                >
                  Descendre<span className="sr-only"> {entry.name}</span>
                </Button>
              </li>
            ))}
          </ol>
        ))}
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
    </ActionForm>
  );
}
