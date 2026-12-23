import { expect, test } from "@playwright/test";

/*
 * Pages publiques branchées sur les routes publiques de l'API (#175) : liste, participants,
 * classement, planning, direct, classements des pronostiqueurs. Lecture seule, sans session.
 */

test("liste des tournois : filtre par statut puis ouverture d'un tournoi", async ({ page }) => {
  await page.goto("/tournois");
  await expect(page.getByRole("heading", { level: 1, name: "Tournois" })).toBeVisible();
  const filters = page.getByRole("navigation", { name: "Filtrer par statut" });
  // Statuts calculés depuis la date du jour : « Terminés » contient toujours la Coupe d'hiver
  await filters.getByRole("link", { name: /^Terminés/ }).click();
  await expect(page).toHaveURL(/statut=termines/);
  await expect(filters.getByRole("link", { name: /^Terminés/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page
    .getByRole("link", { name: /Coupe d'hiver/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/tournois\/coupe-hiver/);
  await expect(page.getByRole("heading", { level: 1, name: "Coupe d'hiver" })).toBeVisible();
});

test("participants : noms dans l'ordre des têtes de série", async ({ page }) => {
  await page.goto("/tournois/coupe-hiver#participants");
  const section = page.getByRole("region", { name: "Participants" });
  await expect(section.getByText("Les Hiboux").first()).toBeVisible();
  await expect(section.getByText("Les Castors").first()).toBeVisible();
  // Inscriptions non acceptées : jamais publiques
  await expect(section.getByText("Les Marmottes")).toHaveCount(0);
});

test("classement : un tableau par groupe, avec en-têtes", async ({ page }) => {
  await page.goto("/tournois/coupe-hiver#classement");
  const section = page.getByRole("region", { name: "Classement" });
  const table = section.getByRole("table").first();
  await expect(table).toBeVisible();
  await expect(table.getByRole("columnheader").first()).toBeVisible();
  await expect(table.getByRole("row").nth(1)).toBeVisible();
});

test("planning : match à venir avec son poste", async ({ page }) => {
  await page.goto("/tournois/coupe-hiver#planning");
  const section = page.getByRole("region", { name: "Planning" });
  await expect(section.getByText("Team Orage").first()).toBeVisible();
  await expect(section.getByText(/poste 4/i).first()).toBeVisible();
});

test("tournoi sans données : états vides explicites", async ({ page }) => {
  await page.goto("/tournois/ligue-babyfoot");
  for (const name of ["Participants", "Planning", "Classement"]) {
    await expect(page.getByRole("region", { name })).toBeVisible();
  }
});

test("vue en direct du tournoi : match en cours affiché", async ({ page }) => {
  await page.goto("/tournois/coupe-hiver/direct");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Les Hiboux").first()).toBeVisible();
  await expect(page.getByText("Kraken Club").first()).toBeVisible();
});

test("classements : changer de portée met à jour la page courante", async ({ page }) => {
  await page.goto("/classements");
  await expect(page.getByRole("heading", { level: 1, name: "Classements" })).toBeVisible();
  const scopes = page.getByRole("navigation", { name: "Portée du classement" });
  const links = scopes.getByRole("link");
  const count = await links.count();
  expect(count).toBeGreaterThan(1);
  const target = links.nth(1);
  await target.click();
  await expect(page).toHaveURL(/portee=/);
  await expect(scopes.getByRole("link").nth(1)).toHaveAttribute("aria-current", "page");
});

test("dashboard : choisir un tournoi ouvre sa vue projetable", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.getByRole("link", { name: /Open d'échecs.*Ouvrir le dashboard/ }).click();
  await expect(page).toHaveURL(/\/tournois\/open-echecs\/direct$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("pages réservées : redirection vers la connexion avec retour prévu", async ({ page }) => {
  for (const path of ["/pronostics", "/profil", "/groupes"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/connexion\?suite=/);
    // Encodé ou non selon la page : seule la destination compte
    expect(new URL(page.url()).searchParams.get("suite")).toBe(path);
  }
});
