import type {
  BracketMatch,
  BracketRound,
  LeaderboardEntry,
  MatchCrowd,
  ScheduledMatch,
  StageStandings,
} from "@lislestart/shared";
import type { ReactNode } from "react";
import { opposition } from "@/components/tournament/schedule-section";
import type { SectionData } from "@/components/tournament/section";
import { Icon } from "@/components/ui/icon";
import { cx } from "@/lib/cx";
import type { LiveMatch } from "@/lib/tournament/dashboard";
import {
  describeMatch,
  formatTime,
  matchName,
  MATCH_STATUS_LABELS,
  SIDE_LABELS,
  slotKind,
  slotLabel,
} from "@/lib/tournament/format";

/*
 * Panneaux du dashboard projeté (maquette 2019:695 et 2014:591). Tout le texte fait au moins
 * 18 px à 1080p ; les états ont un mot ou une icône en plus de la couleur.
 */

const NUMBER = new Intl.NumberFormat("fr-FR");

export function Panel({
  title,
  aside,
  className,
  children,
}: {
  title: string;
  aside?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cx(
        "flex min-h-0 flex-col gap-4 overflow-hidden rounded-card border border-line bg-surface px-8 py-7",
        className,
      )}
    >
      <div className="flex items-center gap-4">
        <h2 className="flex-1 type-display-dash text-fg">{title}</h2>
        {aside && <p className="type-body-l text-fg-muted">{aside}</p>}
      </div>
      {children}
    </section>
  );
}

function Unavailable({ children }: { children: ReactNode }) {
  return <p className="type-body-dash text-fg-muted">{children}</p>;
}

/** Match en cours : score géant et répartition du public (visible car le match est verrouillé). */
export function LiveMatchPanel({
  live,
  crowd,
}: {
  live: LiveMatch | null;
  crowd: MatchCrowd[] | null;
}) {
  if (!live) {
    return (
      <Panel title="Match en cours">
        <Unavailable>Aucun match en cours pour l&apos;instant.</Unavailable>
      </Panel>
    );
  }
  const { round, match } = live;
  const [a, b] = match.slots;
  const share = crowd?.find((c) => c.matchId === match.id);
  const percent = (participantId: string | null | undefined) =>
    share?.winners.find((w) => w.participantId === participantId)?.percent ?? 0;
  const nameA = a ? slotLabel(a) : "À déterminer";
  const nameB = b ? slotLabel(b) : "À déterminer";

  return (
    <section
      aria-labelledby="match-en-cours"
      className="flex flex-col gap-5.5 rounded-card border border-line bg-surface px-8 pt-7 pb-8"
    >
      <div className="flex items-center gap-4 type-body-dash">
        <h2 id="match-en-cours" className="flex-1 text-fg-secondary uppercase">
          Match en cours · {matchName(round, match)} · BO{match.bestOf}
        </h2>
        {match.station && <p className="text-fg-muted">{match.station}</p>}
      </div>

      <p className="sr-only">{describeMatch(round, match)}</p>
      <div aria-hidden="true" className="flex items-center gap-8 text-fg">
        <span className="min-w-0 flex-1 break-words type-display-xxl">{nameA}</span>
        <span className="shrink-0 type-mono-xl whitespace-nowrap">
          {a?.score ?? 0} – {b?.score ?? 0}
        </span>
        <span className="min-w-0 flex-1 break-words text-right type-display-xxl">{nameB}</span>
      </div>

      {share && share.predictionCount > 0 ? (
        <>
          <div aria-hidden="true" className="flex h-7 gap-1">
            <div
              className="rounded-l-full bg-lime"
              style={{ width: `${percent(a?.participantId)}%` }}
            />
            <div className="flex-1 rounded-r-full bg-violet" />
          </div>
          <div className="flex gap-4 type-body-dash">
            <p className="flex-1 text-lime-text">
              {percent(a?.participantId)} % voient {nameA} gagner
            </p>
            <p className="text-violet-text">
              {percent(b?.participantId)} % {nameB}
            </p>
          </div>
          <p className="type-body-l text-fg-muted">
            {NUMBER.format(share.predictionCount)} pronostics · fermés depuis le début du match
          </p>
        </>
      ) : (
        <p className="type-body-l text-fg-muted">Répartition du public indisponible.</p>
      )}
    </section>
  );
}

type SlotState = "live" | "winner" | "loser" | "none" | "tbd";

function slotState(match: BracketMatch, slot: BracketMatch["slots"][number]): SlotState {
  if (slotKind(slot) !== "participant") return "tbd";
  if (match.status === "live") return "live";
  if (!match.winnerId) return "none";
  return slot.participantId === match.winnerId ? "winner" : "loser";
}

const SLOT_STYLES: Record<SlotState, string> = {
  live: "border-2 border-lime-line bg-lime-soft text-fg",
  winner: "border border-line bg-raised text-fg",
  loser: "border border-line bg-raised text-fg-muted",
  none: "border border-line bg-raised text-fg",
  tbd: "border border-dashed border-line-strong text-fg-muted",
};

function caption(match: BracketMatch, round: BracketRound): string {
  const parts = [matchName(round, match)];
  if (match.status === "scheduled" && match.scheduledAt) parts.push(formatTime(match.scheduledAt));
  else parts.push(MATCH_STATUS_LABELS[match.status].toLowerCase());
  if (match.station) parts.push(match.station.toLowerCase());
  return parts.join(" · ");
}

/**
 * Arbre simplifié pour la projection : une colonne par tour, les tours suivants centrés entre
 * les matchs qui les alimentent. Chaque match est lu en une phrase (describeMatch).
 */
// shortcut: pas de traits de liaison entre les tours, à dessiner si le jury les réclame.
export function BracketPanel({ result }: { result: SectionData<BracketRound[]> }) {
  if (!result.ok) {
    return (
      <Panel title="Arbre" className="flex-1">
        <Unavailable>Arbre indisponible pour le moment.</Unavailable>
      </Panel>
    );
  }
  const side = result.data[0]?.side;
  return (
    <Panel title={side ? SIDE_LABELS[side] : "Arbre"} className="flex-1">
      <div className="grid min-h-0 flex-1 auto-cols-fr grid-flow-col gap-x-18">
        {result.data.map((round) => (
          <div key={`${round.side ?? ""}-${round.round}`} className="flex min-w-0 flex-col">
            <h3 className="sr-only">{round.label}</h3>
            <ol className="flex flex-1 flex-col justify-around gap-4">
              {round.matches.map((match) => (
                <li key={match.id}>
                  <p className="sr-only">{describeMatch(round, match)}</p>
                  <div aria-hidden="true" className="flex flex-col gap-1">
                    {/* Comme la maquette : légende seulement pour les matchs pas encore joués */}
                    {match.status !== "done" && match.status !== "forfeit" && (
                      <p className="truncate type-body-l text-fg-muted">{caption(match, round)}</p>
                    )}
                    {match.slots.map((slot, index) => {
                      const state = slotState(match, slot);
                      return (
                        <div
                          key={index}
                          className={cx(
                            "flex min-h-9.5 items-center gap-2.5 rounded-nav px-4",
                            SLOT_STYLES[state],
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate type-body-l">
                            {slotLabel(slot)}
                          </span>
                          {state === "winner" && <Icon name="check" size={20} />}
                          {state !== "tbd" && slot.score !== null && (
                            <span
                              className={cx(
                                "type-mono-m",
                                (state === "winner" || state === "live") && "text-lime-text",
                              )}
                            >
                              {slot.score}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** Classement de l'étape (poules, suisse…), une table par groupe. */
export function StandingsPanel({ result }: { result: SectionData<StageStandings[]> }) {
  const stage = result.ok
    ? result.data.findLast((s) => s.groups.some((g) => g.rows.length > 0))
    : undefined;
  if (!stage) {
    return (
      <Panel title="Classement" className="flex-1">
        <Unavailable>
          {result.ok
            ? "Le classement apparaîtra après les premiers résultats."
            : "Classement indisponible pour le moment."}
        </Unavailable>
      </Panel>
    );
  }
  const groups = stage.groups.filter((g) => g.rows.length > 0);
  const th = "px-4 py-2 text-left type-body-l text-fg-muted uppercase";
  // Plus de deux poules : lignes serrées et en-têtes réservés aux lecteurs d'écran pour tenir en 1080p.
  const compact = groups.length > 2;
  const td = cx("px-4 text-fg-secondary", compact ? "py-0.5 type-mono-m" : "py-1.5 type-mono-dash");
  return (
    <Panel title={`Classement · ${stage.stageName}`} className="flex-1">
      <div className={cx("grid min-h-0 gap-6", groups.length > 1 && "xl:grid-cols-2")}>
        {groups.map((group) => (
          <table key={group.id} className="w-full border-separate border-spacing-y-0.5">
            <caption
              className={cx(
                "pb-1 text-left type-body-dash text-fg-secondary",
                groups.length === 1 && "sr-only",
              )}
            >
              {group.name ?? stage.stageName}
            </caption>
            <thead className={compact ? "sr-only" : "bg-sidebar"}>
              <tr>
                <th scope="col" className={cx(th, "rounded-l-nav")}>
                  Rang
                </th>
                <th scope="col" className={th}>
                  Nom
                </th>
                <th scope="col" className={th}>
                  <span aria-hidden="true">V – N – D</span>
                  <span className="sr-only">Victoires, nuls, défaites</span>
                </th>
                <th scope="col" className={cx(th, "rounded-r-nav")}>
                  Points
                </th>
              </tr>
            </thead>
            <tbody>
              {group.rows.map((row) => (
                <tr key={row.participantId}>
                  <td className={cx(td, row.rank <= 3 && "text-lime-text")}>{row.rank}</td>
                  <th
                    scope="row"
                    className={cx(
                      "px-4 text-left text-fg",
                      compact ? "py-0.5 type-body-l" : "py-1.5 type-body-dash",
                    )}
                  >
                    {row.name}
                  </th>
                  <td className={cx(td, "whitespace-nowrap")}>
                    {row.wins} – {row.draws ?? 0} – {row.losses}
                  </td>
                  <td className={td}>{row.points === null ? "—" : NUMBER.format(row.points)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
    </Panel>
  );
}

/** Top 5 des pronostiqueurs du tournoi. */
export function LeadersPanel({ result }: { result: SectionData<LeaderboardEntry[]> }) {
  return (
    <Panel title="Top pronostiqueurs" aside="Tournoi" className="shrink-0">
      {!result.ok ? (
        <Unavailable>Classement indisponible pour le moment.</Unavailable>
      ) : result.data.length === 0 ? (
        <Unavailable>Aucun pronostic résolu pour l&apos;instant.</Unavailable>
      ) : (
        <ol>
          {result.data.slice(0, 5).map((entry) => (
            <li
              key={entry.userId}
              className="flex items-center gap-5 border-b border-line py-2.5 last:border-b-0"
            >
              <span
                className={cx(
                  "w-9 type-mono-dash",
                  entry.rank === 1 ? "text-lime-text" : "text-fg-muted",
                )}
              >
                {entry.rank}
              </span>
              <span className="min-w-0 flex-1 truncate type-body-dash text-fg">
                {entry.displayName}
              </span>
              <span className="type-mono-dash text-fg whitespace-nowrap">
                {NUMBER.format(entry.points)}
                <span className="sr-only"> points</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function NextRow({ match }: { match: ScheduledMatch }) {
  const over = match.status === "done" || match.status === "forfeit";
  return (
    <li className="flex items-center gap-5 py-3">
      <time
        dateTime={match.scheduledAt}
        className={cx("type-mono-dash", over ? "text-fg-muted" : "text-lime-text")}
      >
        {formatTime(match.scheduledAt)}
      </time>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className={cx("truncate type-body-dash", over ? "text-fg-secondary" : "text-fg")}>
          {opposition(match)}
        </p>
        <p className="truncate type-body-l text-fg-muted">
          {over
            ? MATCH_STATUS_LABELS[match.status]
            : [match.roundLabel, match.station?.toLowerCase()].filter(Boolean).join(" · ")}
        </p>
      </div>
    </li>
  );
}

/** Prochains matchs puis derniers résultats. */
export function UpNextPanel({
  result,
}: {
  result: SectionData<{ next: ScheduledMatch[]; results: ScheduledMatch[] }>;
}) {
  return (
    <Panel title="À suivre" className="flex-1">
      {!result.ok ? (
        <Unavailable>Planning indisponible pour le moment.</Unavailable>
      ) : result.data.next.length + result.data.results.length === 0 ? (
        <Unavailable>Aucun match planifié.</Unavailable>
      ) : (
        <>
          {result.data.next.length > 0 && (
            <ul aria-label="Prochains matchs">
              {result.data.next.map((m) => (
                <NextRow key={m.id} match={m} />
              ))}
            </ul>
          )}
          {result.data.results.length > 0 && (
            <ul aria-label="Derniers résultats">
              {result.data.results.map((m) => (
                <NextRow key={m.id} match={m} />
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}
