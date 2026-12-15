// @vitest-environment jsdom
import type { BracketStage } from "@lislestart/shared";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { mockTournamentData } from "@/lib/api/mock-tournaments";
import { BracketSection } from "./bracket-section";

vi.mock("@/app/tournois/[id]/actions", () => ({}));

const stages = (id: string): BracketStage[] => mockTournamentData()[id]?.bracket ?? [];

describe("affichages par format", () => {
  it("poules : grille croisée, résultat en lettre et en score, pas seulement en couleur", () => {
    render(<BracketSection result={{ ok: true, data: stages("coupe-hiver").slice(0, 1) }} />);
    const grid = screen.getAllByRole("table")[0] as HTMLElement;
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(4);
    const firstRow = within(grid).getAllByRole("row")[1] as HTMLElement;
    // Le premier de la poule bat les trois autres
    expect(firstRow).toHaveTextContent(
      /même participant.*victoire 2-1.*victoire 2-0.*victoire 2-0/,
    );
  });

  it("ronde suisse : parcours par participant, bilan en chiffres et en mots", () => {
    render(<BracketSection result={{ ok: true, data: stages("rondes-echecs") }} />);
    const table = screen.getByRole("table", { name: /Parcours de chaque participant/ });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Participant", "Ronde 1", "Ronde 2", "Ronde 3", "Bilan"]);
    // 8 joueurs, classés par victoires : le premier a gagné ses deux rondes
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(8);
    expect(rows[0]).toHaveTextContent(/victoire.*victoire.*2 victoires, 0 défaite/);
  });

  it("FFA : manches classées par points, place écrite en toutes lettres", () => {
    render(<BracketSection result={{ ok: true, data: stages("grand-prix-kart") }} />);
    const heat = screen.getByRole("heading", { name: /^Manches · match 1/ }).closest("li");
    const rows = within(heat as HTMLElement).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("1re (1re place)Turbo Lapin10 pts");
    expect(rows[3]).toHaveTextContent("4e (4e place)Ligne Droite4 pts");
  });
});
