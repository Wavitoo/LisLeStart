import type { MatchUpdatedEvent } from "@lislestart/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Share } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, DEMO_ACCOUNT } from "../api";
import { AuthProvider } from "../auth/AuthContext";
import { LeaderboardScreen } from "./LeaderboardScreen";
import { TournamentScreen } from "./TournamentScreen";

// Direct piloté par le test : l'écran s'abonne, le test envoie les événements
const listeners: Array<(event: MatchUpdatedEvent) => void> = [];
const unsubscribe = vi.fn();
vi.mock("../realtime", () => ({
  realtime: {
    watchTournaments: (_ids: string[], cb: (event: MatchUpdatedEvent) => void) => {
      listeners.push(cb);
      return unsubscribe;
    },
  },
}));

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const mount = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);

beforeEach(async () => {
  listeners.length = 0;
  unsubscribe.mockClear();
  await api.logout();
});
afterEach(() => vi.restoreAllMocks());

const route = (tournamentId: string) =>
  ({ key: "k", name: "Tournoi", params: { tournamentId, name: "Tournoi" } }) as never;

describe("TournamentScreen en direct", () => {
  it("met le score à jour sur place, recharge à la fin d'un match, se désabonne", async () => {
    const [t] = (await api.liveTournaments()).tournaments;
    const spy = vi.spyOn(api, "tournamentBracket");
    const { unmount } = mount(<TournamentScreen route={route(t!.id)} navigation={{} as never} />);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
    const bracket = await api.tournamentBracket(t!.id);
    const match = bracket.stages.flatMap((s) => s.rounds.flatMap((r) => r.matches))[0]!;
    spy.mockClear();

    await act(async () => {
      listeners[0]?.({
        tournamentId: t!.id,
        matchId: match.id,
        status: "live",
        slots: [],
      } as never);
    });
    expect(spy).not.toHaveBeenCalled();

    await act(async () => {
      listeners[0]?.({ tournamentId: t!.id, matchId: match.id, status: "done" } as never);
    });
    await settle();
    expect(spy).toHaveBeenCalled();
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("événement reçu avant le chargement : ignoré", async () => {
    vi.spyOn(api, "tournamentBracket").mockReturnValue(new Promise(() => {}));
    mount(<TournamentScreen route={route("x")} navigation={{} as never} />);
    await act(async () => {
      listeners[0]?.({ tournamentId: "x", matchId: "m", status: "live" } as never);
    });
    expect(screen.getByLabelText("Chargement de l'arbre")).toBeTruthy();
  });

  it("erreur : message de l'API puis nouvel essai ; erreur inconnue : message générique", async () => {
    const spy = vi
      .spyOn(api, "tournamentBracket")
      .mockRejectedValueOnce(new ApiError("Tournoi introuvable.", 404))
      .mockRejectedValueOnce(new Error("boom"));
    const view = mount(<TournamentScreen route={route("x")} navigation={{} as never} />);
    await settle();
    expect(document.body.textContent).toMatch(/Tournoi introuvable/);
    fireEvent.click(screen.getByRole("button", { name: /Réessayer/ }));
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toMatch(/erreur inattendue/);
    view.unmount();
  });
});

describe("LeaderboardScreen : choix de tournoi et de groupe", () => {
  const login = () => api.login({ email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password });

  it("change de tournoi, tire pour rafraîchir et réessaie après une erreur", async () => {
    await login();
    const spy = vi.spyOn(api, "leaderboard");
    mount(<LeaderboardScreen />);
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Tournoi" }));
    await settle();
    const radios = screen.queryAllByRole("radio");
    if (radios.length > 1) fireEvent.click(radios[1]!);
    await settle();
    expect(spy).toHaveBeenCalledWith("tournament", expect.any(String));

    spy.mockRejectedValueOnce(new ApiError("Classement indisponible.", 500));
    fireEvent.click(screen.getByRole("tab", { name: "Général" }));
    await settle();
    expect(document.body.textContent).toMatch(/Classement indisponible/);
    fireEvent.click(screen.getByRole("button", { name: /Réessayer/ }));
    await settle();
    expect(document.body.textContent).toMatch(/Top pronostiqueurs/);
  });

  it("groupe : classement, invitation (partage réussi, annulé), sans groupe", async () => {
    await login();
    const share = vi.spyOn(Share, "share").mockResolvedValueOnce({ action: "sharedAction" });
    mount(<LeaderboardScreen />);
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Groupe" }));
    await settle();
    const invite = screen.queryByRole("button", { name: "Inviter des amis" });
    if (invite) {
      fireEvent.click(invite);
      await settle();
      share.mockRejectedValueOnce(new Error("annulé"));
      fireEvent.click(invite);
      await settle();
      expect(share).toHaveBeenCalled();
    }

    vi.spyOn(api, "myGroups").mockResolvedValue([]);
    await api.logout();
    await login();
    await settle();
  });

  it("sans compte : groupe demande de se connecter ; sans tournoi : message vide", async () => {
    vi.spyOn(api, "liveTournaments").mockResolvedValue({ tournaments: [] } as never);
    mount(<LeaderboardScreen />);
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Groupe" }));
    await settle();
    expect(document.body.textContent).toMatch(/Connecte-toi pour voir le classement/);
    fireEvent.click(screen.getByRole("tab", { name: "Tournoi" }));
    await settle();
    expect(document.body.textContent).toMatch(/Aucun tournoi en cours/);
  });

  it("badges vides et erreurs de chargement des tournois, groupes et badges", async () => {
    await login();
    vi.spyOn(api, "liveTournaments").mockRejectedValue(new Error("x"));
    vi.spyOn(api, "myGroups").mockRejectedValue(new Error("x"));
    vi.spyOn(api, "myBadges").mockResolvedValue([]);
    mount(<LeaderboardScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/Pas encore de badge/);
    fireEvent.click(screen.getByRole("tab", { name: "Groupe" }));
    await settle();
    expect(document.body.textContent).toMatch(/aucun groupe/);
  });
});
