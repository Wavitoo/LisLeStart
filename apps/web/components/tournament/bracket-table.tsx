import type { BracketMatch, BracketRound, BracketStage } from "@lislestart/shared";
import { Heading, type HeadingLevel } from "@/components/ui/heading";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { plural } from "@/lib/plural";
import {
  formatTime,
  MATCH_STATUS_LABELS,
  matchName,
  roundsBySide,
  SIDE_LABELS,
  slotLabel,
  winnerName,
} from "@/lib/tournament/format";
import { NO_PREDICTIONS, signedPickLabel } from "./bracket";
import { MatchSheet } from "./match-sheet";
import { ScrollRegion } from "./section";

const th =
  "bg-raised px-3 py-2 text-left type-overline text-fg-muted first:rounded-l-field last:rounded-r-field";
const td = "border-t border-line px-3 py-2.5 align-top type-body-m text-fg";

function score(match: BracketMatch): string {
  const [a, b] = match.slots;
  if (!a || !b || a.score === null || b.score === null) return "—";
  return `${a.score} – ${b.score}`;
}

function RoundTable({
  round,
  predictions,
}: {
  round: BracketRound;
  predictions: TournamentPredictions;
}) {
  return (
    <table className="w-full min-w-xl border-collapse" data-round={round.label}>
      <caption className="pb-2 text-left">
        <span className="type-body-m-strong text-fg">{round.label}</span>
        <span className="type-caption text-fg-muted">
          {" "}
          · {plural(round.matches.length, "match")}
        </span>
      </caption>
      <thead>
        <tr>
          <th scope="col" className={th}>
            Match
          </th>
          <th scope="col" className={th}>
            Horaire
          </th>
          <th scope="col" className={th}>
            Participant 1
          </th>
          <th scope="col" className={th}>
            Participant 2
          </th>
          <th scope="col" className={th}>
            Score
          </th>
          <th scope="col" className={th}>
            Vainqueur
          </th>
          <th scope="col" className={th}>
            Format
          </th>
          <th scope="col" className={th}>
            État
          </th>
          <th scope="col" className={th}>
            Pronostics
          </th>
        </tr>
      </thead>
      <tbody>
        {round.matches.map((match) => {
          const winner = winnerName(match);
          const pick = signedPickLabel(match, predictions);
          const action = pick === "À pronostiquer" ? "Pronostiquer" : pick ? "Modifier" : "Fiche";
          return (
            <tr key={match.id} data-match-id={match.id}>
              <th scope="row" className={`${td} text-left font-semibold`}>
                {matchName(round, match)}
              </th>
              <td className={`${td} type-mono-s`}>
                {match.scheduledAt ? (
                  <time dateTime={match.scheduledAt}>{formatTime(match.scheduledAt)}</time>
                ) : (
                  "—"
                )}
              </td>
              {[0, 1].map((index) => {
                const slot = match.slots[index];
                return (
                  <td key={index} className={td}>
                    {slot ? slotLabel(slot) : "—"}
                  </td>
                );
              })}
              <td className={`${td} type-mono-s`}>{score(match)}</td>
              <td className={td}>
                {winner ? (
                  <>
                    <span aria-hidden="true" className="text-lime-text">
                      ✓{" "}
                    </span>
                    {winner}
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td className={td}>BO{match.bestOf}</td>
              <td className={td}>{MATCH_STATUS_LABELS[match.status]}</td>
              <td className={td}>
                <MatchSheet
                  match={match}
                  name={matchName(round, match)}
                  predictions={predictions}
                  trigger={
                    <button
                      type="button"
                      className="text-lime-text underline underline-offset-2"
                      aria-label={`${action} : ${matchName(round, match)}`}
                    >
                      {action}
                    </button>
                  }
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Vue liste (équivalente) d'une étape : un tableau par tour, un titre par partie d'arbre. */
export function BracketTable({
  stage,
  level,
  predictions = NO_PREDICTIONS,
}: {
  stage: BracketStage;
  level: HeadingLevel;
  predictions?: TournamentPredictions;
}) {
  const sides = roundsBySide(stage.rounds);
  return (
    <div className="flex flex-col gap-8">
      {sides.map((group) => {
        const title = group.side ? SIDE_LABELS[group.side] : null;
        return (
          <div key={group.side ?? "main"} className="flex flex-col gap-4">
            {title && (
              <Heading level={level} className="type-heading text-fg">
                {title}
              </Heading>
            )}
            <ScrollRegion label={`${title ?? `Arbre ${stage.name}`}, tableaux des matchs`}>
              <div className="flex flex-col gap-6">
                {group.rounds.map((round) => (
                  <RoundTable
                    key={`${round.side ?? ""}-${round.round}`}
                    round={round}
                    predictions={predictions}
                  />
                ))}
              </div>
            </ScrollRegion>
          </div>
        );
      })}
    </div>
  );
}
