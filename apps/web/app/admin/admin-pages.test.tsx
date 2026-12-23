// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError, loginAs, renderPage, renderServer } from "@/test/next-server";
import { getAdminApi } from "@/lib/api/server";

vi.mock("next/headers", async () => (await import("@/test/next-server")).headersModule);
vi.mock("next/navigation", async () => (await import("@/test/next-server")).navigationModule);
vi.mock("next/cache", async () => (await import("@/test/next-server")).cacheModule);

/* Back-office rendu comme par le serveur, avec le magasin simulé du back-office. */

const h1 = () => screen.getByRole("heading", { level: 1 });

describe("gabarit du back-office", () => {
  it.each([
    [null, /Connecte-toi avec un compte administrateur/],
    ["spectator", /n'a pas les droits d'administration/],
  ] as const)("session %s : accès réservé", async (role, message) => {
    await loginAs(role);
    const { default: AdminLayout } = await import("./layout");
    await renderServer(await AdminLayout({ children: (<p>secret</p>) as ReactNode }));
    expect(h1()).toHaveTextContent("Accès réservé");
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByText("secret")).toBeNull();
  });

  it("administrateur : navigation et contenu", async () => {
    await loginAs("admin");
    const { default: AdminLayout } = await import("./layout");
    await renderServer(await AdminLayout({ children: (<p>contenu admin</p>) as ReactNode }));
    expect(screen.getByText("contenu admin")).toBeInTheDocument();
    expect(screen.getAllByRole("link").length).toBeGreaterThan(3);
  });
});

describe("pages du back-office", () => {
  it("vue d'ensemble", async () => {
    await loginAs("admin");
    await renderPage(() => import("./page"));
    expect(h1()).toHaveTextContent("Vue d'ensemble");
  });

  it("tournois : liste puis filtres", async () => {
    await renderPage(() => import("./tournois/page"));
    expect(h1()).toHaveTextContent("Tournois");
    await renderPage(() => import("./tournois/page"), {}, { source: "startgg" });
    expect(screen.getAllByText("Lecture seule").length).toBeGreaterThan(0);
    await renderPage(() => import("./tournois/page"), {}, { statut: "zzz", jeu: "inconnu" });
    expect(h1()).toHaveTextContent("Tournois");
  });

  it.each(["coupe-hiver", "open-echecs", "rondes-echecs", "grand-prix-kart", "ligue-babyfoot"])(
    "gestion du tournoi %s",
    async (id) => {
      await renderPage(() => import("./tournois/[id]/page"), { id });
      expect(screen.getByRole("heading", { level: 2, name: "Inscriptions" })).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { level: 2, name: "Import CSV ou JSON" }),
      ).toBeInTheDocument();
    },
  );

  it("seeding : une section par phase, qualifiés pas encore connus pour la suivante", async () => {
    await renderPage(() => import("./tournois/[id]/page"), { id: "coupe-hiver" });
    expect(screen.getByRole("region", { name: "Poules" })).toBeInTheDocument();
    const finale = screen.getByRole("region", { name: "Phase finale" });
    expect(finale).toHaveTextContent("Les qualifiés de cette phase ne sont pas encore connus.");
  });

  it("vue d'ensemble et litiges : API en panne, listes vides, litige tranché sans preuve", async () => {
    await loginAs("admin");
    const store = await getAdminApi();
    vi.spyOn(store, "overview").mockResolvedValueOnce(null);
    await renderPage(() => import("./page"));
    expect(screen.getByText(/la vue d'ensemble/)).toBeInTheDocument();
    vi.spyOn(store, "overview").mockResolvedValueOnce({
      serverTime: new Date().toISOString(),
      tournaments: [],
      awaitingResults: [
        {
          ...(await store.tournament("coupe-hiver"))!.matches[0]!,
          slots: [{ participantId: null, name: null, score: null }],
          station: "Table 4",
          tournamentId: "coupe-hiver",
          tournamentName: "Coupe d'hiver",
        } as never,
      ],
      openDisputes: [],
      recentImports: [
        {
          tournamentId: "sgg-x",
          name: "Import jamais synchronisé",
          sourceUrl: "",
          syncStatus: "syncing",
          lastSyncAt: null,
          nextSyncAt: null,
          error: null,
        } as never,
      ],
    });
    await renderPage(() => import("./page"));
    for (const text of [
      "Aucun tournoi en cours.",
      "Aucun tournoi à venir.",
      "Aucun litige ouvert.",
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText(/À déterminer/)).toBeInTheDocument();
    expect(screen.getByText(/Table 4/)).toBeInTheDocument();
    expect(screen.getByText("Jamais synchronisé")).toBeInTheDocument();

    vi.spyOn(store, "disputes").mockResolvedValueOnce(null);
    await renderPage(() => import("./litiges/page"));
    expect(screen.getByText(/les litiges/)).toBeInTheDocument();
    const [dispute] = (await store.disputes()) ?? [];
    vi.spyOn(store, "disputes").mockResolvedValueOnce([
      {
        ...dispute!,
        status: "resolved",
        declarations: dispute!.declarations.map((d) => ({
          ...d,
          evidence: { note: null, url: null },
        })),
        decision: {
          decidedAt: new Date().toISOString(),
          scores: [2, 1],
          comment: "Vidéo vérifiée.",
        },
      } as never,
    ]);
    await renderPage(() => import("./litiges/page"));
    expect(screen.getByText("Aucun litige ouvert.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Tranchés · 1/ })).toBeInTheDocument();
    expect(screen.getAllByText("Aucune preuve fournie.").length).toBeGreaterThan(0);
    expect(screen.getByText("Vidéo vérifiée.")).toBeInTheDocument();
  });

  it("imports start.gg : connecteur en panne, aucun import, import en erreur ; état illisible", async () => {
    await loginAs("admin");
    const store = await getAdminApi();
    vi.spyOn(store, "startgg").mockResolvedValueOnce({
      available: false,
      configured: true,
      checkedAt: new Date().toISOString(),
      rateLimit: null,
      imports: [
        {
          tournamentId: "sgg-x",
          name: "Open en panne",
          sourceUrl: "https://www.start.gg/tournament/x",
          syncStatus: "error",
          lastSyncAt: null,
          nextSyncAt: new Date().toISOString(),
          error: "Source injoignable.",
        },
      ],
    });
    await renderPage(() => import("./imports/page"));
    expect(screen.getByText("⚠ Ne répond pas")).toBeInTheDocument();
    expect(screen.queryByText("Requêtes")).toBeNull();
    expect(screen.getByText(/Jamais synchronisé · prochaine/)).toBeInTheDocument();
    expect(screen.getAllByText("Source injoignable.").length).toBeGreaterThan(0);

    vi.spyOn(store, "startgg").mockResolvedValueOnce({
      available: true,
      configured: true,
      checkedAt: new Date().toISOString(),
      rateLimit: { remaining: 12, limit: 60, resetsAt: new Date().toISOString() },
      imports: [],
    });
    await renderPage(() => import("./imports/page"));
    expect(screen.getByText("12/60")).toBeInTheDocument();
    expect(screen.getByText(/Aucun tournoi importé/)).toBeInTheDocument();

    vi.spyOn(store, "startgg").mockResolvedValueOnce({
      available: false,
      configured: false,
      checkedAt: new Date().toISOString(),
      rateLimit: null,
      imports: [],
    });
    await renderPage(() => import("./imports/page"));
    expect(screen.getByText(/Connecteur start.gg non configuré/)).toBeInTheDocument();
    expect(screen.getByText("⚠ Non configuré")).toBeInTheDocument();
    expect(screen.queryByText(/Réessaie la recherche/)).toBeNull();

    vi.spyOn(store, "startgg").mockResolvedValueOnce(null);
    await renderPage(() => import("./imports/page"));
    expect(screen.getByText(/l'état du connecteur/)).toBeInTheDocument();
  });

  it("tournoi importé : lecture seule ; tournoi inconnu : 404", async () => {
    await renderPage(() => import("./tournois/[id]/page"), { id: "sgg-open-des-remparts" });
    expect(screen.getAllByText(/lecture seule/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Vérifier le fichier" })).toBeNull();
    await expect(
      renderPage(() => import("./tournois/[id]/page"), { id: "inconnu" }),
    ).rejects.toThrow(NotFoundError);
  });

  it("nouveau tournoi", async () => {
    await renderPage(() => import("./tournois/nouveau/page"));
    expect(h1()).toBeInTheDocument();
  });

  it("jeux et statistiques", async () => {
    await renderPage(() => import("./jeux/page"));
    expect(h1()).toHaveTextContent("Jeux et statistiques");
  });

  it("pronostics et Pick'em : sans choix, tournoi interne, tournoi importé", async () => {
    await renderPage(() => import("./pronostics/page"));
    expect(h1()).toHaveTextContent("Pronostics et Pick'em");
    await renderPage(() => import("./pronostics/page"), {}, { tournoi: "coupe-hiver" });
    expect(screen.getAllByText(/Points croissants dans l'arbre/).length).toBeGreaterThan(0);
    await renderPage(() => import("./pronostics/page"), {}, { tournoi: "sgg-open-des-remparts" });
    expect(h1()).toBeInTheDocument();
    await renderPage(() => import("./pronostics/page"), {}, { tournoi: "inconnu" });
    expect(h1()).toBeInTheDocument();
  });

  it("litiges", async () => {
    await renderPage(() => import("./litiges/page"));
    expect(h1()).toHaveTextContent("Litiges");
    expect(screen.getAllByText(/Les Hiboux/).length).toBeGreaterThan(0);
  });

  it("imports start.gg : état, recherche, aucun résultat, panne", async () => {
    await renderPage(() => import("./imports/page"));
    expect(h1()).toHaveTextContent("Imports start.gg");
    await renderPage(() => import("./imports/page"), {}, { q: "lucioles" });
    expect(screen.getAllByText(/Coupe des Lucioles/).length).toBeGreaterThan(0);
    await renderPage(() => import("./imports/page"), {}, { q: "rien-du-tout" });
    expect(h1()).toBeInTheDocument();
    await renderPage(() => import("./imports/page"), {}, { q: "panne" });
    expect(screen.getAllByText(/start.gg ne répond pas/).length).toBeGreaterThan(0);
  });

  it("journal d'audit : filtres et page suivante", async () => {
    await renderPage(() => import("./audit/page"));
    expect(h1()).toHaveTextContent("Journal d'audit");
    await renderPage(
      () => import("./audit/page"),
      {},
      { action: "score.corrected", cible: "match" },
    );
    expect(screen.getAllByText(/Score corrigé/).length).toBeGreaterThan(0);
    await renderPage(() => import("./audit/page"), {}, { apres: "a5" });
    expect(h1()).toBeInTheDocument();
  });
});
