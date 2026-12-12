// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMockProfileApi } from "@/lib/api/profile-api";
import { BadgeGrid } from "./badge-grid";
import { RecentPredictions } from "./recent-predictions";
import { badgeIcon, titleLabel } from "./badge-format";

// L'action serveur n'est pas exécutable dans jsdom
vi.mock("@/app/profil/actions", () => ({ chooseTitle: vi.fn() }));
const { TitleForm } = await import("./title-form");

const profile = await createMockProfileApi().profile();
if (!profile) throw new Error("profil simulé attendu");

describe("BadgeGrid", () => {
  it("annonce le compte, et l'état de chaque badge en mots", () => {
    render(<BadgeGrid badges={profile.badges} />);
    expect(screen.getByText("4 obtenus sur 8")).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    // Obtenus d'abord : date ou tournoi ; verrouillés : progression écrite
    expect(within(items[0]!).getByText("Obtenu le 21/11")).toBeTruthy();
    expect(within(items[1]!).getByText("Coupe d'automne")).toBeTruthy();
    expect(items[4]!.textContent).toContain("Verrouillé, progression :0 sur 1");
  });
});

describe("TitleForm", () => {
  it("propose les badges obtenus et « Aucun titre », le titre actuel coché", () => {
    const earned = profile.badges.filter((b) => b.earnedAt);
    render(<TitleForm earned={earned} current="streak-5" />);
    const group = screen.getByRole("group", { name: "Titre affiché" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(5);
    expect(within(group).getByRole("radio", { name: /En feu/ })).toHaveProperty("checked", true);
    expect(within(group).getByRole("radio", { name: "Aucun titre" })).toHaveProperty(
      "checked",
      false,
    );
  });
});

describe("RecentPredictions", () => {
  it("donne le résultat de chaque prono en mot, pas seulement en couleur", () => {
    render(<RecentPredictions predictions={profile.recentPredictions ?? []} />);
    const items = within(screen.getByRole("region", { name: "Derniers pronostics" })).getAllByRole(
      "listitem",
    );
    expect(items).toHaveLength(4);
    expect(items[1]!.textContent).toContain("Mon choix : Les Grizzlis");
    expect(within(items[1]!).getByText("Faux")).toBeTruthy();
    expect(within(items[0]!).getByText("Juste")).toBeTruthy();
  });
});

describe("formats", () => {
  it("titre avec tournoi, et icône par famille de badge", () => {
    expect(titleLabel(profile.badges[1]!)).toBe("Meilleur pronostiqueur · Coupe d'automne");
    expect(badgeIcon("streak-10")).toBe("flame");
    expect(badgeIcon("exact-5")).toBe("eye");
    expect(badgeIcon("inconnu")).toBe("medal");
  });
});
