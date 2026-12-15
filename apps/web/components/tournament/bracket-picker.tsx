"use client";

import type { BracketStage } from "@lislestart/shared";
import { useState, type FormEvent } from "react";
import { saveBracketPrediction } from "@/app/tournois/[id]/actions";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/choice";
import { Heading, type HeadingLevel } from "@/components/ui/heading";
import { resolvePicks, type PickableMatch, type Picks } from "@/lib/tournament/bracket-picks";
import { matchName, slotKind, slotLabel } from "@/lib/tournament/format";
import { plural } from "@/lib/plural";

function nameOf(item: PickableMatch, id: string | null): string {
  return item.slots.find((slot) => slot.participantId === id)?.name ?? "";
}

function PickRow({
  item,
  onPick,
}: {
  item: PickableMatch;
  onPick: (item: PickableMatch, winnerId: string) => void;
}) {
  const name = matchName(item.round, item.match);
  const ready = item.slots.every((slot) => slotKind(slot) === "participant");

  if (item.open && ready) {
    return (
      <RadioGroup
        label={name}
        name={`prono-${item.match.id}`}
        value={item.winnerId ?? ""}
        onValueChange={(winnerId) => onPick(item, winnerId)}
        options={item.slots.map((slot) => ({
          value: slot.participantId ?? "",
          label: slotLabel(slot),
        }))}
      />
    );
  }

  const status = item.open
    ? `en attente de ${item.slots.map(slotLabel).join(" et ")}`
    : `${nameOf(item, item.winnerId)} ${item.slots.some((s) => s.isBye) ? "passe (exempt)" : "gagne"}`;
  return (
    <p className="flex min-h-11 flex-col justify-center">
      <span className="type-label text-fg">{name}</span>
      <span className="type-body-s text-fg-muted">{status}</span>
    </p>
  );
}

// shortcut: élimination simple seulement, à étendre quand le moteur exposera les liens du repêchage
/**
 * Saisie d'un arbre complet au clavier : un groupe de boutons radio par match, dans l'ordre des
 * tours (Tab passe d'un match au suivant, les flèches choisissent le vainqueur). Chaque choix est
 * annoncé avec ses conséquences sur les tours suivants et la progression.
 */
export function BracketPicker({
  stage,
  level,
  tournamentId,
  saved = {},
}: {
  stage: BracketStage;
  level: HeadingLevel;
  tournamentId: string;
  /** Mon arbre déjà enregistré sur la phase. */
  saved?: Picks;
}) {
  const [picks, setPicks] = useState<Picks>(() => resolvePicks(stage.rounds, saved).picks);
  const [announcement, setAnnouncement] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const { rounds } = resolvePicks(stage.rounds, picks);
  const open = rounds.flat().filter((item) => item.open);
  const done = open.filter((item) => item.winnerId).length;
  const progress = `${done} sur ${plural(open.length, "match pronostiqué", "matchs pronostiqués")}`;

  const pick = (item: PickableMatch, winnerId: string) => {
    const next = resolvePicks(stage.rounds, { ...picks, [item.match.id]: winnerId });
    const cleared = Object.keys(picks).filter((id) => id !== item.match.id && !next.picks[id]);
    const count = Object.keys(next.picks).length;
    setPicks(next.picks);
    setAnnouncement(
      [
        `${nameOf(item, winnerId)} choisi pour ${matchName(item.round, item.match)}.`,
        cleared.length > 0 &&
          `${plural(cleared.length, "pronostic suivant effacé", "pronostics suivants effacés")}.`,
        `${count} sur ${open.length}.`,
      ]
        .filter(Boolean)
        .join(" "),
    );
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (done === 0) {
      setError("Choisis au moins un vainqueur avant de valider ton arbre.");
      return;
    }
    setPending(true);
    setError("");
    const result = await saveBracketPrediction(
      tournamentId,
      stage.id,
      Object.entries(picks).map(([matchId, winnerTeamId]) => ({ matchId, winnerTeamId })),
    );
    setPending(false);
    if (result.ok) {
      const { picked, expected } = result.data.completeness;
      setAnnouncement(
        `Arbre enregistré : ${picked} sur ${plural(expected, "match pronostiqué", "matchs pronostiqués")}.`,
      );
    } else {
      setError(result.message);
    }
  }

  return (
    <form className="flex flex-col gap-6" onSubmit={submit}>
      <p className="type-body-m text-fg-secondary">
        Choisissez le vainqueur de chaque match : Tab passe au match suivant, les flèches changent
        de vainqueur. Les tours suivants se remplissent avec vos choix.
      </p>
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {rounds.map((items, index) => {
          const round = stage.rounds[index];
          if (!round) return null;
          return (
            <section key={round.round} className="flex flex-col gap-4">
              <Heading level={level} className="type-overline text-fg-muted">
                {round.label}
              </Heading>
              <ol className="flex flex-col gap-4">
                {items.map((item) => (
                  <li key={item.match.id}>
                    <PickRow item={item} onPick={pick} />
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {error && (
        <p role="alert" className="type-body-s text-alert-text">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <p className="type-mono-s text-fg-secondary">{progress}</p>
        <Button type="submit" variant="primary" loading={pending} loadingLabel="Envoi…">
          Valider mon arbre
        </Button>
      </div>
    </form>
  );
}
