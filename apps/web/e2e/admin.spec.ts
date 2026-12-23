import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { loginAsAdmin } from "./helpers";

/** Connexion puis navigation : l'aide de connexion ne gère pas les paramètres d'URL. */
async function openAsAdmin(page: Page, path: string) {
  await loginAsAdmin(page, "/admin");
  await page.goto(path);
}

/** Back-office connecté en administrateur, sur l'API simulée (état en mémoire du serveur Next). */

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const blocking = violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}) : ${v.help} — ${v.nodes.map((n) => n.target).join(", ")}`);
  expect(blocking, blocking.join("\n")).toEqual([]);
}

const PAGES: [string, string][] = [
  ["/admin", "Vue d'ensemble"],
  ["/admin/tournois", "Tournois"],
  ["/admin/tournois/coupe-hiver", "Coupe d'hiver"],
  ["/admin/tournois/sgg-open-des-remparts", "Open des Remparts"],
  ["/admin/jeux", "Jeux et statistiques"],
  ["/admin/pronostics?tournoi=coupe-hiver", "Pronostics et Pick'em"],
  ["/admin/litiges", "Litiges"],
  ["/admin/imports?q=lucioles", "Imports start.gg"],
  ["/admin/audit", "Journal d'audit"],
];

for (const [path, title] of PAGES) {
  test(`back-office accessible : ${path}`, async ({ page }) => {
    await openAsAdmin(page, path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expectNoSeriousViolations(page);
  });
}

test("journal d'audit filtré par action", async ({ page }) => {
  await openAsAdmin(page, "/admin/audit");
  await page.getByLabel("Action").selectOption("score.corrected");
  await page.getByRole("button", { name: "Filtrer" }).click();
  await expect(page).toHaveURL(/action=score.corrected/);
  const rows = page.getByRole("region", { name: /journal d'audit/ }).getByRole("row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("Score corrigé");
});

test("filtrer les tournois par source", async ({ page }) => {
  await openAsAdmin(page, "/admin/tournois");
  await page.getByLabel("Source").selectOption("startgg");
  await page.getByRole("button", { name: "Filtrer" }).click();
  await expect(page).toHaveURL(/source=startgg/);
  await expect(page.getByText("Lecture seule").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Dupliquer/ })).toHaveCount(0);
});

test("accepter une inscription en attente", async ({ page }) => {
  await openAsAdmin(page, "/admin/tournois/coupe-hiver");
  await page.getByRole("button", { name: "Accepter Les Marmottes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Les Marmottes" })).toContainText(
    "acceptée",
  );
});

test("l'import CSV montre l'aperçu de la plateforme avant d'appliquer", async ({ page }) => {
  await openAsAdmin(page, "/admin/tournois/coupe-hiver");
  const content = page.getByLabel("Ou colle le contenu");
  await content.fill("name,seed\nNouvelle équipe,40\n,41");
  await page.getByRole("button", { name: "Vérifier le fichier" }).click();
  await expect(page.getByText("1 erreur(s) dans le fichier").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Valider l'import/ })).toHaveCount(0);
  await content.fill("name,seed\nNouvelle équipe,40");
  await page.getByRole("button", { name: "Vérifier le fichier" }).click();
  await page.getByRole("button", { name: "Valider l'import (1 ligne)" }).click();
  await expect(page.getByText("Import validé : 1 ligne(s).")).toBeVisible();
});

test("publier une question Pick'em", async ({ page }) => {
  await openAsAdmin(page, "/admin/pronostics?tournoi=coupe-hiver");
  await page.getByRole("radio", { name: /Meilleur sur une statistique/ }).click();
  await expect(page.getByText("Quel joueur aura le plus de kills ?")).toBeVisible();
  await page.getByRole("button", { name: "Publier la question" }).click();
  await expect(page.getByText("Question publiée")).toBeVisible();
});

test("trancher un litige", async ({ page }) => {
  await openAsAdmin(page, "/admin/litiges");
  await page
    .getByLabel("Motif de la décision")
    .fill("Capture d'écran vérifiée : la manche 3 est valide.");
  await page.getByRole("button", { name: /^Trancher/ }).click();
  await expect(page.getByText(/recalculés/)).toBeVisible();
});

test("start.gg ne répond pas : message et cache", async ({ page }) => {
  await openAsAdmin(page, "/admin/imports?q=panne");
  await expect(page.getByRole("alert").filter({ hasText: "start.gg ne répond pas" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Consulter Open des Remparts" })).toBeVisible();
});
