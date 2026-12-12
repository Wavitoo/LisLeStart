import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import {
  BracketPanel,
  LeadersPanel,
  LiveMatchPanel,
  StandingsPanel,
  UpNextPanel,
} from "@/components/dashboard/dashboard-panels";
import { DashboardScreen } from "@/components/dashboard/dashboard-screen";
import { load } from "@/components/tournament/section";
import { TintedIcon } from "@/components/ui/icon";
import { getPredictionsApi, getPublicApi } from "@/lib/api/server";
import { dashboardRounds, findLiveMatch, latestResults, upNext } from "@/lib/tournament/dashboard";
import { formatSummary, isEliminationFormat, tournamentStatus } from "@/lib/tournament/format";

// Rechargé à chaque événement temps réel (router.refresh) : jamais mis en cache.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

const getTournament = cache((id: string) => getPublicApi().tournament(id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const detail = await getTournament(id).catch(() => null);
  return { title: detail ? `Direct · ${detail.name} · Seedline` : "Direct · Seedline" };
}

/**
 * Dashboard en direct plein écran (maquette 2019:695), pensé pour être projeté en salle à
 * 1920 × 1080 : match en cours et répartition du public, arbre ou classement, top
 * pronostiqueurs, prochains matchs et derniers résultats.
 */
export default async function DashboardPage({ params }: Props) {
  const { id } = await params;
  const detail = await getTournament(id);
  if (!detail) notFound();

  const api = getPublicApi();
  const predictions = await getPredictionsApi();
  const [bracket, schedule, standings, leaders, crowd, host] = await Promise.all([
    load(api.bracket(id)),
    load(api.schedule(id)),
    load(api.standings(id)),
    load(predictions.leaderboard(id)),
    predictions.crowd(id).catch(() => null),
    headers().then((h) => h.get("host")),
  ]);

  const stages = bracket.ok ? bracket.data : [];
  const live = findLiveMatch(stages);
  const hasBracket = detail.stages.some((s) => isEliminationFormat(s.format));
  const hasStandings = detail.stages.some((s) => !isEliminationFormat(s.format));
  const publicUrl = `${host ?? "seedline.app"}/tournois/${id}`;

  const header = (
    <header className="flex flex-wrap items-center gap-6">
      <img src="/brand/seedline-mark.svg" alt="" width={64} height={64} className="shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h1 className="truncate type-display-xl text-fg">{detail.name}</h1>
        <p className="type-body-dash text-fg-secondary">
          {detail.game} · {formatSummary(detail)}
        </p>
      </div>
      {(live || tournamentStatus(detail, Date.now()) === "live") && (
        <p className="flex items-center gap-3 rounded-full border-2 border-live py-2.5 pr-6 pl-5 type-display-dash text-fg">
          <span aria-hidden="true" className="size-3.5 rounded-full bg-live" />
          En direct
        </p>
      )}
      <div className="flex items-center gap-4 rounded-panel bg-lime-soft px-6 py-3 text-lime-text">
        <TintedIcon name="target" size={32} />
        <p className="flex flex-col">
          <span className="type-body-l">Pronostique depuis ton téléphone</span>
          <span className="type-mono-dash break-all">{publicUrl}</span>
        </p>
      </div>
    </header>
  );

  return (
    <main id="contenu" className="bg-night">
      <DashboardScreen
        tournamentId={id}
        tournamentName={detail.name}
        header={header}
        live={<LiveMatchPanel live={live} crowd={crowd} />}
        bracket={
          hasBracket ? (
            <BracketPanel
              result={bracket.ok ? { ok: true, data: dashboardRounds(stages, live) } : bracket}
            />
          ) : null
        }
        standings={hasStandings ? <StandingsPanel result={standings} /> : null}
        side={
          <>
            <LeadersPanel result={leaders} />
            <UpNextPanel
              result={
                schedule.ok
                  ? {
                      ok: true,
                      data: {
                        next: upNext(schedule.data, 2),
                        results: latestResults(schedule.data, 2),
                      },
                    }
                  : schedule
              }
            />
          </>
        }
      />
    </main>
  );
}
