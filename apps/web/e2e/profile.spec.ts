import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { loginAsAdmin } from "./helpers";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("badges et titres : accessibles, titre choisi au clavier", async ({ page }) => {
  await loginAsAdmin(page, "/profil");
  await expect(page.getByRole("heading", { name: "Badges", exact: true })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(violations.map((v) => `${v.id} : ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);
  if (process.env.PROFILE_SCREENSHOT) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({ path: process.env.PROFILE_SCREENSHOT, fullPage: true });
  }

  const enFeu = page.getByRole("radio", { name: /En feu/ });
  await enFeu.focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Enregistrer le titre" }).click();
  await expect(page.getByRole("status")).toHaveText("Titre enregistré.");
  await expect(page.locator("p", { hasText: "Titre :" })).toHaveText("Titre :En feu");
});

test("profil : rang général, derniers pronostics et nouveaux badges", async ({ page }) => {
  await loginAsAdmin(page, "/profil");
  await expect(page.getByText("Rang général")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Derniers pronostics" })).toBeVisible();
  for (const badge of ["Œil de lynx", "Arbre parfait", "Rassembleur"]) {
    await expect(page.getByText(badge).first()).toBeVisible();
  }
});
