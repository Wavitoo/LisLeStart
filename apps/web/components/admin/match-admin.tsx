"use client";

import type { AdminMatch, AdminTournamentDetail } from "@lislestart/shared";
import { useState } from "react";
import { recordResult, scheduleMatch } from "@/app/admin/actions";
import { Field, controlClass } from "@/components/ui/field";
import { toParisInput } from "@/lib/admin/paris-time";
import { cx } from "@/lib/cx";
import { MATCH_STATUS_LABELS } from "@/lib/tournament/format";
import { ActionForm } from "./action-form";

type Outcome = "score" | "forfeit" | "disqualification" | "late";

const OUTCOMES: Record<Outcome, string> = {
  score: "Score",
  forfeit: "Forfait",
  disqualification: "Disqualification",
  late: "Retard (noté, le match continue)",
};

/** Carte d'un match : planification (heure, durée, poste) et saisie ou correction du résultat. */
export function MatchAdmin({
  match,
  tournamentId,
  stations,
}: {
  match: AdminMatch;
  tournamentId: string;
  stations: AdminTournamentDetail["stations"];
}) {
  const [outcome, setOutcome] = useState<Outcome>("score");
  const id = `match-${match.id}`;
  const players = match.slots.filter((slot) => slot.participantId !== null);
  const title = `${match.roundLabel} · ${match.slots.map((slot) => slot.name ?? "À déterminer").join(" contre ")}`;
  const played = match.status === "done" || match.status === "forfeit";

  return (
    <article
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-panel border border-line bg-raised/40 p-4"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={`${id}-title`} className="min-w-0 flex-1 type-body-m-strong text-fg">
          {title}
        </h3>
        <p className="type-caption text-fg-muted">
          {match.stageName} · BO{match.bestOf} · {MATCH_STATUS_LABELS[match.status]} · identifiant{" "}
          <code className="type-mono-s">{match.id}</code>
          {played && ` · ${match.slots.map((slot) => slot.score ?? "–").join("-")}`}
          {match.lateParticipantIds.length > 0 &&
            ` · retard : ${match.slots
              .filter(
                (slot) =>
                  slot.participantId && match.lateParticipantIds.includes(slot.participantId),
              )
              .map((slot) => slot.name)
              .join(", ")}`}
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <ActionForm
          action={scheduleMatch}
          hidden={{ matchId: match.id }}
          submitLabel={
            <>
              Planifier<span className="sr-only"> {title}</span>
            </>
          }
          variant="small"
        >
          <div className="grid gap-3 sm:grid-cols-[1.5fr_1fr_1fr]">
            <Field id={`${id}-at`} label="Heure (Paris)">
              {(a11y) => (
                <input
                  {...a11y}
                  type="datetime-local"
                  name="scheduledAt"
                  defaultValue={match.scheduledAt ? toParisInput(match.scheduledAt) : ""}
                  className={controlClass}
                />
              )}
            </Field>
            <Field id={`${id}-duration`} label="Durée (min)">
              {(a11y) => (
                <input
                  {...a11y}
                  type="number"
                  name="durationMinutes"
                  min={5}
                  max={600}
                  defaultValue={match.durationMinutes ?? ""}
                  className={controlClass}
                />
              )}
            </Field>
            <Field id={`${id}-station`} label="Poste">
              {(a11y) => (
                <select
                  {...a11y}
                  // Nouvelle clé = nouveau défaut : le reset du formulaire après l'action garde le poste enregistré
                  key={match.stationId ?? ""}
                  name="stationId"
                  defaultValue={match.stationId ?? ""}
                  className={cx(controlClass, "type-body-m")}
                >
                  <option value="">Aucun</option>
                  {stations.map((station) => (
                    <option key={station.id} value={station.id}>
                      {station.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        </ActionForm>

        {players.length < 2 ? (
          <p className="type-body-s text-fg-muted">Résultat : en attente des participants.</p>
        ) : (
          <ActionForm
            action={recordResult}
            hidden={{
              matchId: match.id,
              tournamentId,
              outcome,
              bestOf: String(match.bestOf),
              played: String(played),
            }}
            submitLabel={
              <>
                {played ? "Corriger" : "Enregistrer"}
                <span className="sr-only"> le résultat de {title}</span>
              </>
            }
            variant="small"
          >
            <div className="flex flex-wrap items-end gap-3">
              <Field id={`${id}-outcome`} label="Saisie">
                {(a11y) => (
                  <select
                    {...a11y}
                    value={outcome}
                    onChange={(event) => setOutcome(event.target.value as Outcome)}
                    className={cx(controlClass, "w-auto type-body-m")}
                  >
                    {Object.entries(OUTCOMES).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {outcome === "score" ? (
                players.map((slot, index) => (
                  <Field
                    key={slot.participantId}
                    id={`${id}-score-${index}`}
                    label={slot.name ?? `Participant ${index + 1}`}
                    className="w-28"
                  >
                    {(a11y) => (
                      <input
                        {...a11y}
                        type="number"
                        name="score"
                        min={0}
                        required
                        defaultValue={slot.score ?? ""}
                        className={controlClass}
                      />
                    )}
                  </Field>
                ))
              ) : (
                <Field id={`${id}-participant`} label="Participant concerné">
                  {(a11y) => (
                    <select
                      {...a11y}
                      name="participantId"
                      required
                      className={cx(controlClass, "w-auto type-body-m")}
                    >
                      {players.map((slot) => (
                        <option key={slot.participantId} value={slot.participantId ?? ""}>
                          {slot.name}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              )}
            </div>
            {outcome === "disqualification" && (
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <Field
                  id={`${id}-dq-reason`}
                  label="Motif de la disqualification"
                  hint="Inscrit au journal d'audit, par exemple « triche constatée par l'arbitre »."
                >
                  {(a11y) => (
                    <input
                      {...a11y}
                      name="dqReason"
                      required
                      minLength={3}
                      maxLength={500}
                      className={controlClass}
                    />
                  )}
                </Field>
                <Field id={`${id}-dq-policy`} label="Matchs déjà joués">
                  {(a11y) => (
                    <select
                      {...a11y}
                      name="policy"
                      defaultValue="keep"
                      className={cx(controlClass, "type-body-m")}
                    >
                      <option value="keep">Conservés</option>
                      <option value="void">Annulés (forfaits)</option>
                    </select>
                  )}
                </Field>
              </div>
            )}
            {played && (
              <>
                <Field
                  id={`${id}-reason`}
                  label="Motif de la correction"
                  hint="Inscrit au journal d'audit, par exemple « litige tranché : score validé par l'arbitre »."
                >
                  {(a11y) => (
                    <input
                      {...a11y}
                      name="reason"
                      required
                      maxLength={500}
                      className={controlClass}
                    />
                  )}
                </Field>
                <p className="type-caption text-fg-muted">
                  Une correction est inscrite au journal d&apos;audit et relance le recalcul en
                  cascade.
                </p>
              </>
            )}
          </ActionForm>
        )}
      </div>
    </article>
  );
}
