import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { loginAsSpectator } from "./helpers";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoViolation(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const blocking = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking.map((v) => `${v.id} : ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
}

test("pronostiquer un match au clavier seul, puis le retrouver dans Mes pronostics", async ({
  page,
}) => {
  await loginAsSpectator(page, "/tournois/coupe-hiver");

  // Le match ouvert est annoncé « à pronostiquer » ; Entrée ouvre sa fiche
  const semi = page.getByRole("button", { name: /^Demi-finale 2 :.*à pronostiquer$/ });
  await semi.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Mon pronostic" })).toBeVisible();

  // Tab jusqu'au choix du vainqueur, Espace coche, puis le score, puis Valider
  const winner = dialog.getByRole("radiogroup", { name: "Qui gagne ?" });
  await winner.getByRole("radio").first().focus();
  await page.keyboard.press("Space");
  await expect(winner.getByRole("radio", { name: "Team Orage" })).toBeChecked();
  await dialog.getByRole("radio", { name: "2-1" }).focus();
  await page.keyboard.press("Space");
  await dialog.getByRole("button", { name: "Valider mon prono" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("status")).toHaveText(
    "Pronostic enregistré : Team Orage gagne 2-1.",
  );
  await expectNoViolation(page);

  await page.goto("/pronostics");
  const mine = page.getByRole("region", { name: "Mes choix" });
  await expect(mine.getByRole("row", { name: /Demi-finale 2/ })).toContainText("Team Orage 2-1");
  await expect(mine.getByRole("row", { name: /Demi-finale 2/ })).toContainText("Modifiable");
  await expectNoViolation(page);
});

test("paramètres : thème clair et police dyslexie, gardés au rechargement", async ({ page }) => {
  await page.goto("/parametres");
  await page.getByRole("radio", { name: /^Clair/ }).check();
  await page.getByRole("radio", { name: /^Lisible pour la dyslexie/ }).check();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("status")).toHaveText("Paramètres enregistrés.");

  await page.goto("/tournois/coupe-hiver");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(html).toHaveAttribute("data-font", "dys");
  // Contrastes vérifiés aussi en thème clair
  await expectNoViolation(page);
});
