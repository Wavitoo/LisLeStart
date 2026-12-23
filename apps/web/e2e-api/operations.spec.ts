import { expect, test, type Page } from "@playwright/test";
import { toApiTournament } from "../lib/api/tournament-payload";
import { defaultTournamentValues, toCreateTournamentInput } from "../lib/tournament-form/values";
import { api, PLAYER_4, PLAYERS, signInAs } from "./sessions";

/*
 * Opérations du back-office sur la VRAIE API (API_MOCK=false) : seeding, check-in et remplacement
 * des absents, import CSV (aperçu, validation, annulation), litige tranché, start.gg sans jeton.
 */

const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 16);
const ENTRANTS = [...PLAYERS, PLAYER_4];
const [P1, P2, P3, P4] = ENTRANTS.map((p) => p.displayName) as [string, string, string, string];
const run = Date.now();

/** Valeur d'un champ datetime-local en heure de Paris. */
function parisInput(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

async function tournament(label: string): Promise<{ id: string; stageId: string }> {
  const [game] = await api<{ id: string }[]>("admin", "GET", "/games");
  if (!game)
    throw new Error("Aucun jeu en base : lance le seed (pnpm --filter @lislestart/api db:seed).");
  const payload = toApiTournament(
    toCreateTournamentInput({
      ...defaultTournamentValues(),
      name: `E2E ${label} ${run}`,
      gameId: game.id,
      startsAt: day(3),
      endsAt: day(4),
      capacity: 8,
      checkIn: false,
    }),
  );
  const created = await api<{ id: string; stages: { id: string }[] }>(
    "admin",
    "POST",
    "/tournaments",
    payload.body,
  );
  await api("admin", "PUT", `/tournaments/${created.id}/registration-settings`, { mode: "open" });
  for (const p of ENTRANTS) {
    await api(p.key, "POST", `/tournaments/${created.id}/registrations`, { answers: {} });
  }
  return { id: created.id, stageId: created.stages[0]!.id };
}

/** Navigation puis hydratation (première compilation en dev) avant toute interaction. */
async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

const row = (page: Page, name: string) => page.getByRole("row").filter({ hasText: name });

test.describe.configure({ mode: "serial" });

test.describe("seeding, check-in et import", () => {
  let t = { id: "", stageId: "" };
  test.beforeAll(async () => {
    t = await tournament("opérations");
  });

  test("seeding manuel au clavier, gardé après rechargement", async ({ page, context }) => {
    await signInAs(context, "admin");
    await open(page, `/admin/tournois/${t.id}`);
    const seeding = page.getByRole("region", { name: "Seeding" });
    await seeding.getByRole("radio", { name: /^Manuel/ }).check();
    const first = seeding.getByRole("button", { name: /^Descendre / }).first();
    const name = ((await first.textContent()) ?? "").replace("Descendre", "").trim();
    await first.press("Enter");
    await expect(page.getByText(`${name} : tête de série 2 sur 4.`)).toBeAttached();
    await seeding.getByRole("button", { name: "Enregistrer le seeding" }).click();
    await expect(seeding.getByText("Seeding enregistré.")).toBeVisible();

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(seeding.getByRole("radio", { name: /^Manuel/ })).toBeChecked();
    await expect(seeding.getByRole("button", { name: /^Descendre / }).nth(1)).toHaveAccessibleName(
      `Descendre ${name}`,
    );
  });

  test("check-in : plage ouverte, un présent, puis absents marqués à la fermeture", async ({
    page,
    context,
  }) => {
    await signInAs(context, "admin");
    await open(page, `/admin/tournois/${t.id}`);
    const now = Date.now();
    await page.getByRole("checkbox", { name: "Check-in activé" }).check();
    await page.getByLabel("Ouverture").fill(parisInput(new Date(now - 10 * 60_000)));
    await page.getByLabel("Fermeture").fill(parisInput(new Date(now + 60 * 60_000)));
    await page.getByRole("button", { name: "Enregistrer la plage" }).click();
    await expect(page.getByText("Check-in enregistré.").first()).toBeVisible();

    await api(PLAYERS[0]!.key, "POST", `/tournaments/${t.id}/check-in`);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(row(page, P1)).toContainText("Présent");
    await expect(row(page, P2)).toContainText("En attente");

    // Fermeture ramenée à dans 30 s (l'API refuse une date passée), puis traitement des absents
    const closesAt = Date.now() + 30_000;
    await api("admin", "PUT", `/tournaments/${t.id}/check-in-settings`, {
      opensAt: new Date(now - 20 * 60_000).toISOString(),
      closesAt: new Date(closesAt).toISOString(),
    });
    await page.waitForTimeout(closesAt - Date.now() + 2_000);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page
      .getByRole("button", { name: "Remplacer les absents par la liste d'attente" })
      .click();
    await expect(page.getByText("Absents remplacés.").first()).toBeVisible();
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(row(page, P1)).toContainText("Présent");
    for (const name of [P2, P3, P4]) await expect(row(page, name)).not.toContainText("En attente");
  });

  test("import CSV de participants : aperçu, validation puis annulation", async ({
    page,
    context,
  }) => {
    await signInAs(context, "admin");
    await open(page, `/admin/tournois/${t.id}`);
    const team = `E2E Importée ${run}`;
    await page.getByRole("radio", { name: "Participants" }).check();
    await page.getByLabel("Ou colle le contenu").fill(`name,seed,checked_in\n${team},5,true\n`);
    await page.getByRole("button", { name: "Vérifier le fichier" }).click();
    const preview = page.getByRole("region", { name: /^Aperçu/ });
    await expect(preview.getByRole("row").filter({ hasText: team })).toBeVisible();
    await page.getByRole("button", { name: /^Valider l'import/ }).click();
    await expect(
      page.getByText("Import validé : même recalcul qu'une saisie.").first(),
    ).toBeVisible();

    // L'équipe importée (présente au check-in) entre dans le seeding, comme dans la génération
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("region", { name: "Seeding" })).toContainText(team);
    await page.getByRole("button", { name: /^Annuler l'import du/ }).click();
    await expect(page.getByText("Import annulé.").first()).toBeVisible();
  });

  test("import CSV invalide : erreur par ligne, rien n'est appliqué", async ({ page, context }) => {
    await signInAs(context, "admin");
    await open(page, `/admin/tournois/${t.id}`);
    await page.getByRole("radio", { name: "Participants" }).check();
    // Tête de série au-delà des 8 places : erreur sur la ligne, rien n'est appliqué
    await page.getByLabel("Ou colle le contenu").fill("name,seed\nE2E Trop loin,9\n");
    await page.getByRole("button", { name: "Vérifier le fichier" }).click();
    const preview = page.getByRole("region", { name: /^Aperçu : 0 ligne valide, 1 erreur/ });
    await expect(preview.getByRole("row").filter({ hasText: "E2E Trop loin" })).toContainText(
      "au plus 8",
    );
    await expect(preview.getByText("rien n'a été appliqué", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Valider l'import/ })).toHaveCount(0);
  });
});

test.describe("litige", () => {
  test("un score contesté devient un litige, l'administrateur le tranche", async ({
    page,
    context,
  }) => {
    const t = await tournament("litige");
    await api("admin", "POST", `/stages/${t.stageId}/matches/generate`, {});
    const { matches } = await api<{
      matches: { id: string; round: number; slots: { participantId: string | null }[] }[];
    }>("admin", "GET", `/stages/${t.stageId}/matches`);
    const match = matches.find((m) => m.round === 1 && m.slots.every((s) => s.participantId))!;
    const { teams } = await api<{
      teams: { id: string; name: string; members: { userId: string }[] }[];
    }>("admin", "GET", `/tournaments/${t.id}/teams`);
    const [a, b] = match.slots.map((s) => teams.find((x) => x.id === s.participantId)!);
    const keyOf = (name: string) => ENTRANTS.find((p) => p.displayName === name)!.key;

    await api("admin", "POST", `/matches/${match.id}/start`);
    const win = { scores: [1, 0] };
    await api(keyOf(a!.name), "PUT", `/matches/${match.id}/result-declaration`, {
      games: [win, win],
    });
    await api(keyOf(b!.name), "POST", `/matches/${match.id}/result-declaration/contest`, {
      statement: "Le score déclaré est faux.",
    });

    await signInAs(context, "admin");
    await open(page, "/admin/litiges");
    const form = page
      .locator("form")
      .filter({ has: page.getByLabel(a!.name, { exact: true }) })
      .filter({ has: page.getByLabel(b!.name, { exact: true }) })
      .first();
    await form.getByLabel(a!.name, { exact: true }).fill("0");
    await form.getByLabel(b!.name, { exact: true }).fill("2");
    await form.getByLabel("Motif de la décision").fill("Capture d'écran vérifiée par l'arbitre.");
    await form.getByRole("button", { name: /^Trancher/ }).click();
    await expect(page.getByText("Décision enregistrée, recalcul lancé.").first()).toBeVisible();

    // Décision de l'admin : 0-2, donc « b » gagne malgré la déclaration de « a »
    await expect
      .poll(
        async () =>
          (await api<{ winnerId: string | null }>("admin", "GET", `/matches/${match.id}`)).winnerId,
      )
      .toBe(b!.id);
  });
});

test.describe("start.gg", () => {
  test("sans jeton : la page l'explique, la recherche ne casse rien", async ({ page, context }) => {
    const [startgg] = await api<{ id: string; configured: boolean }[]>(
      "admin",
      "GET",
      "/connectors",
    );
    test.skip(
      startgg?.configured === true,
      "Jeton start.gg configuré : import réel non joué ici (quota et réseau externes).",
    );
    await signInAs(context, "admin");
    await open(page, "/admin/imports");
    const alert = page.getByRole("alert").filter({ hasText: "Connecteur start.gg non configuré" });
    await expect(alert).toBeVisible();
    await page.getByLabel("Nom du tournoi ou URL start.gg").fill("genesis");
    await page.getByRole("button", { name: "Rechercher" }).click();
    await expect(page).toHaveURL(/q=genesis/);
    await expect(alert).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Imports start.gg" })).toBeVisible();
  });
});
