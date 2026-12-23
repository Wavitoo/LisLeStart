// @vitest-environment jsdom
import type {
  BracketMatch,
  BracketRound,
  ScheduledMatch,
  StageStandings,
} from "@lislestart/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  BracketPanel,
  LeadersPanel,
  LiveMatchPanel,
  StandingsPanel,
  UpNextPanel,
} from "./dashboard-panels";

const slot = (id: string | null, score: number | null = null) => ({
  participantId: id,
  name: id,
  seed: null,
  score,
  isBye: false,
});
const match = (over: Partial<BracketMatch> = {}): BracketMatch => ({
  id: "m1",
  number: 1,
  bestOf: 3,
  status: "scheduled",
  scheduledAt: "2027-01-23T18:00:00.000Z",
  slots: [slot("Alpha"), slot("Bravo")],
  winnerId: null,
  ...over,
});
const round = (matches: BracketMatch[], side?: BracketRound["side"]): BracketRound => ({
  round: 1,
  label: "Demi-finales",
  matches,
  ...(side ? { side } : {}),
});
const fail = { ok: false } as const;
const ok = <T,>(data: T) => ({ ok: true as const, data });

describe("panneaux du dashboard", () => {
  it("match en cours : aucun, sans répartition du public, avec poste et équipe à déterminer", () => {
    const { rerender } = render(<LiveMatchPanel live={null} crowd={null} />);
    expect(screen.getByText(/Aucun match en cours/)).toBeInTheDocument();
    const live = {
      stage: {} as never,
      round: round([]),
      match: match({ status: "live", station: "Table 2", slots: [slot("Alpha", 1)] }),
    };
    rerender(<LiveMatchPanel live={live} crowd={[]} />);
    expect(screen.getByText("Table 2")).toBeInTheDocument();
    expect(screen.getAllByText("À déterminer").length).toBeGreaterThan(0);
    expect(screen.getByText("Répartition du public indisponible.")).toBeInTheDocument();
    rerender(
      <LiveMatchPanel
        live={live}
        crowd={[
          {
            matchId: "m1",
            predictionCount: 12,
            winners: [{ participantId: "Alpha", percent: 75 }],
          } as never,
        ]}
      />,
    );
    expect(screen.getByText(/12 pronostics/)).toBeInTheDocument();
    expect(screen.getByText(/0 % À déterminer/)).toBeInTheDocument();
  });

  it("arbre : panne, côté du tableau, états des emplacements", () => {
    const { rerender } = render(<BracketPanel result={fail} />);
    expect(screen.getByText("Arbre indisponible pour le moment.")).toBeInTheDocument();
    rerender(
      <BracketPanel
        result={ok([
          round(
            [
              match({ station: "Table 1" }),
              match({ id: "m2", status: "live", slots: [slot("A", 1), slot(null)] }),
              match({
                id: "m3",
                status: "done",
                winnerId: "C",
                slots: [slot("C", 2), slot("D", 0)],
              }),
              match({ id: "m4", status: "scheduled", scheduledAt: null }),
            ],
            "winners",
          ),
        ])}
      />,
    );
    expect(screen.getByRole("heading", { level: 2 })).not.toHaveTextContent("Arbre");
    rerender(<BracketPanel result={ok([] as BracketRound[])} />);
    expect(screen.getByRole("heading", { level: 2, name: /Arbre/ })).toBeInTheDocument();
  });

  it("classement : panne, vide, une poule, plusieurs poules serrées", () => {
    const row = (rank: number, points: number | null, draws?: number) => ({
      participantId: `p${rank}`,
      name: `Équipe ${rank}`,
      rank,
      wins: 2,
      losses: 1,
      points,
      ...(draws === undefined ? {} : { draws }),
    });
    const stage = (groups: number): StageStandings =>
      ({
        stageId: "s1",
        stageName: "Poules",
        groups: Array.from({ length: groups }, (_, i) => ({
          id: `g${i}`,
          name: i === 0 ? null : `Poule ${i}`,
          rows: [row(1, 6, 1), row(4, null)],
        })),
      }) as never;
    const { rerender } = render(<StandingsPanel result={fail} />);
    expect(screen.getByText("Classement indisponible pour le moment.")).toBeInTheDocument();
    rerender(<StandingsPanel result={ok([] as StageStandings[])} />);
    expect(screen.getByText(/après les premiers résultats/)).toBeInTheDocument();
    rerender(<StandingsPanel result={ok([stage(1)])} />);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    rerender(<StandingsPanel result={ok([stage(3)])} />);
    expect(screen.getAllByRole("table")).toHaveLength(3);
    expect(screen.getAllByText("—").length).toBe(3);
  });

  it("pronostiqueurs : panne, vide, top 5", () => {
    const { rerender } = render(<LeadersPanel result={fail} />);
    expect(screen.getByText("Classement indisponible pour le moment.")).toBeInTheDocument();
    rerender(<LeadersPanel result={ok([])} />);
    expect(screen.getByText(/Aucun pronostic résolu/)).toBeInTheDocument();
    const entries = Array.from({ length: 7 }, (_, i) => ({
      rank: i + 1,
      userId: `u${i}`,
      displayName: `Joueur ${i}`,
      points: 100 - i,
    }));
    rerender(<LeadersPanel result={ok(entries)} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
  });

  it("à suivre : panne, vide, prochains seuls, résultats seuls", () => {
    const scheduled = (over: Partial<ScheduledMatch>): ScheduledMatch => ({
      id: "s1",
      stageName: "Tableau",
      roundLabel: "Demie 1",
      scheduledAt: "2027-01-23T18:00:00.000Z",
      station: null,
      status: "scheduled",
      slots: [
        { participantId: "a", name: "Alpha", score: null },
        { participantId: "b", name: "Bravo", score: null },
      ],
      winnerId: null,
      ...over,
    });
    const { rerender } = render(<UpNextPanel result={fail} />);
    expect(screen.getByText("Planning indisponible pour le moment.")).toBeInTheDocument();
    rerender(<UpNextPanel result={ok({ next: [], results: [] })} />);
    expect(screen.getByText("Aucun match planifié.")).toBeInTheDocument();
    rerender(
      <UpNextPanel result={ok({ next: [scheduled({ station: "Table 3" })], results: [] })} />,
    );
    expect(screen.getByRole("list", { name: "Prochains matchs" })).toHaveTextContent("table 3");
    expect(screen.queryByRole("list", { name: "Derniers résultats" })).toBeNull();
    rerender(<UpNextPanel result={ok({ next: [], results: [scheduled({ status: "done" })] })} />);
    expect(screen.getByRole("list", { name: "Derniers résultats" })).toBeInTheDocument();
  });
});
