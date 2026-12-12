import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cx } from "@/lib/cx";

/** Fil d'Ariane + titre de page du back-office (maquette « Admin — questions Pick'em »). */
export function AdminPageHeader({
  crumbs = [],
  title,
  intro,
  actions,
}: {
  crumbs?: { href: string; label: string }[];
  title: string;
  intro?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      {crumbs.length > 0 && (
        <nav aria-label="Fil d'Ariane">
          <ol className="flex flex-wrap items-center gap-1.5 type-body-m">
            {crumbs.map((crumb) => (
              <li key={crumb.href} className="flex items-center gap-1.5">
                <Link
                  href={crumb.href}
                  className="text-fg-muted underline-offset-2 hover:underline"
                >
                  {crumb.label}
                </Link>
                <Icon name="chevron-right" size={14} />
              </li>
            ))}
            <li aria-current="page" className="type-body-m-strong text-fg-secondary">
              {title}
            </li>
          </ol>
        </nav>
      )}
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="type-display-xl break-words text-fg">{title}</h1>
          {intro && <p className="type-body-m text-fg-muted">{intro}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
      </div>
    </div>
  );
}

/** Carte de section : un h2 relié par aria-labelledby, ancre facultative pour la navigation. */
export function AdminPanel({
  id,
  title,
  description,
  children,
  className,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cx(
        "flex min-w-0 scroll-mt-24 flex-col gap-4 rounded-card border border-line bg-surface p-5",
        className,
      )}
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="type-headline text-fg">
          {title}
        </h2>
        {description && <p className="type-body-s text-fg-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** Lien de raccourci au style des boutons (primaire lime ou secondaire bordé). */
export function LinkButton({
  href,
  children,
  variant = "secondary",
  external = false,
}: {
  href: string;
  children: ReactNode;
  variant?: "primary" | "secondary" | "small";
  external?: boolean;
}) {
  const className = cx(
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap type-label",
    variant === "primary" && "h-12 rounded-control bg-lime px-5.5 text-on-accent",
    variant === "secondary" && "h-12 rounded-control border-2 border-line-strong px-5.5 text-fg",
    variant === "small" && "h-11 rounded-field border border-line-strong px-3 text-fg",
  );
  if (external) {
    return (
      <a href={href} className={className} target="_blank" rel="noreferrer">
        {children}
        <span className="sr-only"> (nouvel onglet)</span>
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

/** Donnée indisponible : la page reste utilisable, seul le bloc concerné l'indique. */
export function Unavailable({ what }: { what: string }) {
  return (
    <p className="rounded-field border-2 border-alert bg-alert-soft p-4 type-body-m text-alert-text">
      <span aria-hidden="true">⚠ </span>
      Impossible de charger {what} pour le moment : recharge la page dans un instant.
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-field border border-dashed border-line-strong p-4 type-body-m text-fg-secondary">
      {children}
    </p>
  );
}

/** Tableau de données au style de la maquette ; défile seul sur petit écran. */
export function DataTable({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={caption} tabIndex={0} className="-mx-1 overflow-x-auto px-1">
      <table className="w-full border-collapse text-left type-body-m text-fg [&_tbody_th]:border-t [&_tbody_th]:border-line [&_tbody_th]:px-3 [&_tbody_th]:py-2.5 [&_tbody_th]:align-top [&_td]:border-t [&_td]:border-line [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-top [&_thead_th]:px-3 [&_thead_th]:py-2 [&_thead_th]:type-caption [&_thead_th]:text-fg-muted">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}
