import type { BadgeProgress } from "@lislestart/shared";
import { TintedIcon } from "@/components/ui/icon";
import { cx } from "@/lib/cx";
import { badgeIcon, shortDate } from "./badge-format";

/**
 * Badge de profil (composant Figma « Badge ») : obtenu = médaille lime + date ou tournoi ;
 * verrouillé = contour pointillé + progression écrite, jamais la couleur seule.
 */
function BadgeCard({ badge }: { badge: BadgeProgress }) {
  const earned = badge.earnedAt !== null;
  return (
    <li
      className={cx(
        "flex flex-col items-center gap-2.5 rounded-panel border px-3.5 pt-4.5 pb-4 text-center",
        earned ? "border-line bg-surface" : "border-dashed border-line-strong",
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "flex size-14 items-center justify-center rounded-full",
          earned
            ? "border-2 border-lime-line bg-lime-soft text-lime-line"
            : "bg-raised text-fg-muted",
        )}
      >
        <TintedIcon name={badgeIcon(badge.id)} size={26} />
      </span>
      <h3 className={cx("type-body-m-strong", earned ? "text-fg" : "text-fg-secondary")}>
        {badge.name}
      </h3>
      <p className="type-caption text-fg-muted">{badge.description}</p>
      <p
        className={cx(
          "inline-flex items-center gap-1 rounded-full py-0.75 pr-2.5 pl-2 type-caption",
          earned ? "bg-lime-soft text-lime-text" : "bg-raised text-fg-muted",
        )}
      >
        <TintedIcon name={earned ? "check" : "lock"} size={12} />
        {badge.earnedAt ? (
          (badge.tournamentName ?? `Obtenu le ${shortDate(badge.earnedAt)}`)
        ) : (
          <>
            <span className="sr-only">Verrouillé, progression :</span>
            {badge.progress} sur {badge.target}
          </>
        )}
      </p>
    </li>
  );
}

export function BadgeGrid({ badges }: { badges: BadgeProgress[] }) {
  const earned = badges.filter((badge) => badge.earnedAt);
  // Obtenus d'abord, comme sur la maquette
  const ordered = [...earned, ...badges.filter((badge) => !badge.earnedAt)];
  return (
    <section
      aria-labelledby="badges-titre"
      className="flex min-w-0 flex-1 flex-col gap-4 rounded-card border border-line bg-surface px-6 py-5.5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="badges-titre" className="type-display-s text-fg">
          Badges
        </h2>
        <p className="type-body-s text-fg-muted">
          {earned.length} obtenu{earned.length > 1 ? "s" : ""} sur {badges.length}
        </p>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9.75rem,1fr))] gap-3.5">
        {ordered.map((badge) => (
          <BadgeCard key={badge.id} badge={badge} />
        ))}
      </ul>
    </section>
  );
}
