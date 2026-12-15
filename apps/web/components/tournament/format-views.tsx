import type { BracketStage } from "@lislestart/shared";
import { Heading, nextLevel, type HeadingLevel } from "@/components/ui/heading";
import { TintedIcon } from "@/components/ui/icon";
import { cx } from "@/lib/cx";
import { formatTime, matchName, MATCH_STATUS_LABELS } from "@/lib/tournament/format";
import { ffaRanking, participantPaths, resultFor, roundRobinPools } from "@/lib/tournament/formats";
import { ScrollRegion } from "./section";

/*
 * Affichages d'une étape autres que l'arbre : grille des poules, parcours par participant,
 * manches FFA classées. Chaque résultat est écrit en toutes lettres (V, D, N, place), jamais porté
 * par la seule couleur.
 */

const OUTCOME = {
  win: { short: "V", label: "victoire", className: "bg-lime-soft text-lime-text" },
  loss: { short: "D", label: "défaite", className: "bg-alert-soft text-alert-text" },
  draw: { short: "N", label: "nul", className: "bg-raised text-fg-secondary" },
} as const;

const th = "px-3 py-2 type-overline text-fg-muted";
const td = "border border-line px-2 py-2 text-center";

/** Poules : grille croisée, une ligne et une colonne par participant (lecture « ligne contre colonne »). */
export function RoundRobinView({ stage, level }: { stage: BracketStage; level: HeadingLevel }) {
  const pools = roundRobinPools(stage);
  return (
    <div className="flex flex-col gap-8">
      {pools.map((pool, index) => {
        const title = pools.length > 1 ? `Poule ${String.fromCharCode(65 + index)}` : stage.name;
        return (
          <div key={title} className="flex flex-col gap-3">
            <Heading level={level} className="type-overline text-fg-muted">
              {title}
            </Heading>
            <ScrollRegion label={`${title}, grille des rencontres, défilement horizontal`}>
              <table className="border-collapse">
                <caption className="sr-only">
                  {title} : chaque case donne le résultat du participant de la ligne contre celui de
                  la colonne.
                </caption>
                <thead>
                  <tr>
                    <td />
                    {pool.entrants.map((e) => (
                      <th key={e.id} scope="col" className={cx(th, "max-w-28 text-center")}>
                        {e.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {pool.entrants.map((row) => (
                    <tr key={row.id}>
                      <th scope="row" className={cx(th, "text-left whitespace-nowrap")}>
                        {row.name}
                      </th>
                      {pool.entrants.map((col) => {
                        if (row.id === col.id) {
                          return (
                            <td key={col.id} className={cx(td, "bg-sidebar text-fg-muted")}>
                              <span aria-hidden="true">—</span>
                              <span className="sr-only">même participant</span>
                            </td>
                          );
                        }
                        const match = pool.between(row.id, col.id);
                        if (!match) {
                          return (
                            <td key={col.id} className={cx(td, "text-fg-muted")}>
                              <span aria-hidden="true">·</span>
                              <span className="sr-only">pas de rencontre</span>
                            </td>
                          );
                        }
                        const result = resultFor(match, row.id);
                        if (result.outcome === "pending") {
                          return (
                            <td key={col.id} className={cx(td, "type-caption text-fg-muted")}>
                              {match.scheduledAt ? (
                                <time dateTime={match.scheduledAt} className="type-mono-s">
                                  {formatTime(match.scheduledAt)}
                                </time>
                              ) : (
                                MATCH_STATUS_LABELS[match.status]
                              )}
                            </td>
                          );
                        }
                        const style = OUTCOME[result.outcome];
                        return (
                          <td key={col.id} className={cx(td, style.className)}>
                            <span className="type-label">
                              <span aria-hidden="true">{style.short} </span>
                              <span className="sr-only">{style.label} </span>
                              <span className="type-mono-s">{result.score}</span>
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
          </div>
        );
      })}
    </div>
  );
}

/** Parcours : une ligne par participant, une colonne par tour, puis le bilan victoires-défaites. */
export function PathView({ stage, level }: { stage: BracketStage; level: HeadingLevel }) {
  const paths = participantPaths(stage);
  return (
    <div className="flex flex-col gap-3">
      <Heading level={level} className="type-overline text-fg-muted">
        Parcours · {stage.name}
      </Heading>
      <ScrollRegion label={`Parcours ${stage.name}, défilement horizontal`}>
        <table className="border-collapse">
          <caption className="sr-only">
            Parcours de chaque participant : résultat, score et adversaire à chaque tour, puis
            bilan.
          </caption>
          <thead>
            <tr>
              <th scope="col" className={cx(th, "text-left")}>
                Participant
              </th>
              {stage.rounds.map((round) => (
                <th
                  key={`${round.side ?? ""}-${round.round}`}
                  scope="col"
                  className={cx(th, "text-center")}
                >
                  {round.label}
                </th>
              ))}
              <th scope="col" className={cx(th, "text-center")}>
                Bilan
              </th>
            </tr>
          </thead>
          <tbody>
            {paths.map((path) => (
              <tr key={path.entrant.id}>
                <th scope="row" className={cx(th, "text-left whitespace-nowrap")}>
                  {path.entrant.name}
                </th>
                {path.cells.map((cell, index) => {
                  if (!cell) {
                    return (
                      <td key={index} className={cx(td, "text-fg-muted")}>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">ne joue pas</span>
                      </td>
                    );
                  }
                  const style = cell.outcome === "pending" ? null : OUTCOME[cell.outcome];
                  return (
                    <td key={index} className={cx(td, "min-w-28", style?.className)}>
                      {style ? (
                        <span className="type-label">
                          <span aria-hidden="true">{style.short} </span>
                          <span className="sr-only">{style.label} </span>
                          <span className="type-mono-s">{cell.score}</span>
                        </span>
                      ) : (
                        <span className="type-caption text-fg-muted">
                          {MATCH_STATUS_LABELS[cell.match.status]}
                        </span>
                      )}
                      {cell.opponents && (
                        <span className="block type-caption">contre {cell.opponents}</span>
                      )}
                    </td>
                  );
                })}
                <td className={cx(td, "type-mono-s")}>
                  <span aria-hidden="true">
                    {path.wins}-{path.losses}
                  </span>
                  <span className="sr-only">
                    {path.wins} victoire{path.wins > 1 ? "s" : ""}, {path.losses} défaite
                    {path.losses > 1 ? "s" : ""}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
    </div>
  );
}

const placeLabel = (rank: number) => (rank === 1 ? "1re place" : `${rank}e place`);

/** FFA : une carte par manche, participants classés par points, place en chiffre et en mot. */
export function FfaView({ stage, level }: { stage: BracketStage; level: HeadingLevel }) {
  return (
    <div className="flex flex-col gap-8">
      {stage.rounds.map((round) => (
        <div key={`${round.side ?? ""}-${round.round}`} className="flex flex-col gap-4">
          <Heading level={level} className="type-overline text-fg-muted">
            {round.label}
          </Heading>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {round.matches.map((match) => {
              const ranking = ffaRanking(match);
              const name = matchName(round, match);
              return (
                <li
                  key={match.id}
                  className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4"
                >
                  <Heading
                    level={nextLevel(level)}
                    className="flex items-center justify-between gap-2 type-body-m-strong text-fg"
                  >
                    {name}
                    <span className="type-body-s font-normal text-fg-muted">
                      {match.status === "done"
                        ? MATCH_STATUS_LABELS.done
                        : match.scheduledAt
                          ? formatTime(match.scheduledAt)
                          : MATCH_STATUS_LABELS[match.status]}
                    </span>
                  </Heading>
                  <ol className="flex flex-col gap-1.5">
                    {ranking.map(({ slot, rank }) => (
                      <li
                        key={slot.participantId}
                        className="flex min-h-9 items-center gap-3 rounded-nav bg-raised px-3"
                      >
                        <span className="w-14 type-mono-s text-fg-secondary">
                          {rank === null ? "—" : `${rank}${rank === 1 ? "re" : "e"}`}
                          {rank !== null && <span className="sr-only"> ({placeLabel(rank)})</span>}
                        </span>
                        {rank !== null && rank <= 3 && (
                          <TintedIcon
                            name={rank === 1 ? "crown" : "medal"}
                            size={16}
                            className="text-lime-line"
                          />
                        )}
                        <span className="flex-1 type-body-m text-fg">{slot.name}</span>
                        {slot.score !== null && (
                          <span className="type-mono-s text-fg">{slot.score} pts</span>
                        )}
                      </li>
                    ))}
                  </ol>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
