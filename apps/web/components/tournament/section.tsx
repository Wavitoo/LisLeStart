import type { ReactNode } from "react";
import { TOURNAMENT_SECTIONS, type TournamentSectionKey } from "./section-nav";

/** Données d'une section : chargées, ou en erreur (les autres sections restent affichées). */
export type SectionData<T> = { ok: true; data: T } | { ok: false };

/** Une section en panne n'empêche pas d'afficher les autres. */
export async function load<T>(promise: Promise<T>): Promise<SectionData<T>> {
  try {
    return { ok: true, data: await promise };
  } catch {
    return { ok: false };
  }
}

export function TournamentSection({
  section,
  children,
}: {
  section: TournamentSectionKey;
  children: ReactNode;
}) {
  const { id, title } = TOURNAMENT_SECTIONS[section];
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      // scroll-mt : la cible d'une ancre n'est pas cachée par la navigation collante
      className="flex min-w-0 scroll-mt-24 flex-col gap-5 rounded-card border border-line bg-surface p-4 sm:p-6"
    >
      <h2 id={`${id}-title`} className="type-display-m text-fg">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-field border border-dashed border-line-strong p-5 type-body-m text-fg-secondary">
      {children}
    </p>
  );
}

export function SectionError({ what }: { what: string }) {
  return (
    <p className="rounded-field border-2 border-alert bg-alert-soft p-5 type-body-m text-alert-text">
      <span aria-hidden="true">⚠ </span>
      Impossible de charger {what} pour le moment : recharge la page dans un instant.
    </p>
  );
}

/**
 * Conteneur à défilement horizontal, focalisable pour défiler aux flèches du clavier
 * (WCAG 2.1.1). Une seule tabulation : aucun élément focalisable à l'intérieur.
 */
export function ScrollRegion({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="-mx-1 overflow-x-auto px-1 py-1 [scrollbar-color:var(--color-line-strong)_transparent]"
    >
      {children}
    </div>
  );
}

/** Section en cours de chargement : le titre reste en place, le contenu arrive en streaming. */
export function SectionLoading({ section }: { section: TournamentSectionKey }) {
  return (
    <TournamentSection section={section}>
      <p role="status" className="type-body-m text-fg-secondary">
        Chargement {TOURNAMENT_SECTIONS[section].loading}…
      </p>
      <div
        aria-hidden="true"
        className="h-48 animate-pulse rounded-field bg-raised motion-reduce:animate-none"
      />
    </TournamentSection>
  );
}
