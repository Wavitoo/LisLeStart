import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { MOCK_SPECTATOR_CREDENTIALS } from "../lib/api/auth-api";
import { waitForForm } from "./helpers";

async function loginAsSpectator(page: Page, next: string) {
  await page.goto(`/connexion?suite=${encodeURIComponent(next)}`);
  await waitForForm(page);
  await page.getByLabel("Email").fill(MOCK_SPECTATOR_CREDENTIALS.email);
  await page.getByLabel("Mot de passe", { exact: true }).fill(MOCK_SPECTATOR_CREDENTIALS.password);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page).toHaveURL(new RegExp(`${next.replace("?", "\\?")}$`));
}

async function expectNoBlockingViolation(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const blocking = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking.map((v) => `${v.id} : ${v.help}`)).toEqual([]);
}

test("liste et classement d'un groupe, accessibles", async ({ page }) => {
  await loginAsSpectator(page, "/groupes");
  await expect(page.getByRole("link", { name: /LAN du jeudi/ })).toBeVisible();
  await expectNoBlockingViolation(page);

  await page.getByRole("button", { name: "Créer un groupe" }).first().click();
  await expect(page.getByRole("dialog", { name: "Créer un groupe" })).toBeVisible();
  await expectNoBlockingViolation(page);
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: /LAN du jeudi/ }).click();
  await expect(page.getByRole("heading", { name: "Classement du groupe" })).toBeVisible();
  await expect(page.getByText("Pacôme (moi)")).toBeVisible();
  await expectNoBlockingViolation(page);
});

test("un lien d'invitation ouvre « Rejoindre » rempli et mène au groupe", async ({ page }) => {
  await loginAsSpectator(page, "/groupes?code=baby-f7md");
  await expect(page.getByLabel("Code ou lien")).toHaveValue("baby-f7md");
  await page.getByRole("button", { name: "Rejoindre", exact: true }).click();
  await expect(page).toHaveURL(/\/groupes\/babyfoot$/);
  await expect(page.getByRole("heading", { level: 1, name: "Babyfoot du midi" })).toBeVisible();
});
