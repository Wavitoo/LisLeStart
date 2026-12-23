import type { Registration, RegistrationStatus } from "@lislestart/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  createStation,
  duplicateTournament,
  replaceAbsent,
  saveTemplate,
  setCheckIn,
  setRegistrationStatus,
} from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import {
  AdminPageHeader,
  AdminPanel,
  DataTable,
  Empty,
  LinkButton,
} from "@/components/admin/admin-page";
import { ImportPanel } from "@/components/admin/import-panel";
import { MatchAdmin } from "@/components/admin/match-admin";
import { SeedingEditor } from "@/components/admin/seeding-editor";
import { Chip } from "@/components/ui/chip";
import { controlClass, Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { toParisInput } from "@/lib/admin/paris-time";
import { nextEdition } from "@/lib/api/admin-api";
import { getAdminApi } from "@/lib/api/server";
import { plural } from "@/lib/plural";
import {
  CHECK_IN_LABELS,
  formatDateRange,
  participantCountLabel,
  sourceLabel,
} from "@/lib/tournament/format";

type Props = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: "Gestion du tournoi · Seedline admin" };

const SECTIONS = [
  ["inscriptions", "Inscriptions"],
  ["check-in", "Check-in"],
  ["seeding", "Seeding"],
  ["resultats", "Planning et résultats"],
  ["import", "Import"],
  ["modeles", "Modèles"],
] as const;

const REGISTRATION_LABELS: Record<RegistrationStatus, string> = {
  pending: "À valider",
  approved: "Acceptée",
  refused: "Refusée",
  waitlisted: "Liste d'attente",
};

/** Actions proposées selon le statut actuel d'une inscription. */
const NEXT_STATUSES: Record<RegistrationStatus, [RegistrationStatus, string][]> = {
  pending: [
    ["approved", "Accepter"],
    ["waitlisted", "Liste d'attente"],
    ["refused", "Refuser"],
  ],
  approved: [["refused", "Retirer"]],
  waitlisted: [
    ["approved", "Accepter"],
    ["pending", "Rouvrir"],
    ["refused", "Refuser"],
  ],
  refused: [["pending", "Rouvrir"]],
};

export default async function ManageTournamentPage({ params }: Props) {
  const { id } = await params;
  const detail = await (await getAdminApi()).tournament(id);
  if (!detail) notFound();
  const { tournament, registrations, matches } = detail;

  const approved = registrations
    .filter((r) => r.status === "approved")
    .sort((a, b) => (a.seed ?? Infinity) - (b.seed ?? Infinity));
  const waitlisted = registrations.filter((r) => r.status === "waitlisted");
  const absent = approved.filter((r) => r.checkIn === "absent");

  const header = (
    <AdminPageHeader
      crumbs={[{ href: "/admin/tournois", label: "Tournois" }]}
      title={tournament.name}
      intro={`${tournament.game} · ${formatDateRange(tournament.startsAt, tournament.endsAt)} · ${participantCountLabel(tournament.participantCount, tournament.participantMode)} · ${sourceLabel(tournament.source)}`}
      actions={
        <>
          <LinkButton href={`/tournois/${encodeURIComponent(tournament.id)}`}>
            Page publique
          </LinkButton>
          <LinkButton href={`/admin/pronostics?tournoi=${encodeURIComponent(tournament.id)}`}>
            Pronostics et Pick&apos;em
          </LinkButton>
        </>
      }
    />
  );

  if (tournament.readOnly) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <div className="flex flex-col items-start gap-3 rounded-card border border-line bg-surface p-5">
          <Chip icon={<Icon name="lock" size={14} />}>Lecture seule</Chip>
          <p className="type-body-m text-fg-secondary">
            Ce tournoi est importé de {sourceLabel(tournament.source)} : inscriptions, seeding,
            planning et résultats viennent de la source et se synchronisent automatiquement. Tu peux
            toujours y ouvrir des pronostics et des Pick&apos;em.
          </p>
          <div className="flex flex-wrap gap-3">
            {tournament.sourceUrl && (
              <LinkButton href={tournament.sourceUrl} external>
                Voir la source
              </LinkButton>
            )}
            <LinkButton href="/admin/imports">État de la synchronisation</LinkButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}

      <nav
        aria-label="Sections de gestion"
        className="sticky top-0 z-10 -mx-4 bg-night px-4 py-2 sm:-mx-10 sm:px-10"
      >
        <ul className="flex w-fit flex-wrap gap-0.5 rounded-control bg-sidebar p-0.75">
          {SECTIONS.map(([anchor, label]) => (
            <li key={anchor}>
              <a
                href={`#${anchor}`}
                className="flex h-11 items-center rounded-nav px-4 type-body-m-strong text-fg-muted hover:bg-raised hover:text-fg"
              >
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <AdminPanel
        id="inscriptions"
        title="Inscriptions"
        description={`${approved.length} acceptée${approved.length > 1 ? "s" : ""} sur ${tournament.capacity} places · ${plural(waitlisted.length, "inscription")} en liste d'attente · ${plural(registrations.filter((r) => r.status === "pending").length, "inscription")} à valider`}
      >
        {registrations.length === 0 ? (
          <Empty>Aucune inscription pour l&apos;instant.</Empty>
        ) : (
          <DataTable caption="Inscriptions">
            <thead>
              <tr>
                <th scope="col">Nom</th>
                <th scope="col">Statut</th>
                <th scope="col">Check-in</th>
                <th scope="col">Champs personnalisés</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {registrations.map((registration) => (
                <RegistrationRow
                  key={registration.id}
                  tournamentId={tournament.id}
                  registration={registration}
                />
              ))}
            </tbody>
          </DataTable>
        )}
      </AdminPanel>

      <AdminPanel
        id="check-in"
        title="Check-in"
        description="Les participants confirment leur présence pendant cette plage (heure de Paris)."
      >
        <ActionForm
          action={setCheckIn}
          hidden={{ tournamentId: tournament.id }}
          submitLabel="Enregistrer la plage"
        >
          <label className="flex min-h-11 items-center gap-2.5 type-body-m text-fg">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={detail.checkIn !== null}
              className="size-5 accent-lime"
            />
            Check-in activé
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="checkin-opens" label="Ouverture">
              {(a11y) => (
                <input
                  {...a11y}
                  type="datetime-local"
                  name="opensAt"
                  defaultValue={detail.checkIn ? toParisInput(detail.checkIn.opensAt) : ""}
                  className={controlClass}
                />
              )}
            </Field>
            <Field id="checkin-closes" label="Fermeture">
              {(a11y) => (
                <input
                  {...a11y}
                  type="datetime-local"
                  name="closesAt"
                  defaultValue={detail.checkIn ? toParisInput(detail.checkIn.closesAt) : ""}
                  className={controlClass}
                />
              )}
            </Field>
          </div>
        </ActionForm>
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="type-body-m text-fg-secondary">
            {plural(absent.length, "absent")} parmi les inscrits acceptés ·{" "}
            {plural(waitlisted.length, "inscription")} en liste d&apos;attente.
          </p>
          <ActionForm
            action={replaceAbsent}
            hidden={{ tournamentId: tournament.id }}
            submitLabel="Remplacer les absents par la liste d'attente"
            pendingLabel="Remplacement…"
          />
        </div>
      </AdminPanel>

      <AdminPanel
        id="seeding"
        title="Seeding"
        description="Têtes de série de chaque phase (1 = la meilleure) : inscrits acceptés pour la première, qualifiés pour les suivantes."
      >
        {detail.seeding.length === 0 ? (
          <Empty>Ajoute une phase au tournoi pour en régler le seeding.</Empty>
        ) : (
          detail.seeding.map((stage) => {
            const name = tournament.stages.find((s) => s.id === stage.stageId)?.name ?? "Phase";
            return (
              <section
                key={stage.stageId}
                aria-labelledby={`seeding-${stage.stageId}`}
                className="space-y-3 border-t border-line pt-4 first:border-t-0 first:pt-0"
              >
                <h3 id={`seeding-${stage.stageId}`} className="type-body-m-strong text-fg">
                  {name}
                </h3>
                {stage.note && <p className="type-body-s text-fg-muted">{stage.note}</p>}
                <SeedingEditor
                  // Remonté quand l'ensemble des qualifiés change, pas l'ordre ni le mode qu'on vient
                  // d'enregistrer : le message « Seeding enregistré. » reste affiché
                  key={`${stage.entrants
                    .map((e) => e.id)
                    .sort()
                    .join()}`}
                  stageId={stage.stageId}
                  mode={stage.mode}
                  entries={stage.entrants}
                />
              </section>
            );
          })
        )}
      </AdminPanel>

      <AdminPanel
        id="resultats"
        title="Planning et résultats"
        description="Heure, durée et poste de chaque match ; saisie ou correction du résultat, forfaits, disqualifications et retards. Chaque saisie est inscrite au journal d'audit."
      >
        <ActionForm
          action={createStation}
          hidden={{ tournamentId: tournament.id }}
          submitLabel="Ajouter le poste"
          variant="small"
          className="mb-5"
        >
          <Field
            id="station-name"
            label="Nouveau poste, table ou terrain"
            hint={
              detail.stations.length > 0
                ? `Postes existants : ${detail.stations.map((station) => station.name).join(", ")}.`
                : "Aucun poste pour l'instant."
            }
          >
            {(a11y) => (
              <input
                {...a11y}
                name="name"
                required
                maxLength={80}
                placeholder="Table 3"
                className={controlClass}
              />
            )}
          </Field>
        </ActionForm>
        {matches.length === 0 ? (
          <Empty>Aucun match généré : les matchs apparaissent une fois les étapes lancées.</Empty>
        ) : (
          <div className="flex flex-col gap-4">
            {matches.map((match) => (
              <MatchAdmin
                key={match.id}
                match={match}
                tournamentId={tournament.id}
                stations={detail.stations}
              />
            ))}
          </div>
        )}
      </AdminPanel>

      <AdminPanel
        id="import"
        title="Import CSV ou JSON"
        description="Participants, seeding ou résultats. La plateforme contrôle chaque ligne et montre un aperçu avant de l'appliquer ; un import déclenche le même recalcul qu'une saisie."
      >
        <ImportPanel
          tournamentId={tournament.id}
          stages={tournament.stages}
          imports={detail.imports}
        />
      </AdminPanel>

      <AdminPanel id="modeles" title="Modèles et duplication">
        <div className="grid gap-5 lg:grid-cols-2">
          <ActionForm
            action={saveTemplate}
            hidden={{ tournamentId: tournament.id }}
            submitLabel="Enregistrer comme modèle"
          >
            <Field
              id="template-name"
              label="Nom du modèle"
              hint="Réglages et étapes, sans inscrits ni résultats."
            >
              {(a11y) => (
                <input
                  {...a11y}
                  name="name"
                  required
                  defaultValue={tournament.name}
                  className={controlClass}
                />
              )}
            </Field>
          </ActionForm>
          <div className="flex flex-col gap-3">
            <p className="type-body-m text-fg-secondary">
              Crée une copie de ce tournoi (réglages et étapes, sans inscrits ni matchs) et
              ouvre-la.
            </p>
            <ActionForm
              action={duplicateTournament}
              hidden={{ tournamentId: tournament.id, ...nextEdition(tournament) }}
              submitLabel="Dupliquer le tournoi"
              pendingLabel="Duplication…"
            />
          </div>
        </div>
      </AdminPanel>
    </div>
  );
}

function RegistrationRow({
  tournamentId,
  registration,
}: {
  tournamentId: string;
  registration: Registration;
}) {
  return (
    <tr>
      <th scope="row" className="type-body-m-strong text-fg">
        {registration.name}
        {registration.seed !== null && (
          <span className="block type-caption text-fg-muted">
            Tête de série {registration.seed}
          </span>
        )}
      </th>
      <td>{REGISTRATION_LABELS[registration.status]}</td>
      <td>{registration.status === "approved" ? CHECK_IN_LABELS[registration.checkIn] : "—"}</td>
      <td>
        {registration.answers.length === 0 ? (
          "—"
        ) : (
          <dl className="type-body-s">
            {registration.answers.map((answer) => (
              <div key={answer.label}>
                <dt className="inline text-fg-muted">{answer.label} : </dt>
                <dd className="inline">{answer.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </td>
      <td>
        <div className="flex flex-wrap gap-2">
          {NEXT_STATUSES[registration.status].map(([status, label], index) => (
            <ActionForm
              // clé par position : le formulaire (et son message) survit au changement de statut
              key={index}
              action={setRegistrationStatus}
              hidden={{ tournamentId, registrationId: registration.id, status }}
              submitLabel={
                <>
                  {label}
                  <span className="sr-only"> {registration.name}</span>
                </>
              }
              variant="small"
            />
          ))}
        </div>
      </td>
    </tr>
  );
}
