import type { LeaderboardEntry } from "@lislestart/shared";
import { cx } from "@/lib/cx";

/** Ligne de classement (maquette LeaderRow) : rang, initiale, pseudo, points ; ma ligne en relief. */
export function LeaderRow({ entry, isMe }: { entry: LeaderboardEntry; isMe: boolean }) {
  return (
    <li
      className={cx(
        "flex min-h-14 items-center gap-3 rounded-control pr-4 pl-3",
        isMe && "border border-violet bg-violet-soft",
      )}
    >
      <span className="w-7 shrink-0 text-right type-mono-s text-fg-muted">
        <span className="sr-only">Rang </span>
        {entry.rank}
      </span>
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-full border border-violet bg-violet-soft type-label text-violet-text"
      >
        {entry.displayName.charAt(0).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1 truncate type-body-m-strong text-fg">
        {entry.displayName}
        {isMe && " (moi)"}
      </span>
      <span className="type-mono-s whitespace-nowrap text-fg">
        {entry.points.toLocaleString("fr-FR")}
        <span className="sr-only"> points</span>
      </span>
    </li>
  );
}
