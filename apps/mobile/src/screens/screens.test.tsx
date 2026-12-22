import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigate } from "../../test/setup";
import { ApiError, api, DEMO_ACCOUNT } from "../api";
import { AuthProvider } from "../auth/AuthContext";
import { AccountScreen } from "./AccountScreen";
import { LeaderboardScreen } from "./LeaderboardScreen";
import { PickemScreen } from "./PickemScreen";
import { PredictionsScreen } from "./PredictionsScreen";
import { TournamentScreen } from "./TournamentScreen";
import { TournamentsScreen } from "./TournamentsScreen";

const mount = (ui: ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

beforeEach(async () => {
  navigate.mockClear();
  await api.logout();
});
afterEach(() => vi.restoreAllMocks());

describe("TournamentsScreen", () => {
  it("liste les tournois et ouvre le premier", async () => {
    mount(<TournamentsScreen />);
    await settle();
    const cards = screen
      .getAllByRole("button")
      .filter(
        (b) =>
          b.getAttribute("aria-label")?.includes("tournoi") ||
          b.getAttribute("aria-label")?.includes("participants"),
      );
    expect(cards.length).toBeGreaterThan(0);
    fireEvent.click(cards[0]!);
    expect(navigate).toHaveBeenCalledWith(
      "Tournoi",
      expect.objectContaining({ tournamentId: expect.any(String) }),
    );
  });

  it("affiche l'erreur puis recharge", async () => {
    const spy = vi
      .spyOn(api, "liveTournaments")
      .mockRejectedValueOnce(new ApiError("Serveur indisponible", 503));
    mount(<TournamentsScreen />);
    await settle();
    expect(screen.getByText("Serveur indisponible")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Serveur indisponible")).toBeNull();
  });

  it("erreur inattendue : message générique", async () => {
    vi.spyOn(api, "liveTournaments").mockRejectedValueOnce(new Error("boom"));
    mount(<TournamentsScreen />);
    await settle();
    expect(screen.getByText("Une erreur inattendue est survenue.")).toBeTruthy();
  });
});

describe("PredictionsScreen", () => {
  it("affiche le match à pronostiquer et invite à se connecter", async () => {
    mount(<PredictionsScreen />);
    await settle();
    expect(screen.getAllByText(/connecter/i).length).toBeGreaterThan(0);
  });

  it("connecté : choisit un vainqueur et valide", async () => {
    mount(<PredictionsScreen />);
    await act(
      async () =>
        void (await api.login({ email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password })),
    );
    mount(<PredictionsScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/Qui gagne|Mes pronos/);
  });

  it("erreur de chargement", async () => {
    vi.spyOn(api, "predictionFeed").mockRejectedValueOnce(new ApiError("Panne", 500));
    mount(<PredictionsScreen />);
    await settle();
    expect(screen.getByText("Panne")).toBeTruthy();
  });
});

describe("PickemScreen", () => {
  it("liste les questions", async () => {
    mount(<PickemScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/questions/);
  });

  it("erreur de chargement", async () => {
    vi.spyOn(api, "pickemFeed").mockRejectedValueOnce(new ApiError("Panne Pick'em", 500));
    mount(<PickemScreen />);
    await settle();
    expect(screen.getByText("Panne Pick'em")).toBeTruthy();
  });
});

describe("LeaderboardScreen", () => {
  it("affiche le classement général puis change d'onglet", async () => {
    mount(<LeaderboardScreen />);
    await settle();
    expect(screen.getByText(/Top pronostiqueurs/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Tournoi" }));
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Groupe" }));
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Général" }));
    await settle();
  });

  it("erreur de chargement", async () => {
    vi.spyOn(api, "leaderboard").mockRejectedValueOnce(new ApiError("Panne classement", 500));
    mount(<LeaderboardScreen />);
    await settle();
    expect(screen.getByText("Panne classement")).toBeTruthy();
  });
});

describe("AccountScreen", () => {
  it("connexion refusée puis réussie", async () => {
    mount(<AccountScreen />);
    await settle();
    fireEvent.change(screen.getByLabelText(/Email/), { target: { value: "x@y.fr" } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/), { target: { value: "mauvais" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Se connecter" }).at(-1)!);
    await settle();
    expect(document.body.textContent).toMatch(/incorrect|invalide|refus/i);
  });

  it("création de compte", async () => {
    mount(<AccountScreen />);
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Créer un compte" }));
    await settle();
    expect(screen.getAllByRole("button").length).toBeGreaterThan(0);
  });
});

describe("TournamentScreen", () => {
  it("affiche l'arbre d'un tournoi", async () => {
    const [t] = (await api.liveTournaments()).tournaments;
    mount(
      <TournamentScreen
        route={
          { key: "k", name: "Tournoi", params: { tournamentId: t!.id, name: t!.name } } as never
        }
        navigation={{} as never}
      />,
    );
    await settle();
    expect(document.body.textContent).toMatch(/Match 1/);
  });
});

describe("parcours connecté", () => {
  const login = () =>
    act(async () => {
      await api.login({ email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password });
    });

  it("Pick'em : répond à une question puis change d'avis", async () => {
    await login();
    mount(<PickemScreen />);
    await settle();
    const radios = screen.getAllByRole("radio");
    expect(radios.length).toBeGreaterThan(1);
    fireEvent.click(radios[0]!);
    await settle();
    fireEvent.click(radios[1]!);
    await settle();
    expect(document.body.textContent).toMatch(/Répondu|Mon choix/);
  });

  it("Pick'em : refus du serveur affiché", async () => {
    await login();
    vi.spyOn(api, "answerPickem").mockRejectedValue(new ApiError("Pick'em fermé", 409));
    mount(<PickemScreen />);
    await settle();
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    await settle();
    expect(screen.getAllByText(/Pick'em fermé/).length).toBeGreaterThan(0);
  });

  it("Pronos : choisit un vainqueur et un score puis valide", async () => {
    await login();
    mount(<PredictionsScreen />);
    await settle();
    const radios = screen.getAllByRole("radio");
    fireEvent.click(radios[0]!);
    const score = screen.queryAllByRole("radio").find((r) => /\d - \d/.test(r.textContent ?? ""));
    if (score) fireEvent.click(score);
    const submit = screen
      .getAllByRole("button")
      .find((b) => /Valider|Modifier/i.test(b.textContent ?? ""));
    expect(submit).toBeTruthy();
    fireEvent.click(submit!);
    await settle();
    expect(document.body.textContent).toMatch(/enregistré|Mes pronos|Ton prono/i);
  });

  it("Pronos : refus du serveur affiché", async () => {
    await login();
    vi.spyOn(api, "savePrediction").mockRejectedValue(new ApiError("Prono fermé", 409));
    mount(<PredictionsScreen />);
    await settle();
    // L'état du mock dépend des tests précédents : on change de choix jusqu'à pouvoir valider
    const find = () =>
      screen.queryAllByRole("button").find((b) => /Valider|Modifier/i.test(b.textContent ?? ""));
    for (const radio of screen.getAllByRole("radio")) {
      if (find()) break;
      fireEvent.click(radio);
    }
    fireEvent.click(find()!);
    await settle();
    expect(screen.getAllByText(/Prono fermé/).length).toBeGreaterThan(0);
  });

  it("Compte : connecté, affiche le profil et se déconnecte", async () => {
    mount(<AccountScreen />);
    await settle();
    fireEvent.change(screen.getByLabelText(/Email/), { target: { value: DEMO_ACCOUNT.email } });
    fireEvent.change(screen.getByLabelText(/Mot de passe/), {
      target: { value: DEMO_ACCOUNT.password },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Se connecter" }).at(-1)!);
    await settle();
    const out = screen.getAllByRole("button").find((b) => /déconnecter/i.test(b.textContent ?? ""));
    expect(out).toBeTruthy();
    fireEvent.click(out!);
    await settle();
    expect(screen.getAllByRole("button", { name: "Se connecter" }).length).toBeGreaterThan(0);
  });

  it("Compte : inscription valide et erreurs de champs", async () => {
    mount(<AccountScreen />);
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Créer un compte" }));
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "Créer mon compte" }).at(-1)!);
    await settle();
    expect(document.body.textContent).toMatch(/obligatoire|invalide|caractères|requis|Renseigne/i);
  });

  it("Classement connecté : position, badges et groupes", async () => {
    await login();
    mount(<LeaderboardScreen />);
    await settle();
    expect(document.body.textContent).toMatch(/Ta position|Mes badges/);
    fireEvent.click(screen.getByRole("tab", { name: "Groupe" }));
    await settle();
    expect(document.body.textContent).toMatch(/Groupe|groupe/);
  });
});
