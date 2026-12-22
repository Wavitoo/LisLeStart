import type { PredictionMatch } from "@lislestart/shared";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { AuthProvider } from "../auth/AuthContext";
import { PickemScreen } from "./PickemScreen";
import { PredictionsScreen } from "./PredictionsScreen";
import { TournamentScreen } from "./TournamentScreen";

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const mount = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);

beforeEach(async () => {
  await api.logout();
});
afterEach(() => vi.restoreAllMocks());

describe("états vides et erreurs inattendues", () => {
  it("Pick'em : aucune question, puis erreur inattendue", async () => {
    vi.spyOn(api, "pickemFeed").mockResolvedValueOnce({
      serverTime: new Date().toISOString(),
      questions: [],
    });
    const view = mount(<PickemScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/Aucune question Pick'em/);
    expect(document.body.textContent).toMatch(/Aucune question ouverte/);
    view.unmount();

    vi.spyOn(api, "pickemFeed").mockRejectedValueOnce(new Error("boom"));
    mount(<PickemScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/erreur inattendue/);
  });

  it("Pronos : aucun match, puis erreur inattendue", async () => {
    vi.spyOn(api, "predictionFeed").mockResolvedValueOnce({
      serverTime: new Date().toISOString(),
      matches: [] as PredictionMatch[],
    });
    const view = mount(<PredictionsScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/Aucun match en direct/);
    view.unmount();

    vi.spyOn(api, "predictionFeed").mockRejectedValueOnce(new Error("boom"));
    mount(<PredictionsScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/erreur inattendue/);
  });

  it("Arbre : aucune étape publiée, et plusieurs matchs en direct", async () => {
    const [t] = (await api.liveTournaments()).tournaments;
    const real = await api.tournamentBracket(t!.id);
    vi.spyOn(api, "tournamentBracket").mockResolvedValueOnce({ ...real, stages: [] });
    const route = {
      key: "k",
      name: "Tournoi",
      params: { tournamentId: t!.id, name: "T" },
    } as never;
    const view = mount(<TournamentScreen route={route} navigation={{} as never} />);
    await settle();
    expect(document.body.textContent).toMatch(/pas encore publié/);
    view.unmount();

    const live = structuredClone(real);
    for (const round of live.stages[0]!.rounds) for (const m of round.matches) m.status = "live";
    vi.spyOn(api, "tournamentBracket").mockResolvedValueOnce(live);
    mount(<TournamentScreen route={route} navigation={{} as never} />);
    await settle();
    expect(document.body.textContent).toMatch(/matchs en cours/);
  });
});
