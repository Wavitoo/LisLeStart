// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  NotFoundError,
  RedirectError,
  jar,
  loginAs,
  renderPage,
  renderServer,
} from "@/test/next-server";
import { MOCK_SPECTATOR_ID } from "@/lib/api/auth-api";
import { mockTournamentData } from "@/lib/api/mock-tournaments";
import { getPublicApi } from "@/lib/api/server";

vi.mock("next/headers", async () => (await import("@/test/next-server")).headersModule);
vi.mock("next/navigation", async () => (await import("@/test/next-server")).navigationModule);
vi.mock("next/cache", async () => (await import("@/test/next-server")).cacheModule);
vi.mock("next/font/local", () => ({ default: () => ({ variable: "font", className: "font" }) }));

/*
 * Pages publiques et espace connecté, rendues comme par le serveur avec l'API simulée : chaque
 * page lit ses données, ses paramètres d'URL et la session, puis produit le HTML attendu.
 */

const h1 = () => screen.getByRole("heading", { level: 1 });

describe("pages publiques", () => {
  it("accueil", async () => {
    await loginAs(null);
    await renderPage(() => import("./page"));
    expect(h1()).toBeInTheDocument();
    expect(screen.getAllByRole("link").length).toBeGreaterThan(3);
  });

  it("liste des tournois, avec et sans filtre de statut", async () => {
    await renderPage(() => import("./tournois/page"));
    expect(h1()).toHaveTextContent("Tournois");
    expect(screen.getByRole("link", { name: /^Tous/ })).toHaveAttribute("aria-current", "page");
    await renderPage(() => import("./tournois/page"), {}, { statut: "termines" });
    expect(screen.getByRole("link", { name: /^Terminés/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByText(/Coupe d'hiver/).length).toBeGreaterThan(0);
  });

  it("page d'un tournoi : arbre, participants, planning, classement", async () => {
    await renderPage(() => import("./tournois/[id]/page"), { id: "coupe-hiver" });
    expect(h1()).toHaveTextContent("Coupe d'hiver");
    for (const name of ["Participants", "Planning", "Classement"]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    }
    expect(screen.getAllByText("Les Hiboux").length).toBeGreaterThan(0);
  });

  it.each(["open-echecs", "rondes-echecs", "grand-prix-kart", "ligue-babyfoot"])(
    "page du tournoi %s (autres formats et états vides)",
    async (id) => {
      await renderPage(() => import("./tournois/[id]/page"), { id });
      expect(h1()).toBeInTheDocument();
    },
  );

  it("tournoi inconnu : 404, page et métadonnées", async () => {
    await expect(
      renderPage(() => import("./tournois/[id]/page"), { id: "inconnu" }),
    ).rejects.toThrow(NotFoundError);
    await expect(
      renderPage(() => import("./tournois/[id]/direct/page"), { id: "inconnu" }),
    ).rejects.toThrow(NotFoundError);
    const { generateMetadata } = await import("./tournois/[id]/page");
    expect(
      (await generateMetadata({ params: Promise.resolve({ id: "coupe-hiver" }) })).title,
    ).toMatch(/Coupe d'hiver/);
    expect(await generateMetadata({ params: Promise.resolve({ id: "inconnu" }) })).toBeTruthy();
    const direct = await import("./tournois/[id]/direct/page");
    expect(
      (await direct.generateMetadata({ params: Promise.resolve({ id: "coupe-hiver" }) })).title,
    ).toMatch(/Coupe d'hiver/);
    expect(
      await direct.generateMetadata({ params: Promise.resolve({ id: "inconnu" }) }),
    ).toBeTruthy();
    const { default: NotFound } = await import("./tournois/[id]/not-found");
    await renderServer(<NotFound />);
    expect(h1()).toBeInTheDocument();
  });

  it.each(["coupe-hiver", "grand-prix-kart", "ligue-babyfoot"])(
    "dashboard projetable de %s",
    async (id) => {
      await renderPage(() => import("./tournois/[id]/direct/page"), { id });
      expect(document.body.textContent).not.toBe("");
    },
  );

  it("index du dashboard", async () => {
    await renderPage(() => import("./dashboard/page"));
    expect(h1()).toHaveTextContent("Dashboard");
    expect(screen.getAllByRole("link", { name: /Ouvrir le dashboard/ }).length).toBeGreaterThan(0);
  });

  it("classements : chaque portée, sans puis avec session", async () => {
    await loginAs(null);
    for (const portee of [undefined, "tournoi", "groupe", "inconnue"]) {
      await renderPage(() => import("./classements/page"), {}, portee ? { portee } : {});
      expect(h1()).toHaveTextContent("Classements");
    }
    await loginAs("spectator");
    for (const portee of ["groupe", "tournoi"]) {
      await renderPage(() => import("./classements/page"), {}, { portee });
      expect(h1()).toHaveTextContent("Classements");
    }
    await renderPage(() => import("./classements/page"), {}, { portee: "groupe", id: "inconnu" });
    expect(h1()).toHaveTextContent("Classements");

    // Administrateur : dans aucun groupe, absent du classement général
    await loginAs("admin");
    await renderPage(() => import("./classements/page"), {}, { portee: "groupe" });
    expect(screen.getByRole("link", { name: "crée ou rejoins un groupe" })).toBeInTheDocument();
    await renderPage(() => import("./classements/page"));
    expect(screen.queryByText(/Ma position/)).toBeNull();
    // Liste des tournois en panne : aucun choix possible
    vi.spyOn(getPublicApi(), "list").mockRejectedValueOnce(new Error("panne"));
    await renderPage(() => import("./classements/page"), {}, { portee: "tournoi" });
    expect(screen.getByText("Aucun tournoi public pour le moment.")).toBeInTheDocument();
  });

  it("paramètres : préférences lues dans le cookie, message après enregistrement", async () => {
    await renderPage(() => import("./parametres/page"));
    expect(h1()).toBeInTheDocument();
    jar.set("seedline-prefs", JSON.stringify({ theme: "light", font: "dyslexia" }));
    await renderPage(() => import("./parametres/page"), {}, { enregistre: "1" });
    expect(screen.getAllByRole("radio").length).toBeGreaterThan(1);
    jar.delete("seedline-prefs");
  });

  it("gabarit racine : langue, polices, préférences", async () => {
    const { default: RootLayout } = await import("./layout");
    const node = await RootLayout({ children: <p>contenu</p> } as { children: ReactNode });
    await renderServer(node);
    expect(screen.getByText("contenu")).toBeInTheDocument();
  });

  it("erreur d'un tournoi : message et nouvel essai", async () => {
    const { default: ErrorPage } = await import("./tournois/[id]/error");
    await renderServer(<ErrorPage error={new Error("panne")} reset={() => {}} />);
    expect(screen.getByRole("button")).toBeInTheDocument();
  });
});

describe("connexion et inscription", () => {
  it("formulaires sans session, redirection avec session", async () => {
    await loginAs(null);
    await renderPage(() => import("./connexion/page"), {}, { suite: "/profil" });
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    await renderPage(() => import("./inscription/page"));
    expect(screen.getByLabelText("Email")).toBeInTheDocument();

    await loginAs("spectator");
    await expect(
      renderPage(() => import("./connexion/page"), {}, { suite: "/profil" }),
    ).rejects.toThrow(new RedirectError("/profil"));
    await expect(renderPage(() => import("./inscription/page"))).rejects.toThrow(RedirectError);
  });
});

describe("espace connecté", () => {
  it.each([
    ["./profil/page", "/connexion?suite=/profil"],
    ["./pronostics/page", "/connexion?suite=/pronostics"],
  ])("%s sans session : redirection vers la connexion", async (path, url) => {
    await loginAs(null);
    await expect(renderPage(() => import(/* @vite-ignore */ path))).rejects.toThrow(
      new RedirectError(url),
    );
  });

  it("groupes sans session : redirection, code d'invitation conservé", async () => {
    await loginAs(null);
    await expect(
      renderPage(() => import("./groupes/page"), {}, { code: "BABY-F7MD" }),
    ).rejects.toThrow(/redirect:\/connexion\?suite=/);
    await expect(
      renderPage(() => import("./groupes/[id]/page"), { id: "lan-du-jeudi" }),
    ).rejects.toThrow(/redirect:\/connexion/);
  });

  it("mes pronostics : modifiable, verrouillé, juste, faux, match hors arbre", async () => {
    await loginAs("spectator");
    const stage = mockTournamentData()["coupe-hiver"]!.bracket![0]!;
    const known = stage.rounds[0]!.matches[0]!;
    const [a, b] = known.slots.map((s) => s.participantId);
    const store = (globalThis as { __seedlineMockPicks?: { picks: Map<string, unknown> } })
      .__seedlineMockPicks!.picks;
    const entry = (matchId: string, over: object) => ({
      tournamentId: "coupe-hiver",
      stageId: stage.id,
      round: 1,
      matchId,
      number: 1,
      bestOf: 3,
      status: "done",
      participantIds: [a, b],
      matchDate: null,
      winnerId: a,
      score: null,
      points: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      lock: { open: false, reason: null, locksAt: null, code: "COMMENCE", lockAt: null },
      ...over,
    });
    const picks: [string, object][] = [
      [known.id, { lock: { open: true }, score: [2, 1] }],
      ["hors-1", {}],
      ["hors-2", { points: 5, participantIds: [null, "inconnu"] }],
      ["hors-3", { points: 0, winnerId: "inconnu", tournamentId: "tournoi-disparu" }],
    ];
    for (const [id, over] of picks) store.set(`${MOCK_SPECTATOR_ID}:${id}`, entry(id, over));
    try {
      await renderPage(() => import("./pronostics/page"));
      for (const label of ["Modifiable", "Verrouillé", "Prono juste", "Prono faux", "5 pts"]) {
        expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      }
      expect(screen.getAllByText(/À déterminer contre inconnu/).length).toBeGreaterThan(0);
    } finally {
      for (const [id] of picks) store.delete(`${MOCK_SPECTATOR_ID}:${id}`);
    }
  });

  it("profil, mes pronostics, groupes et classement d'un groupe", async () => {
    await loginAs("spectator");
    await renderPage(() => import("./profil/page"));
    expect(h1()).toBeInTheDocument();
    await renderPage(() => import("./pronostics/page"));
    expect(h1()).toHaveTextContent("Mes pronostics");
    await renderPage(() => import("./groupes/page"));
    expect(screen.getAllByText(/LAN du jeudi/).length).toBeGreaterThan(0);
    await renderPage(() => import("./groupes/page"), {}, { code: "BABY-F7MD" });
    expect(h1()).toBeInTheDocument();
    await renderPage(() => import("./groupes/[id]/page"), { id: "lan-du-jeudi" });
    expect(within(document.body).getAllByText(/LAN du jeudi/).length).toBeGreaterThan(0);
    await expect(
      renderPage(() => import("./groupes/[id]/page"), { id: "inconnu" }),
    ).rejects.toThrow(NotFoundError);
  });
});
