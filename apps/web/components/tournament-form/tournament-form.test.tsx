// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MOCK_GAMES } from "@/lib/api/mock-admin";
import { LIMITS, type TournamentFormValues } from "@/lib/tournament-form/schema";
import { defaultStage, defaultTournamentValues } from "@/lib/tournament-form/values";
import { validateCustomFieldLabel } from "./custom-fields";
import { TournamentForm } from "./tournament-form";

/** Rend le formulaire et ouvre l'étape « Étapes » (dernière étape de l'assistant). */
async function setup(values: Partial<TournamentFormValues> = {}, step = /^3 Étapes/) {
  const onSubmit = vi
    .fn()
    .mockResolvedValue({ ok: true, tournament: { id: "t1", name: "Coupe d'hiver" } });
  const user = userEvent.setup();
  render(
    <TournamentForm
      games={MOCK_GAMES}
      onSubmit={onSubmit}
      defaultValues={{ ...defaultTournamentValues(), ...values }}
    />,
  );
  await user.click(screen.getByRole("button", { name: step }));
  return { user, onSubmit };
}

/** Informations et participants valides : seules les étapes peuvent être en erreur. */
const validValues = {
  name: "Coupe d'hiver",
  gameId: "game-fps",
  startsAt: "2026-12-13T18:00",
  endsAt: "2026-12-15T18:00",
  capacity: 16,
};

const twoStages = {
  stages: [defaultStage("round_robin"), defaultStage("double_elimination")],
};

const stageTitles = () =>
  within(screen.getByRole("list", { name: "Étapes du tournoi, dans l'ordre" }))
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);

const liveRegion = () => document.querySelector('[aria-live="polite"]');

describe("Étapes : ajout et suppression", () => {
  it("ajoute une étape, l'annonce et place le focus sur son format", async () => {
    const { user } = await setup();
    expect(stageTitles()).toEqual(["Étape 1 · Élimination simple"]);

    await user.click(screen.getByRole("button", { name: /Ajouter une étape/ }));

    expect(stageTitles()).toEqual(["Étape 1 · Élimination simple", "Étape 2 · Élimination simple"]);
    expect(liveRegion()).toHaveTextContent("Étape 2 ajoutée : Élimination simple.");
    await waitFor(() => expect(document.getElementById("field-stages-1-format")).toHaveFocus());
  });

  it("supprime une étape au clavier, renumérote et annonce", async () => {
    const { user } = await setup(twoStages);
    screen.getByRole("button", { name: "Supprimer l'étape 1" }).focus();
    await user.keyboard("{Enter}");

    expect(stageTitles()).toEqual(["Étape 1 · Élimination double"]);
    expect(liveRegion()).toHaveTextContent("Étape 1 supprimée. 1 étape restante.");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Étape 1 · Élimination double" })).toHaveFocus(),
    );
  });

  it("exige au moins une étape : erreur sous le bouton d'ajout et dans le récapitulatif", async () => {
    const { user, onSubmit } = await setup({
      ...validValues,
      stages: [defaultStage("single_elimination")],
    });
    await user.click(screen.getByRole("button", { name: "Supprimer l'étape 1" }));
    expect(liveRegion()).toHaveTextContent("Aucune étape");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Ajouter une étape/ })).toHaveFocus(),
    );

    await user.click(screen.getByRole("button", { name: "Publier le tournoi" }));

    const message =
      "Ajoute au moins une étape : clique sur « + Ajouter une étape » puis choisis son format.";
    const addButton = screen.getByRole("button", { name: /Ajouter une étape/ });
    expect(addButton).toHaveAccessibleDescription(`Erreur : ${message}`);
    expect(screen.getByRole("link", { name: message })).toHaveAttribute("href", "#add-stage");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("Étapes : réordonner sans souris", () => {
  it("Descendre (Entrée) déplace l'étape, met à jour les numéros et annonce la position", async () => {
    const { user } = await setup(twoStages);
    expect(stageTitles()).toEqual([
      "Étape 1 · Poules (round robin)",
      "Étape 2 · Élimination double",
    ]);

    screen.getByRole("button", { name: "Descendre l'étape 1" }).focus();
    await user.keyboard("{Enter}");

    expect(stageTitles()).toEqual([
      "Étape 1 · Élimination double",
      "Étape 2 · Poules (round robin)",
    ]);
    expect(liveRegion()).toHaveTextContent("Étape 1 déplacée en position 2");
    // L'étape est maintenant la dernière : Descendre est désactivé, le focus passe sur Monter.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Monter l'étape 2" })).toHaveFocus(),
    );
    expect(screen.getByRole("button", { name: "Descendre l'étape 2" })).toBeDisabled();
  });

  it("Monter (Espace) annonce « Étape 2 déplacée en position 1 »", async () => {
    const { user } = await setup(twoStages);
    screen.getByRole("button", { name: "Monter l'étape 2" }).focus();
    await user.keyboard(" ");

    expect(stageTitles()).toEqual([
      "Étape 1 · Élimination double",
      "Étape 2 · Poules (round robin)",
    ]);
    expect(liveRegion()).toHaveTextContent("Étape 2 déplacée en position 1");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Descendre l'étape 1" })).toHaveFocus(),
    );
  });

  it("réordonne plusieurs fois de suite au clavier, le focus suit l'étape", async () => {
    const { user } = await setup({
      stages: [
        defaultStage("swiss"),
        defaultStage("round_robin"),
        defaultStage("single_elimination"),
      ],
    });
    screen.getByRole("button", { name: "Descendre l'étape 1" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Descendre l'étape 2" })).toHaveFocus(),
    );
    await user.keyboard("{Enter}");

    expect(stageTitles()).toEqual([
      "Étape 1 · Poules (round robin)",
      "Étape 2 · Élimination simple",
      "Étape 3 · Ronde suisse",
    ]);
    expect(liveRegion()).toHaveTextContent("Étape 2 déplacée en position 3");
  });

  it("la première étape ne peut pas monter, la dernière ne peut pas descendre", async () => {
    await setup(twoStages);
    expect(screen.getByRole("button", { name: "Monter l'étape 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Descendre l'étape 2" })).toBeDisabled();
  });

  it("la qualification suit l'ordre des étapes", async () => {
    const { user } = await setup(twoStages);
    expect(
      screen.getByText(
        "Qualification : les 2 premiers de chaque poule rejoignent l'étape 2 (1er de A contre 2e de B…)",
      ),
    ).toBeInTheDocument();

    screen.getByRole("button", { name: "Descendre l'étape 1" }).focus();
    await user.keyboard("{Enter}");
    // Les poules sont maintenant la dernière étape : plus de qualification
    expect(screen.queryByText(/Qualification :/)).not.toBeInTheDocument();
  });
});

describe("Erreurs à l'envoi", () => {
  it("relie chaque erreur à son champ, et déplace le focus vers le récapitulatif", async () => {
    const { user, onSubmit } = await setup();
    await user.click(screen.getByRole("button", { name: "Publier le tournoi" }));

    const summary = await screen.findByRole("heading", {
      name: /Le formulaire contient \d+ erreurs/,
    });
    await waitFor(() => expect(summary.parentElement).toHaveFocus());

    const name = screen.getByRole("textbox", { name: "Nom du tournoi" });
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription(
      "Erreur : Indique le nom du tournoi : par exemple « Coupe d'hiver ».",
    );
    expect(onSubmit).not.toHaveBeenCalled();

    // Le lien du récapitulatif place le focus sur le champ
    await user.click(
      screen.getByRole("link", {
        name: "Indique le nom du tournoi : par exemple « Coupe d'hiver ».",
      }),
    );
    expect(name).toHaveFocus();
  });

  it("règle croisée : la fin avant le début, sous le champ Fin", async () => {
    const { user } = await setup({ startsAt: "2026-12-13T18:00", endsAt: "2026-12-12T18:00" });
    await user.click(screen.getByRole("button", { name: "Publier le tournoi" }));
    const end = screen.getByLabelText("Fin");
    expect(end).toHaveAttribute("aria-invalid", "true");
    expect(end).toHaveAccessibleDescription(
      "Erreur : La date de fin précède la date de début : choisis une date après le 13/12/2026 à 18:00.",
    );
  });

  it("envoie le tournoi converti quand tout est valide et annonce la publication", async () => {
    const { user, onSubmit } = await setup(validValues);
    await user.click(screen.getByRole("button", { name: "Publier le tournoi" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      name: "Coupe d'hiver",
      capacity: 16,
      teamSize: null,
      stages: [{ format: "single_elimination" }],
    });
    // dnd-kit rend aussi une région role="status" (vide) : on cible celle du formulaire
    const status = await screen.findByText(/Tournoi « Coupe d'hiver » publié\./);
    expect(status).toHaveAttribute("role", "status");
    await waitFor(() => expect(status).toHaveFocus());
  });
});

describe("Assistant en étapes", () => {
  it("Continuer valide l'étape : erreurs sur place, sinon passage à l'étape suivante", async () => {
    const { user } = await setup({}, /^1 Informations/);
    await user.click(screen.getByRole("button", { name: "Continuer · Participants" }));

    const summary = await screen.findByRole("heading", {
      name: /Le formulaire contient \d+ erreurs/,
    });
    await waitFor(() => expect(summary.parentElement).toHaveFocus());
    expect(screen.getByRole("button", { name: /^1 Informations/ })).toHaveAttribute(
      "aria-current",
      "step",
    );

    await user.type(screen.getByRole("textbox", { name: "Nom du tournoi" }), "Coupe d'hiver");
    await user.click(screen.getByRole("combobox", { name: "Jeu" }));
    await user.click(screen.getByRole("option", { name: "FPS 5v5" }));
    await user.type(screen.getByLabelText("Début"), "2026-12-13T18:00");
    await user.type(screen.getByLabelText("Fin"), "2026-12-15T18:00");
    await user.click(screen.getByRole("button", { name: "Continuer · Participants" }));

    const heading = screen.getByRole("heading", { level: 2, name: "Participants et inscriptions" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("button", { name: /^1 Informations.*, terminée$/ })).toBeVisible();
  });

  it("les interrupteurs annoncent leur état et modifient l'envoi", async () => {
    const { user, onSubmit } = await setup(validValues, /^2 Participants/);
    const approval = screen.getByRole("switch", { name: "Inscriptions sur validation" });
    expect(approval).toHaveAttribute("aria-checked", "false");
    await user.click(approval);
    expect(approval).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: /^3 Étapes/ }));
    await user.click(screen.getByRole("button", { name: "Publier le tournoi" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ registrationMode: "approval" });
  });
});

describe("Champs d'inscription personnalisés", () => {
  it("validation du nom : vide, trop long, doublon (casse ignorée)", () => {
    expect(validateCustomFieldLabel("  ", [])).toMatch(/Indique le nom/);
    expect(validateCustomFieldLabel("x".repeat(500), [])).toMatch(/dépasse/);
    expect(validateCustomFieldLabel("Pseudo", ["pseudo "])).toMatch(/existe déjà/);
    expect(validateCustomFieldLabel("Rang", ["Pseudo"])).toBeNull();
  });

  it("ajoute un champ obligatoire depuis la boîte, refuse un nom vide, puis le retire", async () => {
    const { user } = await setup({}, /^2 Participants/);
    expect(screen.getByText("Aucun pour l'instant.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Ajouter un champ/ }));
    const dialog = screen.getByRole("dialog", { name: "Ajouter un champ" });
    await user.click(within(dialog).getByRole("button", { name: "Ajouter le champ" }));
    expect(within(dialog).getByText(/Indique le nom/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Nom du champ"), "Pseudo en jeu");
    expect(within(dialog).queryByText(/Indique le nom/)).toBeNull();
    await user.click(within(dialog).getByRole("checkbox", { name: "Réponse obligatoire" }));
    await user.click(within(dialog).getByRole("button", { name: "Ajouter le champ" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/Pseudo en jeu · obligatoire/)).toBeInTheDocument();

    // Annuler remet la boîte à zéro
    await user.click(screen.getByRole("button", { name: /Ajouter un champ/ }));
    await user.type(screen.getByLabelText("Nom du champ"), "Brouillon");
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    await user.click(screen.getByRole("button", { name: /Ajouter un champ/ }));
    expect(screen.getByLabelText("Nom du champ")).toHaveValue("");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Retirer le champ « Pseudo en jeu »" }));
    expect(screen.getByText("Aucun pour l'instant.")).toBeInTheDocument();
  });

  it("au maximum de champs : bouton désactivé et explication", async () => {
    const customFields = Array.from({ length: LIMITS.customFieldsMax }, (_, i) => ({
      label: `Champ ${i}`,
      required: false,
    }));
    await setup({ customFields }, /^2 Participants/);
    expect(screen.getByRole("button", { name: /Ajouter un champ/ })).toBeDisabled();
    expect(screen.getByText(/champs au maximum/)).toBeInTheDocument();
  });
});

describe("Étapes : texte de qualification et jour", () => {
  it("poules (1 ou 3 qualifiés), suisse, FFA ; aucune ligne pour la dernière étape", async () => {
    const stage = (
      format: Parameters<typeof defaultStage>[0],
      qualifiers: number,
      startsOn = "",
    ) => ({
      ...defaultStage(format),
      qualifiers,
      startsOn,
    });
    await setup({
      stages: [
        stage("round_robin", 1, "2026-12-13"),
        stage("round_robin", 3),
        stage("swiss", 1),
        stage("free_for_all", 4),
        stage("single_elimination", 8),
      ],
    });
    expect(screen.getByText(/le premier de chaque poule rejoint l'étape 2/)).toBeInTheDocument();
    expect(
      screen.getByText(/les 3 premiers de chaque poule rejoignent l'étape 3/),
    ).toBeInTheDocument();
    expect(screen.getByText(/le premier rejoint l'étape 4/)).toBeInTheDocument();
    expect(screen.getByText(/les 4 premiers rejoignent l'étape 5/)).toBeInTheDocument();
  });
});

describe("Refus du serveur, jeux indisponibles, équipes", () => {
  it("le refus de l'API s'affiche en alerte", async () => {
    const { user, onSubmit } = await setup(validValues);
    onSubmit.mockResolvedValueOnce({ ok: false, message: "Nom déjà utilisé." });
    await user.click(screen.getByRole("button", { name: "Publier le tournoi" }));
    const alert = await screen.findByText("Nom déjà utilisé.");
    expect(alert.closest('[role="alert"]')).not.toBeNull();
  });

  it("liste des jeux en panne : explication sous le champ ; tournoi en équipe : titulaires", async () => {
    const user = userEvent.setup();
    render(
      <TournamentForm
        games={null}
        onSubmit={vi.fn()}
        defaultValues={{ ...defaultTournamentValues(), participantMode: "team" }}
      />,
    );
    expect(screen.getByText(/La liste des jeux n'a pas pu être chargée/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^2 Participants/ }));
    expect(screen.getByLabelText("Titulaires")).toBeInTheDocument();
    expect(screen.getByText("Nombre d'équipes.")).toBeInTheDocument();
  });
});
