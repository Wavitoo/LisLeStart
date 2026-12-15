// @vitest-environment jsdom
import type { BracketStage } from "@lislestart/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_SPECTATOR_ID } from "@/lib/api/auth-api";
import { mockTournamentData } from "@/lib/api/mock-tournaments";
import { createMockPredictionsApi, type TournamentPredictions } from "@/lib/api/predictions-api";
import { Bracket } from "./bracket";

const actions = vi.hoisted(() => ({ predictMatch: vi.fn(), saveBracketPrediction: vi.fn() }));
vi.mock("@/app/tournois/[id]/actions", () => actions);
beforeEach(() => vi.clearAllMocks());

const stage = mockTournamentData()["coupe-hiver"]?.bracket.find(
  (s) => s.format === "double_elimination",
) as BracketStage;
const api = createMockPredictionsApi({
  id: MOCK_SPECTATOR_ID,
  email: "pacome@seedline.test",
  displayName: "Pacôme",
  role: "spectator",
});
let signedIn: TournamentPredictions;

beforeAll(async () => {
  signedIn = {
    crowd: await api.crowd("coupe-hiver"),
    friends: await api.friends("coupe-hiver"),
    signedIn: true,
    tournamentId: "coupe-hiver",
    mine: [],
  };
});

async function open(name: RegExp, predictions: TournamentPredictions) {
  const user = userEvent.setup();
  render(<Bracket stage={stage} level={3} predictions={predictions} />);
  screen.getByRole("button", { name }).focus();
  await user.keyboard("{Enter}");
  return { user, dialog: screen.getByRole("dialog") };
}

describe("Fiche d'un match", () => {
  it("après verrouillage : répartition en texte, scores exacts et choix des amis", async () => {
    const { dialog } = await open(/^Quart de finale 1 :/, signedIn);
    expect(within(dialog).getByRole("heading", { level: 2 })).toHaveTextContent(
      "Les Hiboux2 – 0Brise-Glace",
    );
    expect(dialog).toHaveTextContent("1 384 pronostics");
    expect(dialog).toHaveTextContent("72 % · Les Hiboux (996)");
    expect(dialog).toHaveTextContent("Brise-Glace (388) · 28 %");
    // Mon score exact est signalé par un mot, pas seulement par la couleur
    const mine = within(dialog).getByText("mon choix").closest("li");
    expect(mine).toHaveTextContent("2 – 1");

    const friends = within(dialog).getByRole("region", { name: "Mes amis" });
    expect(friends).toHaveTextContent("Groupe « LAN du jeudi »");
    const rows = within(friends).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Moi · Pacôme (vous)Les Hiboux 2 – 1Verrouillé");
    expect(rows[2]).toHaveTextContent("zéro_tiltBrise-Glace 1 – 2");
  });

  it("avant verrouillage : rien n'est montré, un encart l'annonce", async () => {
    const { dialog } = await open(/^Demi-finale 2 :/, signedIn);
    expect(dialog).toHaveTextContent("Répartition et choix des amis au coup d'envoi");
    expect(within(dialog).queryByRole("region", { name: "Mes amis" })).toBeNull();
    expect(dialog).not.toHaveTextContent("%");
  });

  it("avant verrouillage : vainqueur et score choisis au clavier, puis validés", async () => {
    actions.predictMatch.mockResolvedValue({ ok: true, data: {} });
    const { user, dialog } = await open(/^Demi-finale 2 :/, signedIn);
    const winners = within(dialog).getAllByRole("radio");
    winners[1]?.focus();
    await user.keyboard(" ");
    const second = stage.rounds[1]?.matches[1]?.slots[1];
    const scores = within(dialog).getByRole("radiogroup", { name: /Score exact/ });
    await user.click(within(scores).getByRole("radio", { name: "2-1" }));
    await user.click(within(dialog).getByRole("button", { name: "Valider mon prono" }));

    // Score renvoyé dans l'ordre des emplacements : l'emplacement 1 gagne 2-1 → [1, 2]
    expect(actions.predictMatch).toHaveBeenCalledWith("coupe-hiver", expect.any(String), {
      winnerId: second?.participantId,
      score: [1, 2],
    });
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      `Pronostic enregistré : ${second?.name} gagne 2-1.`,
    );
  });

  it("avant verrouillage : sans vainqueur, l'erreur est liée au groupe de choix", async () => {
    const { user, dialog } = await open(/^Demi-finale 2 :/, signedIn);
    await user.click(within(dialog).getByRole("button", { name: "Valider mon prono" }));
    const group = within(dialog).getByRole("radiogroup", { name: "Qui gagne ?" });
    expect(group).toHaveAttribute("aria-invalid", "true");
    expect(group).toHaveAccessibleDescription(/Choisis le vainqueur/);
    expect(actions.predictMatch).not.toHaveBeenCalled();
  });

  it("un match ouvert est marqué « à pronostiquer », puis « pronostiqué » une fois choisi", () => {
    const { rerender } = render(<Bracket stage={stage} level={3} predictions={signedIn} />);
    const semi = () => screen.getByRole("button", { name: /^Demi-finale 2 :/ });
    expect(semi()).toHaveAccessibleName(/, à pronostiquer$/);
    // Match déjà joué : pas de marque
    expect(screen.getByRole("button", { name: /^Quart de finale 1 :/ })).not.toHaveAccessibleName(
      /pronostiqu/,
    );
    const mine = [{ matchId: semi().dataset.matchId ?? "" }] as TournamentPredictions["mine"];
    rerender(<Bracket stage={stage} level={3} predictions={{ ...signedIn, mine }} />);
    expect(semi()).toHaveAccessibleName(/, pronostiqué$/);
  });

  it("avant verrouillage : le refus de l'API s'affiche", async () => {
    actions.predictMatch.mockResolvedValue({
      ok: false,
      message: "Pronostic fermé : le match a commencé.",
    });
    const { user, dialog } = await open(/^Demi-finale 2 :/, signedIn);
    await user.click(within(dialog).getAllByRole("radio")[0] as HTMLElement);
    await user.click(within(dialog).getByRole("button", { name: "Valider mon prono" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Pronostic fermé : le match a commencé.",
    );
  });

  it("sans session : invite à se connecter pour voir les amis", async () => {
    const { dialog } = await open(/^Quart de finale 1 :/, {
      ...signedIn,
      friends: null,
      signedIn: false,
    });
    expect(within(dialog).getByRole("link", { name: "Connecte-toi" })).toHaveAttribute(
      "href",
      "/connexion",
    );
  });

  it("connecté sans groupe d'amis : invite à en rejoindre un", async () => {
    const admin = createMockPredictionsApi({
      id: "mock-admin",
      email: "admin@seedline.test",
      displayName: "Admin (simulé)",
      role: "admin",
    });
    const { dialog } = await open(/^Quart de finale 1 :/, {
      ...signedIn,
      friends: await admin.friends("coupe-hiver"),
    });
    expect(dialog).toHaveTextContent("Rejoins un groupe d'amis pour comparer vos pronostics.");
    expect(dialog).not.toHaveTextContent("mon choix");
  });

  it("Tab reste dans la fiche et « Fermer » se déclenche au clavier", async () => {
    const { user, dialog } = await open(/^Quart de finale 1 :/, signedIn);
    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    within(dialog).getByRole("button", { name: "Fermer" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /^Quart de finale 1 :/ })).toHaveFocus();
  });

  it("Échap ferme la fiche et rend le focus au match", async () => {
    const { user } = await open(/^Quart de finale 1 :/, signedIn);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: /^Quart de finale 1 :/ })).toHaveFocus();
  });
});
