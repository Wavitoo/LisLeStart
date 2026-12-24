import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { toApiTournament } from "../lib/api/tournament-payload";
import { defaultTournamentValues, toCreateTournamentInput } from "../lib/tournament-form/values";
import { api, FAN, PLAYER_4, PLAYERS, signInAs } from "./sessions";

/*
 * Toutes les pages et les parcours principaux sur la VRAIE API (API_MOCK=false). Un tournoi à
 * 4 joueurs est créé et son arbre généré au début : pronostic, saisie du résultat et points.
 */

const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 16);
const ENTRANTS = [...PLAYERS, PLAYER_4];
const run = Date.now();
let tournamentId = "";
let stageId = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const [game] = await api<{ id: string }[]>("admin", "GET", "/games");
  if (!game)
    throw new Error("Aucun jeu en base : lance le seed (pnpm --filter @lislestart/api db:seed).");
  const payload = toApiTournament(
    toCreateTournamentInput({
      ...defaultTournamentValues(),
      name: `E2E parcours ${run}`,
      gameId: game.id,
      startsAt: day(3),
      endsAt: day(4),
      capacity: 4,
      checkIn: false,
    }),
  );
  const created = await api<{ id: string; stages: { id: string }[] }>(
    "admin",
    "POST",
    "/tournaments",
    payload.body,
  );
  tournamentId = created.id;
  stageId = created.stages[0]!.id;
  await api("admin", "PUT", `/tournaments/${tournamentId}/registration-settings`, { mode: "open" });
  for (const p of ENTRANTS) {
    await api(p.key, "POST", `/tournaments/${tournamentId}/registrations`, { answers: {} });
  }
  await api("admin", "POST", `/stages/${stageId}/matches/generate`, {});
});

type MyPrediction = { matchId: string; participantIds: string[]; points: number | null };
const myPredictions = async () =>
  (
    await api<{ predictions: MyPrediction[] }>(
      FAN.key,
      "GET",
      `/predictions/me?tournamentId=${tournamentId}`,
    )
  ).predictions;

/** Aucune trace d'API en panne ni de page d'erreur de Next. */
const BROKEN =
  /indisponible pour le moment|Tournoi indisponible|ne répond pas|Accès réservé|introuvable|Application error|Unhandled Runtime Error|Internal Server Error/;

/** Même seuil que e2e/a11y.spec.ts, mais sur les vraies données (listes pleines, litiges, répartition). */
async function expectNoAxeViolation(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const blocking = violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}) : ${v.help} — ${v.nodes.map((n) => n.target).join(", ")}`);
  expect(blocking, `${label}\n${blocking.join("\n")}`).toEqual([]);
}

async function expectPageOk(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status(), path).toBeLessThan(400);
  await expect(page.getByRole("heading", { level: 1 }).first(), path).toBeVisible();
  await expect(page.locator("main"), path).not.toContainText(BROKEN);
  await page.waitForLoadState("networkidle");
  await expectNoAxeViolation(page, path);
}

test.describe("chaque page s'affiche avec les données de l'API", () => {
  test("pages publiques, sans session", async ({ page }) => {
    for (const path of [
      "/",
      "/tournois",
      `/tournois/${tournamentId}`,
      `/tournois/${tournamentId}/direct`,
      "/classements",
      `/classements?scope=tournament&id=${tournamentId}`,
      "/dashboard",
      "/connexion",
      "/inscription",
    ]) {
      await expectPageOk(page, path);
    }
  });

  test("espace connecté d'un spectateur", async ({ page, context }) => {
    await signInAs(context, FAN.key);
    for (const path of ["/pronostics", "/profil", "/groupes", "/parametres"]) {
      await expectPageOk(page, path);
    }
  });

  test("back-office", async ({ page, context }) => {
    await signInAs(context, "admin");
    for (const path of [
      "/admin",
      "/admin/tournois",
      `/admin/tournois/${tournamentId}`,
      "/admin/jeux",
      `/admin/pronostics?tournoi=${tournamentId}`,
      "/admin/litiges",
      "/admin/imports",
      "/admin/audit",
    ]) {
      await expectPageOk(page, path);
    }
  });

  test("un spectateur n'entre pas dans le back-office", async ({ page, context }) => {
    await signInAs(context, FAN.key);
    await page.goto("/admin/tournois");
    await expect(page.getByText(/Accès réservé/).first()).toBeVisible();
  });
});

test.describe("pronostic, résultat et points", () => {
  test("le spectateur pronostique une demi-finale au clavier depuis la page du tournoi", async ({
    page,
    context,
  }) => {
    await signInAs(context, FAN.key);
    await page.goto(`/tournois/${tournamentId}`);
    await page.waitForLoadState("networkidle");
    // Épinglé par son id : une fois pronostiqué, son libellé ne finit plus par « à pronostiquer »
    const matchId = await page
      .getByRole("button", { name: /à pronostiquer$/ })
      .first()
      .getAttribute("data-match-id");
    const trigger = page.locator(`button[data-match-id="${matchId}"]`).first();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Mon pronostic" })).toBeVisible();
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await expectNoAxeViolation(page, "fiche de match ouverte");

    // Choix du vainqueur et validation sans souris : Tab jusqu'au groupe, flèche, Tab jusqu'au bouton
    const winner = dialog.getByRole("radiogroup", { name: "Qui gagne ?" });
    const submit = dialog.getByRole("button", { name: "Valider mon prono" });
    const tabUntil = async (ok: () => Promise<boolean>, what: string) => {
      for (let i = 0; i < 15 && !(await ok()); i++) await page.keyboard.press("Tab");
      expect(await ok(), `${what} atteint au clavier`).toBe(true);
    };
    await tabUntil(() => winner.evaluate((g) => g.contains(document.activeElement)), "le choix");
    await page.keyboard.press("Space");
    await expect(winner.getByRole("radio", { checked: true })).toHaveCount(1);
    await tabUntil(() => submit.evaluate((b) => b === document.activeElement), "« Valider »");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("status")).toContainText("Pronostic enregistré");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger, "le focus revient sur le match").toBeFocused();

    await page.goto("/pronostics");
    const table = page
      .getByRole("region", { name: "Mes choix" })
      .getByRole("table", { name: new RegExp(`E2E parcours ${run}`) });
    await expect(table.getByRole("row").filter({ hasText: /E2E Joueur/ })).toContainText(
      "Modifiable",
    );
  });

  test("l'administrateur saisit le résultat : le pronostic est résolu", async ({
    page,
    context,
  }) => {
    const [mine] = await myPredictions();
    expect(mine, "pronostic du test précédent").toBeDefined();
    const { teams } = await api<{ teams: { id: string; name: string }[] }>(
      "admin",
      "GET",
      `/tournaments/${tournamentId}/teams`,
    );
    const [first, second] = mine!.participantIds.map(
      (id) => teams.find((t) => t.id === id)?.name ?? "",
    ) as [string, string];

    await signInAs(context, "admin");
    await page.goto(`/admin/tournois/${tournamentId}`);
    const card = page.getByRole("article").filter({ hasText: `${first} contre ${second}` });
    await card.getByLabel(first, { exact: true }).fill("2");
    await card.getByLabel(second, { exact: true }).fill("0");
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    await expect(card.getByText(/résultat enregistré au journal d'audit/i)).toBeVisible();
    await expectNoAxeViolation(page, "carte de match après saisie");

    // Résolution par l'API (éventuellement en tâche de fond) : les points apparaissent
    await expect
      .poll(
        async () => {
          const list = await myPredictions();
          return list.find((p) => p.matchId === mine!.matchId)?.points ?? null;
        },
        { timeout: 20_000 },
      )
      .not.toBeNull();
  });
});

test.describe("groupes d'amis", () => {
  test("créer un groupe, le rejoindre par son code, voir son classement", async ({ browser }) => {
    const owner = await browser.newContext();
    await signInAs(owner, FAN.key);
    const page = await owner.newPage();
    await page.goto("/groupes");
    await page.getByRole("button", { name: "Créer un groupe" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Créer un groupe" });
    await dialog.getByLabel("Nom du groupe").fill(`E2E amis ${run}`);
    await dialog.getByRole("button", { name: "Créer le groupe" }).click();
    const done = page.getByRole("dialog", { name: "Groupe créé" });
    await expect(done.getByRole("status").first()).toContainText(`E2E amis ${run}`);
    const code = (await done.locator(".font-mono").first().textContent())?.trim() ?? "";
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await owner.close();

    const guest = await browser.newContext();
    await signInAs(guest, PLAYERS[0]!.key);
    const other = await guest.newPage();
    await other.goto(`/groupes?code=${encodeURIComponent(code)}`);
    await expect(other.getByLabel("Code ou lien")).toHaveValue(code);
    await other.getByRole("button", { name: "Rejoindre", exact: true }).click();
    await expect(other).toHaveURL(/\/groupes\/[^/?]+$/);
    await expect(other.getByRole("heading", { level: 1, name: `E2E amis ${run}` })).toBeVisible();
    await expect(other.getByRole("heading", { name: "Classement du groupe" })).toBeVisible();
    await expect(other.getByText(FAN.displayName)).toBeVisible();
    await guest.close();
  });
});

test.describe("back-office : écritures", () => {
  test("ajouter un jeu", async ({ page, context }) => {
    await signInAs(context, "admin");
    await page.goto("/admin/jeux");
    await page.getByLabel("Nom du jeu").fill(`E2E Jeu ${run}`);
    await page.getByRole("button", { name: "Créer le jeu" }).click();
    await expect(page.getByText(`E2E Jeu ${run}`).first()).toBeVisible();
  });

  test("publier une question Pick'em oui/non", async ({ page, context }) => {
    await signInAs(context, "admin");
    await page.goto(`/admin/pronostics?tournoi=${tournamentId}`);
    await page.getByRole("radio", { name: /^Oui \/ non/ }).click();
    await page.getByRole("button", { name: "Publier la question" }).click();
    await expect(page.getByText("Question publiée")).toBeVisible();
  });

  test("créer un poste et planifier un match", async ({ page, context }) => {
    await signInAs(context, "admin");
    await page.goto(`/admin/tournois/${tournamentId}`);
    await page.getByLabel("Nouveau poste, table ou terrain").fill("Table E2E");
    await page.getByRole("button", { name: "Ajouter le poste" }).click();
    await expect(page.getByText("Poste « Table E2E » créé.").first()).toBeVisible();
    const card = page.getByRole("article").filter({ hasText: " contre " }).last();
    await card.getByLabel("Poste").selectOption({ label: "Table E2E" });
    await card.getByLabel("Durée (min)").fill("45");
    await card.getByRole("button", { name: /^Planifier/ }).click();
    await expect(card.getByText("Match planifié.")).toBeVisible();
    // Relu depuis l'API après rechargement
    await page.reload();
    await expect(card.getByLabel("Durée (min)")).toHaveValue("45");
    await expect(card.getByLabel("Poste").locator("option:checked")).toHaveText("Table E2E");
  });
});
