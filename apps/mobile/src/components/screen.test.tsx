import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { navigate } from "../../test/setup";
import { api, DEMO_ACCOUNT } from "../api";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import { Screen } from "./Screen";

describe("Screen et AuthContext", () => {
  it("le bouton de compte ouvre l'écran Compte et dit l'état de connexion", async () => {
    await api.logout();
    const view = render(
      <AuthProvider>
        <Screen title="Test">
          <span>contenu</span>
        </Screen>
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Se connecter ou créer un compte/ }));
    expect(navigate).toHaveBeenCalledWith("Compte");
    view.unmount();
  });

  it("useAuth hors fournisseur : erreur explicite", () => {
    const Probe = () => {
      useAuth();
      return null;
    };
    const spy = console.error;
    console.error = () => {};
    expect(() => render(<Probe />)).toThrow(/AuthProvider/);
    console.error = spy;
    void DEMO_ACCOUNT;
  });
});
