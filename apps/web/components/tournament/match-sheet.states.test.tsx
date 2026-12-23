// @vitest-environment jsdom
import type { BracketMatch, MatchCrowd } from "@lislestart/shared";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { MatchSheet } from "./match-sheet";

vi.mock("@/app/tournois/[id]/actions", () => ({
  predictMatch: vi.fn(),
  saveBracketPrediction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const slot = (id: string | null, score: number | null = null, placeholder?: string) => ({
  participantId: id,
  name: id,
  seed: null,
  score,
  isBye: false,
  ...(placeholder ? { placeholder } : {}),
});
const match = (over: Partial<BracketMatch> = {}): BracketMatch => ({
  id: "m1",
  number: 1,
  bestOf: 3,
  status: "live",
  scheduledAt: null,
  slots: [slot("Alpha", 1), slot("Bravo", 0)],
  winnerId: null,
  ...over,
});
const crowd = (predictionCount: number): MatchCrowd =>
  ({
    matchId: "m1",
    predictionCount,
    winners: [
      { participantId: "Alpha", count: 3, percent: 75 },
      { participantId: "Bravo", count: 1, percent: 25 },
    ],
    scores: [{ score: [2, 0], count: 3, percent: 75 }],
  }) as never;
const base: TournamentPredictions = {
  crowd: null,
  friends: null,
  signedIn: false,
  tournamentId: "t1",
  mine: null,
};

function open(m: BracketMatch, predictions: Partial<TournamentPredictions>) {
  const view = render(
    <MatchSheet
      match={m}
      name="Demie 1"
      predictions={{ ...base, ...predictions }}
      trigger={<button type="button">Ouvrir</button>}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ouvrir" }));
  return view;
}

describe("fiche de match", () => {
  it("répartition indisponible, puis cachée (match pas dans la répartition)", () => {
    open(match({ station: "Table 1" }), {});
    expect(screen.getByText(/indisponible pour le moment/)).toBeInTheDocument();
    expect(screen.getByText(/table 1/)).toBeInTheDocument();
  });

  it("verrouillé : personne n'a pronostiqué, invité à se connecter", () => {
    open(match({ status: "done", slots: [slot(null, null, "Vainqueur demie 1"), slot("Bravo")] }), {
      crowd: [crowd(0)],
    });
    expect(screen.getByText("Personne n'a pronostiqué ce match.")).toBeInTheDocument();
    expect(screen.getByText("Vainqueur demie 1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Connecte-toi" })).toBeInTheDocument();
  });

  it("amis : en panne, sans groupe, groupe sans prono, plusieurs groupes avec mon score", () => {
    const { unmount } = open(match(), { crowd: [crowd(4)], signedIn: true });
    expect(screen.getByText(/Les choix de tes amis sont indisponibles/)).toBeInTheDocument();
    unmount();
    const friends = (groupNames: string[], predictions: unknown[]) => ({
      groupNames,
      matches: [{ matchId: "m1", predictions }],
    });
    const second = open(match(), {
      crowd: [crowd(1)],
      signedIn: true,
      friends: friends([], []) as never,
    });
    expect(screen.getByText(/Rejoins un groupe d'amis/)).toBeInTheDocument();
    expect(screen.getByText(/1 pronostic$/)).toBeInTheDocument();
    second.unmount();
    const third = open(match(), {
      crowd: [crowd(4)],
      signedIn: true,
      friends: friends(["LAN"], []) as never,
    });
    expect(screen.getByText(/Aucun pronostic de tes amis/)).toBeInTheDocument();
    expect(screen.getByText("Groupe « LAN »")).toBeInTheDocument();
    third.unmount();
    open(match(), {
      crowd: [crowd(4)],
      signedIn: true,
      friends: friends(
        ["LAN", "Club"],
        [
          { userId: "me", displayName: "Moi", isMe: true, winnerId: "Alpha", score: [2, 0] },
          { userId: "x", displayName: "Mila", isMe: false, winnerId: "inconnu", score: null },
        ],
      ) as never,
    });
    expect(screen.getByText("2 groupes")).toBeInTheDocument();
    expect(screen.getByText(/Mila/)).toBeInTheDocument();
  });
});
