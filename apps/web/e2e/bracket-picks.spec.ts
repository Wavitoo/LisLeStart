import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const group = (page: Page, name: string) => page.getByRole("radiogroup", { name, exact: true });
const radio = (page: Page, match: string, player: string) =>
  group(page, match).getByRole("radio", { name: player });
const announcement = (page: Page) => page.locator("form [aria-live='polite']");

/**
 * Flèche bas tenue jusqu'au déplacement du focus, comme une vraie frappe. Radix déplace le focus
 * dans un setTimeout et ne coche que si la flèche est encore enfoncée : avec press(), le keyup
 * arrive parfois avant sous charge et le bouton n'est pas coché.
 */
async function arrowDown(page: Page) {
  const before = await page.evaluateHandle(() => document.activeElement);
  await page.keyboard.down("ArrowDown");
  await page.waitForFunction((el) => document.activeElement !== el, before);
  await page.keyboard.up("ArrowDown");
}

/** Ouvre l'Open d'échecs et passe sur l'onglet « Pronostiquer » au clavier. */
async function openPicker(page: Page) {
  await page.goto("/tournois/open-echecs");
  const treeTab = page.getByRole("tab", { name: "Graphique" });
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  // Les touches pressées avant l'hydratation de React sont perdues : on rejoue jusqu'à ce que
  // l'onglet réagisse (sinon le test est instable en CI).
  await expect(async () => {
    await treeTab.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Pronostiquer" })).toHaveAttribute(
      "aria-selected",
      "true",
      { timeout: 1500 },
    );
  }).toPass({ timeout: 15_000 });
}

test.describe("Arbre de pronostics : clavier seul", () => {
  test("tout l'arbre se remplit sans souris, dans l'ordre des tours", async ({ page }) => {
    await openPicker(page);
    await expect(group(page, "Finale")).toHaveCount(0);

    // Quart 2 : premier arrêt du panneau ; la flèche déplace et coche
    await page.keyboard.press("Tab");
    await expect(radio(page, "Quart de finale 2", "Pion Passé")).toBeFocused();
    await arrowDown(page);
    await expect(radio(page, "Quart de finale 2", "Cavalier 7")).toBeChecked();
    await expect(announcement(page)).toHaveText(
      "Cavalier 7 choisi pour Quart de finale 2. 1 sur 5.",
    );

    // Anneau de focus visible : contour lime de 3 px
    const outline = await radio(page, "Quart de finale 2", "Cavalier 7").evaluate((el) => {
      const style = getComputedStyle(el);
      return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
    });
    expect(outline).toBe("solid 3px rgb(198, 244, 50)");

    // Quart 3 : Espace coche le bouton qui a le focus
    await page.keyboard.press("Tab");
    await expect(radio(page, "Quart de finale 3", "Dame Noire")).toBeFocused();
    await page.keyboard.press("Space");
    await expect(radio(page, "Quart de finale 3", "Dame Noire")).toBeChecked();

    // Demi-finales : remplies avec les vainqueurs choisis
    await page.keyboard.press("Tab");
    await expect(radio(page, "Demi-finale 1", "Fou du Roi")).toBeFocused();
    await arrowDown(page);
    await expect(radio(page, "Demi-finale 1", "Cavalier 7")).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(radio(page, "Demi-finale 2", "Dame Noire")).toBeFocused();
    await page.keyboard.press("Space");

    // Finale
    await page.keyboard.press("Tab");
    await expect(radio(page, "Finale", "Cavalier 7")).toBeFocused();
    await arrowDown(page);
    await expect(radio(page, "Finale", "Dame Noire")).toBeChecked();
    await expect(announcement(page)).toHaveText("Dame Noire choisi pour Finale. 5 sur 5.");
    await expect(page.getByText("5 sur 5 matchs pronostiqués")).toBeVisible();

    // Pas de piège : Tab sort de l'arbre vers le bouton de validation
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: /Valider mon arbre/ })).toBeFocused();
  });

  test("changer de vainqueur efface les tours suivants et l'annonce", async ({ page }) => {
    await openPicker(page);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space"); // Pion Passé en quart 2
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab"); // demi 1
    await arrowDown(page);
    await expect(radio(page, "Demi-finale 1", "Pion Passé")).toBeChecked();

    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab"); // retour en quart 2
    await expect(radio(page, "Quart de finale 2", "Pion Passé")).toBeFocused();
    await arrowDown(page);

    await expect(announcement(page)).toHaveText(
      "Cavalier 7 choisi pour Quart de finale 2. 1 pronostic suivant effacé. 1 sur 5.",
    );
    await expect(radio(page, "Demi-finale 1", "Cavalier 7")).not.toBeChecked();
    await expect(radio(page, "Demi-finale 1", "Fou du Roi")).not.toBeChecked();
  });

  test("aucune violation axe dans l'onglet Pronostiquer", async ({ page }) => {
    await openPicker(page);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await expect(radio(page, "Quart de finale 2", "Pion Passé")).toBeChecked();
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    const summary = violations.map(
      (v) => `${v.id} (${v.impact}) : ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    );
    expect(summary).toEqual([]);
  });
});
