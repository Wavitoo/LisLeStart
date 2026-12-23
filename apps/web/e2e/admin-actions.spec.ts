import { expect, test, type Page } from "@playwright/test";
import { loginAsAdmin, loginAsSpectator } from "./helpers";

/*
 * Écritures du back-office branchées sur l'API (#175), jouées sur l'API simulée. L'état est partagé
 * par tout le serveur Next : chaque test agit sur un tournoi ou un match qu'aucun autre ne touche.
 */

async function openAsAdmin(page: Page, path: string) {
  await loginAsAdmin(page, "/admin");
  await page.goto(path);
}

/** Carte d'un match du back-office, repérée par ses participants. */
const matchCard = (page: Page, players: string) =>
  page.getByRole("article").filter({ hasText: players });

test.describe("planning et résultats", () => {
  test("créer un poste puis l'attribuer à un match", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/open-echecs");
    await page.getByLabel("Nouveau poste, table ou terrain").fill("Table 9");
    await page.getByRole("button", { name: "Ajouter le poste" }).click();
    await expect(page.getByText("Poste « Table 9 » créé.").first()).toBeVisible();

    const card = matchCard(page, "Pion Passé contre Cavalier 7");
    await card.getByLabel("Poste").selectOption({ label: "Table 9" });
    await card.getByLabel("Durée (min)").fill("50");
    await card.getByRole("button", { name: /^Planifier/ }).click();
    await expect(card.getByText("Quart 2 : planning enregistré.")).toBeVisible();

    await page.reload();
    await expect(card.getByLabel("Poste").locator("option:checked")).toHaveText("Table 9");
    await expect(card.getByLabel("Durée (min)")).toHaveValue("50");
  });

  test("durée hors limites : refus expliqué, rien n'est envoyé", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/open-echecs");
    const card = matchCard(page, "Dame Noire contre Tour de Garde");
    const duration = card.getByLabel("Durée (min)");
    await duration.fill("2");
    // Contrôle natif du navigateur (min=5) : le formulaire ne part pas
    await card.getByRole("button", { name: /^Planifier/ }).click();
    expect(
      await duration.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow),
    ).toBe(true);
    await expect(card.getByText("planning enregistré")).toHaveCount(0);
  });

  test("score saisi puis corrigé avec un motif", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/rondes-echecs");
    const card = matchCard(page, "Zugzwang contre Échec Perpétuel");
    await card.getByLabel("Zugzwang").fill("1");
    await card.getByLabel("Échec Perpétuel").fill("0");
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    await expect(card.getByText(/résultat enregistré au journal d'audit/)).toBeVisible();

    await page.reload();
    await expect(card.getByRole("button", { name: /^Corriger/ })).toBeVisible();
    await card.getByLabel("Zugzwang").fill("0");
    await card.getByLabel("Échec Perpétuel").fill("1");
    await card.getByLabel("Motif de la correction").fill("Feuille de match relue par l'arbitre");
    await card.getByRole("button", { name: /^Corriger/ }).click();
    await expect(card.getByText(/résultat enregistré au journal d'audit/)).toBeVisible();
  });

  test("égalité refusée : un vainqueur est obligatoire", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/rondes-echecs");
    const card = matchCard(page, "Mat du Berger contre Fianchetto");
    await card.getByLabel("Mat du Berger").fill("1");
    await card.getByLabel("Fianchetto").fill("1");
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    await expect(card.getByText(/un vainqueur est obligatoire/)).toBeVisible();
  });

  test("forfait d'un participant", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/rondes-echecs");
    const card = matchCard(page, "Gambit Dame contre Pat Royal");
    await card.getByLabel("Saisie").selectOption("forfeit");
    await card.getByLabel("Participant concerné").selectOption({ label: "Pat Royal" });
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    await expect(
      card.getByText("Forfait de « Pat Royal » enregistré au journal d'audit."),
    ).toBeVisible();
  });

  test("disqualification : motif obligatoire, politique choisie", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/rondes-echecs");
    const card = matchCard(page, "Petit Roque contre Défense Sicilienne");
    await card.getByLabel("Saisie").selectOption("disqualification");
    const reason = card.getByLabel("Motif de la disqualification");
    await expect(reason).toBeVisible();
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    expect(await reason.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(
      true,
    );

    await card.getByLabel("Participant concerné").selectOption({ label: "Petit Roque" });
    await reason.fill("Aide extérieure constatée par l'arbitre");
    await card.getByLabel("Matchs déjà joués").selectOption("void");
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    await expect(card.getByText(/Disqualification de « Petit Roque »/)).toBeVisible();
  });

  test("retard noté, le match continue", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/coupe-hiver");
    const card = matchCard(page, "Les Grizzlis contre Échec et Mat").filter({
      hasText: "Repêchage 2",
    });
    await card.getByLabel("Saisie").selectOption("late");
    await card.getByLabel("Participant concerné").selectOption({ label: "Échec et Mat" });
    await card.getByRole("button", { name: /^Enregistrer le résultat/ }).click();
    await expect(
      card.getByText("Retard de « Échec et Mat » noté au journal d'audit."),
    ).toBeVisible();
  });
});

test.describe("inscriptions, check-in et seeding", () => {
  test("refuser une inscription en liste d'attente", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/coupe-hiver");
    await page.getByRole("button", { name: "Refuser Vent du Nord" }).click();
    await expect(page.getByText("Inscription de « Vent du Nord » refusée.").first()).toBeVisible();
  });

  test("mettre une inscription à valider en liste d'attente", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/coupe-hiver");
    await page.getByRole("button", { name: "Liste d'attente Les Marmottes" }).click();
    await expect(
      page.getByText("Inscription de « Les Marmottes » mise en liste d'attente.").first(),
    ).toBeVisible();
  });

  test("seeding : une section par phase, qualifiés pas encore connus après la première", async ({
    page,
  }) => {
    await openAsAdmin(page, "/admin/tournois/coupe-hiver");
    const seeding = page.getByRole("region", { name: "Seeding" });
    await expect(seeding.getByRole("region", { name: "Poules" })).toBeVisible();
    await expect(
      seeding
        .getByRole("region", { name: "Phase finale" })
        .getByText("Les qualifiés de cette phase ne sont pas encore connus."),
    ).toBeVisible();
  });

  test("plage de check-in puis remplacement des absents", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/open-echecs");
    await page.getByLabel("Ouverture").fill("2027-01-23T09:00");
    await page.getByLabel("Fermeture").fill("2027-01-23T10:00");
    await page.getByRole("button", { name: "Enregistrer la plage" }).click();
    await expect(page.getByText("Plage de check-in enregistrée.").first()).toBeVisible();

    await page
      .getByRole("button", { name: "Remplacer les absents par la liste d'attente" })
      .click();
    await expect(page.getByText(/sans remplaçant/).first()).toBeVisible();
  });

  test("seeding manuel au clavier, puis automatique", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/rondes-echecs");
    await page.getByRole("button", { name: "Descendre Gambit Dame" }).press("Enter");
    await expect(page.getByText("Gambit Dame : tête de série 2 sur 8.")).toBeAttached();
    await page.getByRole("button", { name: "Enregistrer le seeding" }).click();
    // Message du formulaire (pas l'annonceur, plus rapide) : la transition et sa remise à zéro sont finies
    const seeding = page.getByRole("region", { name: "Seeding" });
    await expect(seeding.getByText("Seeding manuel enregistré.")).toBeVisible();

    await page.getByRole("radio", { name: /^Automatique/ }).check();
    await page.getByRole("button", { name: "Enregistrer le seeding" }).click();
    await expect(page.getByText("Seeding automatique appliqué.").first()).toBeVisible();
  });
});

test.describe("import CSV/JSON", () => {
  test("seeding : phase obligatoire, aperçu puis abandon", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/grand-prix-kart");
    await page.getByRole("radio", { name: "Seeding" }).check();
    await expect(page.getByLabel("Phase concernée")).toHaveValue("gp-stage-1");
    await page.getByLabel("Ou colle le contenu").fill("rank,team\n1,Turbo Lapin\n2,Dérapage");
    await page.getByRole("button", { name: "Vérifier le fichier" }).click();
    const preview = page.getByRole("region", { name: /^Aperçu/ });
    await expect(preview.getByRole("row")).toHaveCount(3);
    await preview.getByRole("button", { name: "Abandonner" }).click();
    await expect(page.getByText("Aperçu abandonné.").first()).toBeVisible();
  });

  test("résultats : correction possible sur demande, colonne manquante signalée", async ({
    page,
  }) => {
    await openAsAdmin(page, "/admin/tournois/grand-prix-kart");
    await page.getByRole("radio", { name: "Résultats" }).check();
    await expect(page.getByLabel(/Autoriser la correction/)).toBeVisible();
    await page.getByLabel("Ou colle le contenu").fill("round,winner\n1,Turbo Lapin");
    await page.getByRole("button", { name: "Vérifier le fichier" }).click();
    await expect(page.getByText(/Colonne « match » absente/)).toBeVisible();
    await expect(page.getByText("rien n'a été appliqué", { exact: false })).toBeVisible();
  });

  test("fichier choisi depuis le disque, validé puis annulé", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/ligue-babyfoot");
    await page.getByLabel("Fichier (.csv ou .json)").setInputFiles({
      name: "participants.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("name,seed\nExemple Alpha,1\nExemple Bravo,2\n"),
    });
    await expect(page.getByText("Fichier lu : participants.csv")).toBeVisible();
    await page.getByRole("button", { name: "Vérifier le fichier" }).click();
    await page.getByRole("button", { name: "Valider l'import (2 lignes)" }).click();
    await expect(page.getByText("Import validé : 2 ligne(s).").first()).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: /^Annuler l'import du/ }).click();
    await expect(page.getByText(/Import annulé/).first()).toBeVisible();
  });
});

test.describe("réglages et contenus", () => {
  test("mode et barème des pronostics d'une étape", async ({ page }) => {
    await openAsAdmin(page, "/admin/pronostics?tournoi=open-echecs");
    await expect(
      page.getByLabel("Points croissants dans l'arbre (+5 par tour)").first(),
    ).toBeVisible();
    await page.getByLabel("Points d'un bon vainqueur").first().fill("12");
    await page.getByRole("button", { name: /^Enregistrer les réglages de Tableau/ }).click();
    await expect(page.getByText("Réglages de « Tableau » enregistrés.").first()).toBeVisible();
  });

  test("barème hors limites : refus expliqué", async ({ page }) => {
    await openAsAdmin(page, "/admin/pronostics?tournoi=rondes-echecs");
    const points = page.getByLabel("Points d'un bon vainqueur").first();
    await points.evaluate((input: HTMLInputElement) => input.removeAttribute("max"));
    await points.fill("500");
    await page
      .getByRole("button", { name: /^Enregistrer les réglages/ })
      .first()
      .click();
    await expect(
      page.getByText("Points d'un bon vainqueur : entre 1 et 100.").first(),
    ).toBeVisible();
  });

  test("créer un jeu puis une statistique à choix", async ({ page }) => {
    await openAsAdmin(page, "/admin/jeux");
    await page.getByLabel("Nom du jeu").fill("Pétanque");
    await page.getByRole("button", { name: "Créer le jeu" }).click();
    await expect(page.getByText("Jeu « Pétanque » créé.").first()).toBeVisible();

    const game = page.getByRole("region", { name: "Pétanque" });
    await game.getByText("Ajouter une statistique").click();
    await game.getByLabel("Libellé").fill("Type de boule");
    await game.getByLabel("Clé technique").fill("boule");
    await game.getByLabel("Type").selectOption("CHOICE");
    await game.getByLabel("Valeurs possibles").fill("Acier\nBronze");
    await game.getByRole("button", { name: "Ajouter la statistique" }).click();
    await expect(page.getByText("Statistique « Type de boule » ajoutée.").first()).toBeVisible();
  });

  test("dupliquer un tournoi et l'enregistrer comme modèle", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/grand-prix-kart");
    await page.getByLabel("Nom du modèle").fill("Kart du samedi");
    await page.getByRole("button", { name: "Enregistrer comme modèle" }).click();
    await expect(page.getByText(/Modèle « Kart du samedi » enregistré/).first()).toBeVisible();

    await page.goto("/admin/tournois");
    await page.getByRole("button", { name: "Dupliquer Grand Prix de kart" }).click();
    await expect(page.getByText(/Grand Prix de kart \(copie\)/).first()).toBeVisible();
  });

  test("start.gg : quota de requêtes restant affiché", async ({ page }) => {
    await openAsAdmin(page, "/admin/imports");
    await expect(page.getByText("Requêtes", { exact: true })).toBeVisible();
    await expect(page.getByText(/restantes, remise à zéro à/)).toBeVisible();
  });

  test("start.gg : importer un tournoi trouvé, puis le synchroniser", async ({ page }) => {
    await openAsAdmin(page, "/admin/imports?q=phare");
    await page.getByRole("button", { name: "Importer Tournoi du Phare" }).click();
    await expect(
      page.getByText(/« Tournoi du Phare » importé en lecture seule/).first(),
    ).toBeVisible();

    await page.goto("/admin/imports");
    await page.getByRole("button", { name: "Synchroniser Tournoi du Phare" }).click();
    await expect(page.getByText("« Tournoi du Phare » synchronisé.").first()).toBeVisible();
  });
});

test.describe("droits", () => {
  test("tournoi importé : aucune écriture proposée", async ({ page }) => {
    await openAsAdmin(page, "/admin/tournois/sgg-coupe-des-lucioles");
    await expect(page.getByRole("heading", { level: 1, name: "Coupe des Lucioles" })).toBeVisible();
    await expect(page.getByText(/lecture seule/i).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Vérifier le fichier" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Planifier/ })).toHaveCount(0);
  });

  test("un spectateur n'accède pas au back-office", async ({ page }) => {
    await loginAsSpectator(page, "/profil");
    await page.goto("/admin/tournois/coupe-hiver");
    await expect(page.getByText(/Accès réservé/).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Vérifier le fichier" })).toHaveCount(0);
  });
});
