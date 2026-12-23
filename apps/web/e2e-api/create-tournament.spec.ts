import { expect, test } from "@playwright/test";
import { api, API_URL, PLAYER_PASSWORD, PLAYERS, signInAs } from "./sessions";

/*
 * Formulaire de création branché sur la vraie API : le tournoi et ses réglages (inscriptions sur
 * validation, check-in, champ personnalisé) doivent arriver en base. Régression visée : « Certains
 * champs sont invalides » à la publication.
 */

const at = (d: number) => {
  const date = new Date(Date.now() + d * 864e5);
  date.setHours(18, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T18:00`;
};

test("publier un tournoi : réglages enregistrés par l'API", async ({ page, context }) => {
  const name = `E2E création ${Date.now()}`;
  await signInAs(context, "admin");
  await page.goto("/admin/tournois/nouveau");
  // Première compilation de la page en dev : attendre l'hydratation avant de saisir
  await page.waitForLoadState("networkidle");

  await page.getByLabel("Nom du tournoi").fill(name);
  await page.locator("#field-gameId").click();
  await page.getByRole("option").first().click();
  await page.getByLabel("Début", { exact: true }).fill(at(5));
  await page.getByLabel("Fin", { exact: true }).fill(at(6));
  await page.getByRole("button", { name: "Continuer · Participants" }).click();
  await expect(page.getByRole("heading", { name: "Participants et inscriptions" })).toBeVisible();

  await page.getByLabel("Places").fill("8");
  await page.getByRole("switch", { name: "Inscriptions sur validation" }).click();
  // Check-in activé par défaut
  await expect(page.getByRole("switch", { name: "Check-in" })).toBeChecked();
  await page.getByRole("button", { name: "Ajouter un champ" }).click();
  await page.getByLabel("Nom du champ").fill("Pseudo Discord");
  await page.getByRole("button", { name: "Ajouter le champ" }).click();
  await page.getByRole("button", { name: "Continuer · Étapes" }).click();
  await page.getByRole("button", { name: "Publier le tournoi" }).click();

  const status = page.getByText(`Tournoi « ${name} » publié.`);
  await expect(status).toBeVisible();
  // Sans avertissement : les trois réglages ont été acceptés après la création
  await expect(status).toContainText("Les inscriptions s'ouvrent selon les réglages choisis.");

  const list = await api<{ id: string; name: string }[]>("admin", "GET", "/admin/tournaments");
  const created = list.find((t) => t.name === name);
  expect(created).toBeDefined();
  const id = created!.id;

  const fields = await api<{ key: string }[]>(
    "admin",
    "GET",
    `/tournaments/${id}/registration-fields`,
  );
  expect(fields.map((f) => f.key)).toEqual(["pseudo_discord"]);
  const checkIn = await api<{
    startsAt: string;
    window: { opensAt: string; closesAt: string } | null;
  }>("admin", "GET", `/tournaments/${id}/check-in`);
  // Check-in ouvert 30 min avant le début, fermé au début
  expect(checkIn.window?.closesAt).toBe(checkIn.startsAt);
  expect(Date.parse(checkIn.startsAt) - Date.parse(checkIn.window!.opensAt)).toBe(30 * 60_000);
  // Sur validation : une inscription reste « à valider »
  const registration = await api<{ status: string }>(
    "joueur1",
    "POST",
    `/tournaments/${id}/registrations`,
    {
      answers: { pseudo_discord: "e2e#0001" },
    },
  );
  expect(registration.status).toBe("pending");

  await page.goto(`/tournois/${id}`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});

test("se connecter puis se déconnecter (POST sans corps) : la session est fermée côté API", async ({
  page,
  context,
}) => {
  const player = PLAYERS[2]!;
  await page.goto("/connexion?suite=%2F");
  await expect(page.locator("form[data-hydrated]")).toBeVisible();
  await page.getByLabel("Email").fill(player.email);
  await page.getByLabel("Mot de passe", { exact: true }).fill(PLAYER_PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("button", { name: "Se déconnecter" })).toBeVisible();
  const sid = (await context.cookies()).find((c) => c.name === "sid")?.value;
  expect(sid).toBeTruthy();

  await page.getByRole("button", { name: "Se déconnecter" }).click();
  await expect(page.getByRole("button", { name: "Se déconnecter" })).toHaveCount(0);
  const me = await fetch(`${API_URL}/auth/me`, { headers: { cookie: `sid=${sid}` } });
  expect(me.status).toBe(401);
});
