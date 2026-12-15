"use client";

import type { BracketMatch, FriendPrediction, MatchCrowd } from "@lislestart/shared";
import * as Dialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { Chip } from "@/components/ui/chip";
import { Icon } from "@/components/ui/icon";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";
import { formatTime, MATCH_STATUS_LABELS } from "@/lib/tournament/format";
import { PredictForm } from "./predict-form";

const formatScore = ([a, b]: [number, number]) => `${a} – ${b}`;
const sameScore = (a: [number, number] | null | undefined, b: [number, number]) =>
  !!a && a[0] === b[0] && a[1] === b[1];

const count = (n: number) => n.toLocaleString("fr-FR");

const h3 = "type-headline text-fg";

function Header({ match, name }: { match: BracketMatch; name: string }) {
  const meta = [
    name,
    `BO${match.bestOf}`,
    match.scheduledAt && formatTime(match.scheduledAt),
    match.station?.toLowerCase(),
  ].filter(Boolean);
  return (
    <div className="flex items-center gap-3">
      {match.status === "live" ? (
        <Chip variant="live">{MATCH_STATUS_LABELS.live}</Chip>
      ) : (
        <Chip>{MATCH_STATUS_LABELS[match.status]}</Chip>
      )}
      <p className="flex-1 type-body-s text-fg-muted">{meta.join(" · ")}</p>
      <Dialog.Close
        aria-label="Fermer"
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-raised hover:bg-line"
      >
        <Icon name="x" size={14} />
      </Dialog.Close>
    </div>
  );
}

function Title({ match }: { match: BracketMatch }) {
  const [a, b] = match.slots;
  const played = a?.score != null && b?.score != null;
  const name = (slot: typeof a) => slot?.name ?? slot?.placeholder ?? "À déterminer";
  return (
    <Dialog.Title className="flex items-center gap-4 text-fg">
      <span className="flex-1 type-display-m">{name(a)}</span>
      <span className="type-mono-l whitespace-nowrap">
        {played ? formatScore([a.score ?? 0, b.score ?? 0]) : "vs"}
      </span>
      <span className="flex-1 text-right type-display-m">{name(b)}</span>
    </Dialog.Title>
  );
}

function Crowd({
  crowd,
  match,
  myScore,
}: {
  crowd: MatchCrowd;
  match: BracketMatch;
  myScore: [number, number] | null;
}) {
  const nameOf = (id: string) => match.slots.find((s) => s.participantId === id)?.name ?? "?";
  const [first, second] = crowd.winners;
  return (
    <section aria-labelledby="repartition" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h3 id="repartition" className={cx(h3, "flex-1")}>
          Répartition du public
        </h3>
        <span className="type-caption text-fg-muted">
          {count(crowd.predictionCount)} {crowd.predictionCount >= 2 ? "pronostics" : "pronostic"}
        </span>
      </div>
      {crowd.predictionCount === 0 || !first || !second ? (
        <p className="type-body-m text-fg-secondary">Personne n&apos;a pronostiqué ce match.</p>
      ) : (
        <>
          {/* La barre double la légende : masquée aux lecteurs d'écran, qui lisent le texte */}
          <div aria-hidden="true" className="flex h-3.5 gap-0.75 overflow-hidden rounded-full">
            <div className="bg-lime" style={{ width: `${first.percent}%` }} />
            <div className="flex-1 bg-violet" />
          </div>
          <p className="flex justify-between gap-4 type-body-m-strong">
            <span className="text-lime-text">
              {first.percent} % · {nameOf(first.participantId)} ({count(first.count)})
            </span>
            <span className="text-right text-violet-text">
              {nameOf(second.participantId)} ({count(second.count)}) · {second.percent} %
            </span>
          </p>
          {crowd.scores.length > 0 && (
            <>
              <h4 className="type-overline text-fg-muted">Score exact</h4>
              <ul className="flex flex-col gap-3">
                {crowd.scores.map(({ score, percent }) => {
                  const mine = sameScore(myScore, score);
                  return (
                    <li key={score.join("-")} className="flex items-center gap-3">
                      <span
                        className={cx(
                          "w-12 type-mono-s",
                          mine ? "text-violet-text" : "text-fg-secondary",
                        )}
                      >
                        {formatScore(score)}
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-2 flex-1 overflow-hidden rounded-full bg-sidebar"
                      >
                        <span
                          className={cx(
                            "block h-2 rounded-full",
                            mine ? "bg-violet" : "bg-line-strong",
                          )}
                          style={{ width: `${percent}%` }}
                        />
                      </span>
                      <span className="type-mono-s text-fg-secondary">{percent} %</span>
                      {mine && <span className="type-caption text-violet-text">mon choix</span>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

function Friends({
  predictions,
  groupNames,
  match,
}: {
  predictions: FriendPrediction[];
  groupNames: string[];
  match: BracketMatch;
}) {
  const nameOf = (id: string) => match.slots.find((s) => s.participantId === id)?.name ?? "?";
  if (predictions.length === 0) {
    return (
      <p className="type-body-m text-fg-secondary">
        {groupNames.length === 0
          ? "Rejoins un groupe d'amis pour comparer vos pronostics."
          : "Aucun pronostic de tes amis sur ce match."}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {predictions.map((p) => (
        <li
          key={p.userId}
          className={cx(
            "flex h-14 items-center gap-3 rounded-control pr-4 pl-3",
            p.isMe && "border border-violet bg-violet-soft",
          )}
        >
          {/* Colonne de rang vide, comme la ligne de classement de la maquette */}
          <span aria-hidden="true" className="w-7 shrink-0" />
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full border border-violet bg-violet-soft type-label text-violet-text"
          >
            {p.displayName.charAt(0).toUpperCase()}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="type-body-m-strong text-fg">
              {p.isMe ? `Moi · ${p.displayName}` : p.displayName}
              {p.isMe && <span className="sr-only"> (vous)</span>}
            </span>
            <span className="type-caption text-fg-muted">
              {nameOf(p.winnerId)}
              {p.score && ` ${formatScore(p.score)}`}
            </span>
          </span>
          {p.isMe && <span className="type-mono-s text-fg">Verrouillé</span>}
        </li>
      ))}
    </ul>
  );
}

function FriendsSection({
  predictions,
  match,
}: {
  predictions: TournamentPredictions;
  match: BracketMatch;
}) {
  const { friends, signedIn } = predictions;
  const groups = friends?.groupNames ?? [];
  let content: ReactNode;
  if (!signedIn) {
    content = (
      <p className="type-body-m text-fg-secondary">
        <a href="/connexion" className="text-lime-text underline underline-offset-2">
          Connecte-toi
        </a>{" "}
        pour voir les choix de tes amis.
      </p>
    );
  } else if (!friends) {
    content = (
      <p className="type-body-m text-fg-secondary">
        Les choix de tes amis sont indisponibles pour le moment.
      </p>
    );
  } else {
    const ofMatch = friends.matches.find((m) => m.matchId === match.id)?.predictions ?? [];
    content = <Friends predictions={ofMatch} groupNames={groups} match={match} />;
  }
  return (
    <section aria-labelledby="mes-amis" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h3 id="mes-amis" className={cx(h3, "flex-1")}>
          Mes amis
        </h3>
        {groups.length > 0 && (
          <span className="type-caption text-fg-muted">
            {groups.length === 1 ? `Groupe « ${groups[0]} »` : plural(groups.length, "groupe")}
          </span>
        )}
      </div>
      {content}
    </section>
  );
}

function Hidden() {
  return (
    <div className="flex items-center gap-3 rounded-control border border-line bg-raised px-4 py-3.5">
      <Icon name="lock" size={20} />
      <p className="flex flex-col">
        <span className="type-body-m-strong text-fg-secondary">
          Répartition et choix des amis au coup d&apos;envoi
        </span>
        <span className="type-caption text-fg-muted">
          Ton choix reste privé jusqu&apos;au début du match.
        </span>
      </p>
    </div>
  );
}

/** Le verrouillage est décidé par l'API : un match absent de la répartition est encore ouvert. */
export function MatchSheet({
  match,
  name,
  predictions,
  trigger,
}: {
  match: BracketMatch;
  name: string;
  predictions: TournamentPredictions;
  trigger: ReactNode;
}) {
  const crowd = predictions.crowd?.find((c) => c.matchId === match.id) ?? null;
  const myScore =
    predictions.friends?.matches
      .find((m) => m.matchId === match.id)
      ?.predictions.find((p) => p.isMe)?.score ?? null;

  let body: ReactNode;
  if (!crowd && (match.status === "scheduled" || match.status === "called")) {
    // Ouvert : le formulaire d'abord, la répartition restera cachée jusqu'au coup d'envoi.
    body = (
      <>
        <section aria-labelledby={`prono-${match.id}`} className="flex flex-col gap-3">
          <h3 id={`prono-${match.id}`} className={h3}>
            Mon pronostic
          </h3>
          <PredictForm match={match} predictions={predictions} />
        </section>
        <Hidden />
      </>
    );
  } else if (!predictions.crowd) {
    body = (
      <p className="type-body-m text-fg-secondary">
        La répartition du public est indisponible pour le moment.
      </p>
    );
  } else if (!crowd) {
    body = <Hidden />;
  } else {
    body = (
      <>
        <Crowd crowd={crowd} match={match} myScore={myScore} />
        <FriendsSection predictions={predictions} match={match} />
        <p className="flex items-start gap-2.5 type-caption text-fg-muted">
          <Icon name="eye" size={18} />
          Visible depuis le coup d&apos;envoi. Avant, la répartition et les choix de tes amis
          restent cachés pour ne pas influencer les pronostics.
        </p>
      </>
    );
  }

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-night/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-2rem)] max-w-140 -translate-x-1/2 -translate-y-1/2 flex-col gap-6 overflow-y-auto rounded-card border border-line bg-surface px-8 pt-6 pb-7 shadow-[0_24px_64px_-8px_#05081459]"
        >
          <Header match={match} name={name} />
          <Title match={match} />
          {body}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
