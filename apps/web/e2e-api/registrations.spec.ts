import { expect, test, type Page } from "@playwright/test";
import { toApiTournament } from "../lib/api/tournament-payload";
import { defaultTournamentValues, toCreateTournamentInput } from "../lib/tournament-form/values";
import { api, PLAYERS, signInAs } from "./sessions";

/*
 * Back-office branché sur la vraie API : chaque bouton d'inscription passe par le serveur Next,
 * la route de l'API et la base. Régressions visées : corps vide refusé (« Body cannot be
 * empty »), « Accepter » sans effet depuis la liste d'attente, « Rouvrir » absent.
 */

const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 16);

async function tournamentWithPlayers(capacity: number): Promise<string> {
  const [game] = await api<{ id: string }[]>("admin", "GET", "/games");
  if (!game)
    throw new Error("Aucun jeu en base : lance le seed (pnpm --filter @lislestart/api db:seed).");
  const payload = toApiTournament(
    toCreateTournamentInput({
      ...defaultTournamentValues(),
      name: `E2E inscriptions ${Date.now()}`,
      gameId: game.id,
      startsAt: day(3),
      endsAt: day(4),
      capacity,
      registrationMode: "approval",
      checkIn: false,
    }),
  );
  const { id } = await api<{ id: string }>("admin", "POST", "/tournaments", payload.body);
  await api("admin", "PUT", `/tournaments/${id}/registration-settings`, payload.registration);
  for (const p of PLAYERS) {
    await api(p.key, "POST", `/tournaments/${id}/registrations`, { answers: {} });
  }
  return id;
}

const row = (page: Page, name: string) => page.getByRole("row").filter({ hasText: name });

async function click(page: Page, label: string, name: string) {
  await row(page, name)
    .getByRole("button", { name: `${label} ${name}` })
    .click();
}

const [P1, P2, P3] = PLAYERS.map((p) => p.displayName) as [string, string, string];

test("inscriptions sur validation : accepter, liste d'attente, rouvrir, refuser", async ({
  page,
  context,
}) => {
  const id = await tournamentWithPlayers(2);
  await signInAs(context, "admin");
  await page.goto(`/admin/tournois/${id}`);
  for (const name of [P1, P2, P3]) await expect(row(page, name)).toContainText("À valider");

  await click(page, "Accepter", P1);
  await expect(row(page, P1)).toContainText("Acceptée");

  // Une place libre : l'API refuse la liste d'attente et le message s'affiche
  await click(page, "Liste d'attente", P2);
  await expect(row(page, P2)).toContainText("Il reste des places libres");
  await expect(row(page, P2)).toContainText("À valider");

  await click(page, "Accepter", P2);
  await expect(row(page, P2)).toContainText("Acceptée");

  // Complet : liste d'attente acceptée, puis « Accepter » refusé faute de place
  await click(page, "Liste d'attente", P3);
  await expect(row(page, P3)).toContainText("Liste d'attente");
  await click(page, "Accepter", P3);
  await expect(row(page, P3)).toContainText("Aucune place libre");
  await expect(row(page, P3)).toContainText("Liste d'attente");

  await click(page, "Rouvrir", P3);
  await expect(row(page, P3)).toContainText("À valider");
  await click(page, "Refuser", P3);
  await expect(row(page, P3)).toContainText("Refusée");
  await click(page, "Rouvrir", P3);
  await expect(row(page, P3)).toContainText("À valider");

  // La base est d'accord avec l'écran
  const { items } = await api<{ items: { status: string }[] }>(
    "admin",
    "GET",
    `/tournaments/${id}/registrations`,
  );
  const statuses = items.map((r) => r.status).sort();
  expect(statuses).toEqual(["accepted", "accepted", "pending"]);
});

test("une place libérée par un retrait passe à la liste d'attente", async ({ page, context }) => {
  const id = await tournamentWithPlayers(2);
  await signInAs(context, "admin");
  await page.goto(`/admin/tournois/${id}`);
  await click(page, "Accepter", P1);
  await expect(row(page, P1)).toContainText("Acceptée");
  await click(page, "Accepter", P2);
  await expect(row(page, P2)).toContainText("Acceptée");
  // Complet : « Accepter » range le troisième en liste d'attente
  await click(page, "Accepter", P3);
  await expect(row(page, P3)).toContainText("Liste d'attente");

  await click(page, "Retirer", P1);
  await expect(row(page, P1)).toContainText("Refusée");
  await page.reload();
  await expect(row(page, P3)).toContainText("Acceptée");
});
