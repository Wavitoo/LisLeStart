// @vitest-environment jsdom
import type { BracketMatch } from "@lislestart/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { PredictForm } from "./predict-form";

const actions = vi.hoisted(() => ({ predictMatch: vi.fn(), saveBracketPrediction: vi.fn() }));
vi.mock("@/app/tournois/[id]/actions", () => actions);
beforeEach(() => vi.clearAllMocks());

const slot = (id: string | null) => ({
  participantId: id,
  name: id,
  seed: null,
  score: null,
  isBye: false,
});
const match: BracketMatch = {
  id: "m1",
  number: 1,
  bestOf: 3,
  status: "scheduled",
  scheduledAt: null,
  slots: [slot("Alpha"), slot("Bravo")],
  winnerId: null,
};
const predictions = (over: Partial<TournamentPredictions> = {}): TournamentPredictions => ({
  crowd: null,
  friends: null,
  signedIn: true,
  tournamentId: "t1",
  mine: [],
  ...over,
});

describe("formulaire de pronostic", () => {
  it("sans session ou adversaire inconnu : pas de formulaire", () => {
    const { rerender } = render(
      <PredictForm match={match} predictions={predictions({ signedIn: false })} />,
    );
    expect(screen.getByRole("link", { name: "Connecte-toi" })).toBeInTheDocument();
    rerender(
      <PredictForm
        match={{ ...match, slots: [slot("Alpha"), slot(null)] }}
        predictions={predictions()}
      />,
    );
    expect(screen.getByText(/dès que les deux adversaires seront connus/)).toBeInTheDocument();
  });

  it("prono enregistré pour le 2e camp : score retourné, puis refus de l'API par champ et global", async () => {
    const saved = { matchId: "m1", winnerId: "Bravo", score: [1, 2] } as never;
    const user = userEvent.setup();
    render(<PredictForm match={match} predictions={predictions({ mine: [saved] })} />);
    expect(screen.getByRole("radio", { name: "Bravo" })).toBeChecked();
    actions.predictMatch.mockResolvedValueOnce({
      ok: false,
      field: "score",
      message: "Score impossible.",
    });
    await user.click(screen.getByRole("button", { name: "Modifier mon prono" }));
    expect(actions.predictMatch).toHaveBeenCalledWith("t1", "m1", {
      winnerId: "Bravo",
      score: [1, 2],
    });
    expect(await screen.findByText("Score impossible.")).toBeInTheDocument();
    actions.predictMatch.mockResolvedValueOnce({ ok: false, message: "Pronostic fermé." });
    await user.click(screen.getByRole("button", { name: "Modifier mon prono" }));
    expect(await screen.findByText("Pronostic fermé.")).toBeInTheDocument();
  });
});
