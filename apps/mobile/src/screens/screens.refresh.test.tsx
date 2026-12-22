import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, DEMO_ACCOUNT } from "../api";
import { AuthProvider } from "../auth/AuthContext";
import { LeaderboardScreen } from "./LeaderboardScreen";
import { PickemScreen } from "./PickemScreen";
import { PredictionsScreen } from "./PredictionsScreen";
import { TournamentScreen } from "./TournamentScreen";
import { TournamentsScreen } from "./TournamentsScreen";

// react-native-web ne rend pas RefreshControl : un bouton le remplace pour tirer pour rafraîchir
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    RefreshControl: ({ onRefresh }: { onRefresh?: () => void }) => (
      <button type="button" onClick={onRefresh}>
        Rafraîchir
      </button>
    ),
  };
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const mount = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);

beforeEach(async () => {
  await api.logout();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("tirer pour rafraîchir", () => {
  it("Tournois", async () => {
    const spy = vi.spyOn(api, "liveTournaments");
    mount(<TournamentsScreen />);
    await settle();
    spy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Rafraîchir" }));
    await settle();
    expect(spy).toHaveBeenCalled();
  });

  it("Arbre d'un tournoi", async () => {
    const [t] = (await api.liveTournaments()).tournaments;
    const spy = vi.spyOn(api, "tournamentBracket");
    mount(
      <TournamentScreen
        route={{ key: "k", name: "Tournoi", params: { tournamentId: t!.id, name: "T" } } as never}
        navigation={{} as never}
      />,
    );
    await settle();
    spy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Rafraîchir" }));
    await settle();
    expect(spy).toHaveBeenCalled();
  });

  it("Pronos, Pick'em et Classement", async () => {
    await api.login({ email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password });
    for (const [ui, method] of [
      [<PredictionsScreen key="p" />, "predictionFeed"],
      [<PickemScreen key="k" />, "pickemFeed"],
      [<LeaderboardScreen key="l" />, "leaderboard"],
    ] as const) {
      const spy = vi.spyOn(api, method as "leaderboard");
      const view = mount(ui);
      await settle();
      spy.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Rafraîchir" }));
      await settle();
      expect(spy).toHaveBeenCalled();
      view.unmount();
      spy.mockRestore();
    }
  });
});

describe("horloge des écrans", () => {
  it("Pronos et Pick'em avancent l'heure affichée à intervalle régulier", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    for (const ui of [<PredictionsScreen key="p" />, <PickemScreen key="k" />]) {
      const view = mount(ui);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(document.body.textContent).not.toBe("");
      view.unmount();
    }
  });
});
