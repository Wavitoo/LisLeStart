// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreateGroupDialog, JoinGroupDialog } from "./group-dialogs";

const actions = vi.hoisted(() => ({ createGroup: vi.fn(), joinGroup: vi.fn() }));
const push = vi.fn();
vi.mock("@/app/groupes/actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

beforeEach(() => vi.clearAllMocks());

const group = { id: "g1", name: "LAN du jeudi", memberCount: 1, inviteCode: "K7PM-Q2XD" };

describe("CreateGroupDialog", () => {
  it("crée le groupe puis montre le code à partager", async () => {
    actions.createGroup.mockResolvedValue({ ok: true, group });
    const user = userEvent.setup();
    render(<CreateGroupDialog trigger={<button type="button">Ouvrir</button>} />);
    await user.click(screen.getByRole("button", { name: "Ouvrir" }));
    await user.type(screen.getByLabelText("Nom du groupe"), "LAN du jeudi");
    await user.click(screen.getByRole("button", { name: "Créer le groupe" }));

    expect(actions.createGroup).toHaveBeenCalledWith("LAN du jeudi");
    expect(await screen.findByText("K7PM-Q2XD")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voir le groupe" })).toHaveAttribute(
      "href",
      "/groupes/g1",
    );
  });

  it("lie l'erreur au champ quand le nom est vide, sans appeler l'API", async () => {
    const user = userEvent.setup();
    render(<CreateGroupDialog trigger={<button type="button">Ouvrir</button>} />);
    await user.click(screen.getByRole("button", { name: "Ouvrir" }));
    await user.click(screen.getByRole("button", { name: "Créer le groupe" }));

    expect(screen.getByLabelText("Nom du groupe")).toHaveAccessibleDescription(
      expect.stringContaining("Donne un nom au groupe"),
    );
    expect(actions.createGroup).not.toHaveBeenCalled();
  });
});

describe("JoinGroupDialog", () => {
  it("s'ouvre rempli depuis un lien d'invitation et mène au groupe", async () => {
    actions.joinGroup.mockResolvedValue({ ok: true, group });
    const user = userEvent.setup();
    render(<JoinGroupDialog initialCode="K7PM-Q2XD" trigger={<button type="button">J</button>} />);
    expect(screen.getByLabelText("Code ou lien")).toHaveValue("K7PM-Q2XD");
    await user.click(screen.getByRole("button", { name: "Rejoindre" }));
    expect(push).toHaveBeenCalledWith("/groupes/g1");
  });

  it("affiche le refus de l'API sous le champ", async () => {
    actions.joinGroup.mockResolvedValue({ ok: false, message: "Aucun groupe ne correspond." });
    const user = userEvent.setup();
    render(<JoinGroupDialog initialCode="ZZZZ-ZZZZ" trigger={<button type="button">J</button>} />);
    await user.click(screen.getByRole("button", { name: "Rejoindre" }));
    expect(await screen.findByLabelText("Code ou lien")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Aucun groupe ne correspond.")).toBeInTheDocument();
  });
});
