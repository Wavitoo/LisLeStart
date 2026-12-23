// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardScreen } from "./dashboard-screen";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

/** Socket.IO factice : on garde les écouteurs pour simuler la connexion et les événements. */
const socket = {
  handlers: new Map<string, () => void>(),
  on: vi.fn((event: string, handler: () => void) => socket.handlers.set(event, handler)),
  emit: vi.fn(),
  disconnect: vi.fn(),
};
vi.mock("socket.io-client", () => ({ io: () => socket }));

const view = (props: Partial<Parameters<typeof DashboardScreen>[0]> = {}) =>
  render(
    <DashboardScreen
      tournamentId="coupe-hiver"
      tournamentName="Coupe d'hiver"
      header={<h1>En-tête</h1>}
      live={<p>Match en cours</p>}
      bracket={<p>Vue arbre</p>}
      standings={<p>Vue classement</p>}
      side={<p>Pronostiqueurs</p>}
      {...props}
    />,
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  socket.handlers.clear();
});
afterEach(() => vi.useRealTimers());

describe("affichage", () => {
  it("arbre d'abord, rotation toutes les 20 s, coupée par l'interrupteur", () => {
    view();
    expect(screen.getByText("Vue arbre")).toBeVisible();
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByText("Vue classement")).toBeVisible();
    const rotation = screen.getByRole("switch", { name: /Alterner/ });
    expect(rotation).toHaveAttribute("aria-checked", "true");
    fireEvent.click(rotation);
    expect(rotation).toHaveAttribute("aria-checked", "false");
    act(() => vi.advanceTimersByTime(40_000));
    expect(screen.getByText("Vue classement")).toBeVisible();
  });

  it("onglets au clavier ou à la souris", () => {
    view();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Classement" }));
    expect(screen.getByRole("tab", { name: "Classement" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("une seule vue : ni onglets ni rotation", () => {
    view({ bracket: null });
    expect(screen.getByText("Vue classement")).toBeVisible();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("barre de contrôle masquée après 3 s, revient au mouvement, reste si elle a le focus", () => {
    view();
    const toolbar = screen.getByRole("toolbar", { name: "Contrôles du dashboard" });
    act(() => vi.advanceTimersByTime(3_000));
    expect(toolbar).toHaveClass("opacity-0");
    fireEvent.mouseMove(window);
    expect(toolbar).toHaveClass("opacity-100");
    act(() => screen.getByRole("button", { name: /Plein écran/ }).focus());
    act(() => vi.advanceTimersByTime(3_000));
    expect(toolbar).toHaveClass("opacity-100");
  });
});

describe("raccourcis", () => {
  it("F : plein écran demandé puis quitté ; refus du navigateur ignoré", async () => {
    const request = vi.fn(async () => {});
    const exit = vi.fn(async () => {});
    document.documentElement.requestFullscreen = request;
    document.exitFullscreen = exit;
    view();
    fireEvent.keyDown(window, { key: "f" });
    expect(request).toHaveBeenCalled();
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: document.body,
    });
    fireEvent.click(screen.getByRole("button", { name: /Plein écran/ }));
    expect(exit).toHaveBeenCalled();
    // Échap en plein écran : laissé au navigateur
    fireEvent.keyDown(window, { key: "Escape" });
    expect(router.push).not.toHaveBeenCalled();
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    document.documentElement.requestFullscreen = vi.fn(async () =>
      Promise.reject(new Error("refusé")),
    );
    fireEvent.keyDown(window, { key: "F" });
  });

  it("Échap quitte vers la page du tournoi ; modificateurs ignorés", () => {
    view();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(router.push).toHaveBeenCalledWith("/tournois/coupe-hiver");
  });
});

describe("temps réel", () => {
  it("abonnement à la room, rechargement regroupé, secours toutes les 30 s, déconnexion", () => {
    const { unmount } = view();
    act(() => socket.handlers.get("connect")?.());
    expect(socket.emit).toHaveBeenCalledWith(
      "subscribe",
      { type: "tournament", id: "coupe-hiver" },
      expect.any(Function),
    );
    act(() => {
      socket.handlers.get("match:updated")?.();
      socket.handlers.get("standings:updated")?.();
    });
    act(() => vi.advanceTimersByTime(1_000));
    expect(router.refresh).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(30_000));
    expect(router.refresh).toHaveBeenCalledTimes(2);
    act(() => socket.handlers.get("match:updated")?.());
    unmount();
    expect(socket.disconnect).toHaveBeenCalled();
  });
});
