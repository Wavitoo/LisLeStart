import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { SiteShell } from "@/components/site/site-shell";
import { BracketSection } from "@/components/tournament/bracket-section";
import { ParticipantsSection } from "@/components/tournament/participants-section";
import { ScheduleSection } from "@/components/tournament/schedule-section";
import { SectionLoading, type SectionData } from "@/components/tournament/section";
import { StandingsSection } from "@/components/tournament/standings-section";
import { TournamentView } from "@/components/tournament/tournament-view";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { getCurrentUser, getPredictionsApi, getPublicApi } from "@/lib/api/server";

// Données en direct, rendues à chaque requête côté serveur ; la session ne sert qu'aux amis.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/** Un seul appel par requête pour les métadonnées et la page, y compris avec l'API simulée. */
const getTournament = cache((id: string) => getPublicApi().tournament(id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const detail = await getTournament(id).catch(() => null);
  return { title: detail ? `${detail.name} · Seedline` : "Tournoi · Seedline" };
}

/** Une section en panne n'empêche pas d'afficher les autres. */
async function load<T>(promise: Promise<T>): Promise<SectionData<T>> {
  try {
    return { ok: true, data: await promise };
  } catch {
    return { ok: false };
  }
}

async function loadPredictions(id: string): Promise<TournamentPredictions> {
  const [api, user] = await Promise.all([getPredictionsApi(), getCurrentUser()]);
  const [crowd, friends] = await Promise.all([
    api.crowd(id).catch(() => null),
    user ? api.friends(id).catch(() => null) : null,
  ]);
  return { crowd, friends, signedIn: user !== null };
}

async function Bracket({ id }: { id: string }) {
  const [result, predictions] = await Promise.all([
    load(getPublicApi().bracket(id)),
    loadPredictions(id),
  ]);
  return <BracketSection result={result} predictions={predictions} />;
}
async function Participants({ id }: { id: string }) {
  return <ParticipantsSection result={await load(getPublicApi().participants(id))} />;
}
async function Schedule({ id }: { id: string }) {
  return <ScheduleSection result={await load(getPublicApi().schedule(id))} />;
}
async function Standings({ id }: { id: string }) {
  return <StandingsSection result={await load(getPublicApi().standings(id))} />;
}

export default async function TournamentPage({ params }: Props) {
  const { id } = await params;

  // L'en-tête est attendu avant tout envoi : un tournoi inconnu répond bien 404 (pas de loading.tsx,
  // qui enverrait un 200 avant de savoir). Une panne ici passe par error.tsx.
  const detail = await getTournament(id);
  if (!detail) notFound();

  return (
    <SiteShell>
      <TournamentView
        detail={detail}
        bracket={
          <Suspense fallback={<SectionLoading section="bracket" />}>
            <Bracket id={id} />
          </Suspense>
        }
        participants={
          <Suspense fallback={<SectionLoading section="participants" />}>
            <Participants id={id} />
          </Suspense>
        }
        schedule={
          <Suspense fallback={<SectionLoading section="schedule" />}>
            <Schedule id={id} />
          </Suspense>
        }
        standings={
          <Suspense fallback={<SectionLoading section="standings" />}>
            <Standings id={id} />
          </Suspense>
        }
      />
    </SiteShell>
  );
}
