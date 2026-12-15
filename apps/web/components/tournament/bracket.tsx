import type { BracketMatch, BracketRound, BracketStage } from "@lislestart/shared";
import { Chip } from "@/components/ui/chip";
import { Heading, nextLevel, type HeadingLevel } from "@/components/ui/heading";
import { Icon } from "@/components/ui/icon";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import {
  describeMatch,
  formatTime,
  MATCH_STATUS_LABELS,
  matchName,
  pickLabel,
  roundsBySide,
  SIDE_LABELS,
} from "@/lib/tournament/format";
import { MatchSheet } from "./match-sheet";
import { ScrollRegion } from "./section";
import { TeamSlot, type SlotOutcome } from "./team-slot";

function outcomeOf(match: BracketMatch, participantId: string | null): SlotOutcome {
  if (!match.winnerId || !participantId) return "none";
  return participantId === match.winnerId ? "winner" : "loser";
}

function MatchStatus({ match }: { match: BracketMatch }) {
  if (match.status === "live") return <Chip variant="live">{MATCH_STATUS_LABELS.live}</Chip>;
  if (match.status === "scheduled") {
    return (
      <span className="type-body-s text-fg-secondary">
        {MATCH_STATUS_LABELS.scheduled}
        {match.scheduledAt && (
          <>
            {" · "}
            <time dateTime={match.scheduledAt} className="type-mono-s">
              {formatTime(match.scheduledAt)}
            </time>
          </>
        )}
      </span>
    );
  }
  return <span className="type-body-s text-fg-secondary">{MATCH_STATUS_LABELS[match.status]}</span>;
}

/** Le badge n'a de sens qu'en session : sans compte, la fiche invite à se connecter. */
export function signedPickLabel(match: BracketMatch, predictions: TournamentPredictions) {
  if (!predictions.signedIn) return null;
  const locked = predictions.crowd?.map((c) => c.matchId) ?? null;
  return pickLabel(match, locked, predictions.mine);
}

export const NO_PREDICTIONS: TournamentPredictions = {
  crowd: null,
  friends: null,
  signedIn: false,
  tournamentId: "",
  mine: null,
};

/**
 * Un match : un bouton dont le nom accessible se lit en entier (« Quart de finale 1 : Les Hiboux 2,
 * Brise-Glace 0, Les Hiboux gagne ») et qui ouvre la fiche du match (aria-haspopup="dialog"). Le
 * rendu visuel est masqué aux lecteurs d'écran pour ne pas lire deux fois la même information.
 */
export function BracketMatchCard({
  round,
  match,
  predictions,
}: {
  round: BracketRound;
  match: BracketMatch;
  predictions: TournamentPredictions;
}) {
  const pick = signedPickLabel(match, predictions);
  const trigger = (
    <button
      type="button"
      data-match-id={match.id}
      className="relative w-full rounded-control text-left hover:bg-raised/50"
    >
      {/* Nom tiré du contenu plutôt que d'aria-label, qui devrait reprendre le texte visible (WCAG 2.5.3) */}
      <span className="sr-only">
        {describeMatch(round, match)}
        {pick && `, ${pick.toLowerCase()}`}
      </span>
      <div aria-hidden="true" className="flex flex-col gap-1.5">
        <div className="flex min-h-8 items-center justify-between gap-2">
          <MatchStatus match={match} />
          <span className="type-body-s text-fg-muted">BO{match.bestOf}</span>
        </div>
        {match.slots.map((slot, index) => (
          <TeamSlot key={index} slot={slot} outcome={outcomeOf(match, slot.participantId)} />
        ))}
        {pick && (
          <Chip
            variant="predict"
            icon={<Icon name={pick === "Pronostiqué" ? "check" : "target"} size={14} />}
            className="self-start"
          >
            {pick}
          </Chip>
        )}
      </div>
    </button>
  );
  return (
    <li>
      <MatchSheet
        match={match}
        name={matchName(round, match)}
        predictions={predictions}
        trigger={trigger}
      />
    </li>
  );
}

function Rounds({
  rounds,
  level,
  predictions,
}: {
  rounds: BracketRound[];
  level: HeadingLevel;
  predictions: TournamentPredictions;
}) {
  return (
    <div className="flex min-w-max gap-6">
      {rounds.map((round) => (
        <div key={`${round.side ?? ""}-${round.round}`} className="flex w-56 flex-col gap-4">
          <Heading level={level} className="type-overline text-fg-muted">
            {round.label}
          </Heading>
          {/* Les tours suivants se centrent entre les matchs qui les alimentent, comme sur la maquette */}
          <ol className="flex flex-1 flex-col justify-around gap-5">
            {round.matches.map((match) => (
              <BracketMatchCard
                key={match.id}
                round={round}
                match={match}
                predictions={predictions}
              />
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

/**
 * Arbre d'une étape. Élimination simple : un titre par tour au niveau `level`.
 * Élimination double : un titre par partie (tableau principal, repêchage, grande finale) au niveau
 * `level`, puis un titre par tour au niveau suivant.
 */
export function Bracket({
  stage,
  level,
  predictions = NO_PREDICTIONS,
}: {
  stage: BracketStage;
  level: HeadingLevel;
  predictions?: TournamentPredictions;
}) {
  const sides = roundsBySide(stage.rounds);
  const hasSides = sides.some((group) => group.side !== null);

  if (!hasSides) {
    return (
      <ScrollRegion label={`Arbre ${stage.name}, défilement horizontal`}>
        <Rounds rounds={stage.rounds} level={level} predictions={predictions} />
      </ScrollRegion>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {sides.map((group) => {
        const title = group.side ? SIDE_LABELS[group.side] : stage.name;
        return (
          <div key={group.side ?? "main"} className="flex flex-col gap-4">
            <Heading level={level} className="type-heading text-fg">
              {title}
            </Heading>
            <ScrollRegion label={`${title}, défilement horizontal`}>
              <Rounds rounds={group.rounds} level={nextLevel(level)} predictions={predictions} />
            </ScrollRegion>
          </div>
        );
      })}
    </div>
  );
}
