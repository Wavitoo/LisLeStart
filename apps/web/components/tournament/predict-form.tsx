"use client";

import type { BracketMatch } from "@lislestart/shared";
import { useState, type FormEvent } from "react";
import { predictMatch } from "@/app/tournois/[id]/actions";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/choice";
import { Icon } from "@/components/ui/icon";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { slotKind, slotLabel } from "@/lib/tournament/format";

/** Scores possibles du vainqueur en BO`n` : « 2-0 », « 2-1 » en BO3 (vainqueur d'abord). */
export function winnerScores(bestOf: number): [number, number][] {
  const needed = Math.ceil(bestOf / 2);
  return Array.from({ length: needed }, (_, loser) => [needed, loser]);
}

const NO_SCORE = "";

/**
 * Pronostic d'un match encore ouvert : vainqueur, puis score exact facultatif (BO3, BO5). Le
 * verrouillage et la validation font foi côté API ; son refus s'affiche sous le champ concerné.
 */
export function PredictForm({
  match,
  predictions,
}: {
  match: BracketMatch;
  predictions: TournamentPredictions;
}) {
  const saved = predictions.mine?.find((p) => p.matchId === match.id) ?? null;
  const [winnerId, setWinnerId] = useState(saved?.winnerId ?? "");
  const [score, setScore] = useState(() => {
    if (!saved?.score) return NO_SCORE;
    const winnerFirst = match.slots[0]?.participantId === saved.winnerId;
    const [a, b] = saved.score;
    return winnerFirst ? `${a}-${b}` : `${b}-${a}`;
  });
  const [errors, setErrors] = useState<{ winnerId?: string; score?: string; form?: string }>({});
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  if (!predictions.signedIn) {
    return (
      <p className="type-body-m text-fg-secondary">
        <a href="/connexion" className="text-lime-text underline underline-offset-2">
          Connecte-toi
        </a>{" "}
        pour pronostiquer ce match.
      </p>
    );
  }
  if (!match.slots.every((slot) => slotKind(slot) === "participant")) {
    return (
      <p className="type-body-m text-fg-secondary">
        Pronostic ouvert dès que les deux adversaires seront connus.
      </p>
    );
  }

  const winnerName = match.slots.find((s) => s.participantId === winnerId)?.name ?? "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!winnerId) {
      setErrors({ winnerId: "Choisis le vainqueur pour valider ton pronostic." });
      return;
    }
    let pair: [number, number] | null = null;
    if (score !== NO_SCORE) {
      const [w = 0, l = 0] = score.split("-").map(Number);
      pair = match.slots[0]?.participantId === winnerId ? [w, l] : [l, w];
    }
    setPending(true);
    setErrors({});
    const result = await predictMatch(predictions.tournamentId, match.id, {
      winnerId,
      score: pair,
    });
    setPending(false);
    if (result.ok) {
      setStatus(`Pronostic enregistré : ${winnerName} gagne${score ? ` ${score}` : ""}.`);
    } else {
      setStatus("");
      const key = result.field === "winnerId" || result.field === "score" ? result.field : "form";
      setErrors({ [key]: result.message });
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <RadioGroup
        label="Qui gagne ?"
        name={`vainqueur-${match.id}`}
        value={winnerId}
        onValueChange={(next) => {
          setWinnerId(next);
          setStatus("");
        }}
        options={match.slots.map((slot) => ({
          value: slot.participantId ?? "",
          label: slotLabel(slot),
        }))}
        error={errors.winnerId}
      />
      {match.bestOf > 1 && (
        <RadioGroup
          label={
            winnerName
              ? `Score exact (facultatif) : ${winnerName} gagne…`
              : "Score exact (facultatif)"
          }
          name={`score-${match.id}`}
          value={score}
          onValueChange={(next) => {
            setScore(next);
            setStatus("");
          }}
          options={[
            { value: NO_SCORE, label: "Sans score" },
            ...winnerScores(match.bestOf).map(([w, l]) => ({
              value: `${w}-${l}`,
              label: `${w}-${l}`,
            })),
          ]}
          disabled={!winnerId}
          error={errors.score}
        />
      )}
      {errors.form && (
        <p role="alert" className="flex items-start gap-1.5 type-body-s text-alert-text">
          <Icon name="alert" size={16} />
          {errors.form}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" loading={pending} loadingLabel="Envoi…">
          {saved ? "Modifier mon prono" : "Valider mon prono"}
        </Button>
        {/* Annonce polie : la confirmation ne coupe pas la lecture en cours */}
        <p role="status" className="flex items-center gap-1.5 type-body-s text-lime-text">
          {status && (
            <>
              <Icon name="check" size={16} />
              {status}
            </>
          )}
        </p>
      </div>
    </form>
  );
}
