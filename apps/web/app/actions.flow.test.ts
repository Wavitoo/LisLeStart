// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/lib/api/auth-api";
import { getAdminApi } from "@/lib/api/server";
import { cacheModule, jar, loginAs, RedirectError } from "@/test/next-server";
import * as admin from "./admin/actions";

vi.mock("next/headers", async () => (await import("@/test/next-server")).headersModule);
vi.mock("next/navigation", async () => (await import("@/test/next-server")).navigationModule);
vi.mock("next/cache", async () => (await import("@/test/next-server")).cacheModule);

/*
 * Actions serveur de bout en bout côté web : formulaire → contrôle → lib/api/server.ts → API
 * simulée (API_MOCK=true), avec la session lue dans le cookie. Complète actions.test.ts (API mockée).
 */

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields))
    for (const item of [value].flat()) data.append(key, item);
  return data;
};

beforeEach(async () => {
  await loginAs("admin");
  vi.clearAllMocks();
});

describe("back-office", () => {
  it("rôle vérifié avant tout appel ; succès suivi d'un rechargement de /admin", async () => {
    await loginAs("spectator");
    expect((await admin.createGame(null, form({ name: "Curling" }))).ok).toBe(false);
    expect(cacheModule.revalidatePath).not.toHaveBeenCalled();
    await loginAs("admin");
    expect((await admin.createGame(null, form({ name: "Curling" }))).message).toBe(
      "Jeu « Curling » créé.",
    );
    expect(cacheModule.revalidatePath).toHaveBeenCalledWith("/admin", "layout");
    expect((await admin.createGame(null, form({ name: " " }))).ok).toBe(false);
  });

  it("statistiques : clé, libellé, choix", async () => {
    const gameId = (await (await getAdminApi()).listGames())?.[0]?.id ?? "";
    const stat = {
      gameId,
      label: "Carte jouée",
      key: "carte",
      kind: "CHOICE",
      choices: "Dust\nNuke\n",
    };
    expect((await admin.addStatistic(null, form({ ...stat, label: "" }))).message).toMatch(
      /libellé/,
    );
    expect((await admin.addStatistic(null, form({ ...stat, key: "1x" }))).message).toMatch(/clé/);
    expect((await admin.addStatistic(null, form({ ...stat, choices: "Dust" }))).message).toMatch(
      /2 valeurs/,
    );
    expect((await admin.addStatistic(null, form(stat))).ok).toBe(true);
    expect(
      (await admin.addStatistic(null, form({ ...stat, key: "kills", kind: "NUMBER" }))).ok,
    ).toBe(true);
  });

  it("duplication : redirige vers la copie ; modèle nommé", async () => {
    await expect(
      admin.duplicateTournament(
        null,
        form({
          tournamentId: "grand-prix-kart",
          name: "GP 2",
          startsAt: "2027-02-01T10:00:00Z",
          endsAt: "2027-02-02T10:00:00Z",
        }),
      ),
    ).rejects.toThrow(/redirect:\/admin\/tournois\//);
    const refused = await admin.duplicateTournament(
      null,
      form({ tournamentId: "sgg-open-des-remparts", name: "X", startsAt: "a", endsAt: "b" }),
    );
    expect(refused.ok).toBe(false);
    expect(
      (await admin.saveTemplate(null, form({ tournamentId: "grand-prix-kart", name: "" }))).ok,
    ).toBe(false);
    expect(
      (await admin.saveTemplate(null, form({ tournamentId: "grand-prix-kart", name: "Kart" }))).ok,
    ).toBe(true);
  });

  it("inscriptions, check-in (désactivé, invalide, inversé, valide), absents", async () => {
    const t = { tournamentId: "coupe-hiver" };
    expect(
      (
        await admin.setRegistrationStatus(
          null,
          form({ ...t, registrationId: "reg-wait-1", status: "refused" }),
        )
      ).message,
    ).toMatch(/refusée/);
    expect((await admin.setCheckIn(null, form(t))).message).toBe("Check-in désactivé.");
    expect(
      (await admin.setCheckIn(null, form({ ...t, enabled: "on", opensAt: "", closesAt: "" }))).ok,
    ).toBe(false);
    expect(
      (
        await admin.setCheckIn(
          null,
          form({ ...t, enabled: "on", opensAt: "2027-01-23T10:00", closesAt: "2027-01-23T09:00" }),
        )
      ).message,
    ).toMatch(/doit suivre/);
    expect(
      (
        await admin.setCheckIn(
          null,
          form({ ...t, enabled: "on", opensAt: "2027-01-23T09:00", closesAt: "2027-01-23T10:00" }),
        )
      ).ok,
    ).toBe(true);
    expect((await admin.replaceAbsent(null, form(t))).message).toBe("Aucun absent à remplacer.");
  });

  it("planning : heure invalide, durée hors limites, poste et seeding", async () => {
    expect(
      (await admin.scheduleMatch(null, form({ matchId: "oe-q3", scheduledAt: "pas une date" })))
        .message,
    ).toMatch(/Heure invalide/);
    expect(
      (
        await admin.scheduleMatch(
          null,
          form({ matchId: "oe-q3", scheduledAt: "", durationMinutes: "900" }),
        )
      ).message,
    ).toMatch(/Durée invalide/);
    expect(
      (await admin.createStation(null, form({ tournamentId: "open-echecs", name: "Table 7" }))).ok,
    ).toBe(true);
    expect(
      (
        await admin.scheduleMatch(
          null,
          form({
            matchId: "oe-q3",
            scheduledAt: "2027-01-09T14:00",
            durationMinutes: "40",
            stationId: "station-table-7",
          }),
        )
      ).message,
    ).toMatch(/planning enregistré/);
    expect((await admin.setSeeding(null, form({ stageId: "oe-stage-1", mode: "auto" }))).ok).toBe(
      true,
    );
  });

  it("résultats : type manquant, score invalide, correction sans motif puis avec", async () => {
    const m = { matchId: "rs-3-1", tournamentId: "rondes-echecs", bestOf: "1" };
    expect((await admin.recordResult(null, form({ ...m, outcome: "" }))).message).toMatch(
      /type de saisie/,
    );
    expect(
      (await admin.recordResult(null, form({ ...m, outcome: "score", score: ["-1", "2"] }))).ok,
    ).toBe(false);
    expect((await admin.recordResult(null, form({ ...m, outcome: "forfeit" }))).message).toMatch(
      /participant/,
    );
    expect(
      (await admin.recordResult(null, form({ ...m, outcome: "score", score: ["1", "0"] }))).ok,
    ).toBe(true);
    expect(
      (
        await admin.recordResult(
          null,
          form({ ...m, outcome: "score", score: ["0", "1"], played: "true", reason: "" }),
        )
      ).message,
    ).toMatch(/motif de la correction/);
    expect(
      (
        await admin.recordResult(
          null,
          form({
            ...m,
            outcome: "score",
            score: ["0", "1"],
            played: "true",
            reason: "Erreur de saisie",
          }),
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await admin.recordResult(
          null,
          form({ ...m, matchId: "rs-3-2", outcome: "late", participantId: "x" }),
        )
      ).ok,
    ).toBe(true);
  });

  it("import : aperçu, validation, annulation du dernier, abandon", async () => {
    const t = { tournamentId: "ligue-babyfoot", kind: "participants" };
    const preview = await admin.previewImport(
      null,
      form({ ...t, content: "name\nAlpha\nBravo", fileName: "p.csv" }),
    );
    expect(preview).toMatchObject({ ok: true, batch: { rowCount: 2 } });
    expect((await admin.commitImport(null, form({ batchId: preview.batch?.id ?? "" }))).ok).toBe(
      true,
    );
    expect((await admin.undoImport(null, form({ importId: preview.batch?.id ?? "" }))).ok).toBe(
      true,
    );
    const second = await admin.previewImport(null, form({ ...t, content: "name\nCharlie" }));
    expect((await admin.cancelImport(null, form({ batchId: second.batch?.id ?? "" }))).ok).toBe(
      true,
    );
  });

  it("réglages des pronostics : limites et mode obligatoire", async () => {
    const s = {
      stageId: "rs-stage-1",
      stageName: "Rondes suisses",
      format: "swiss",
      points: "10",
      exactScoreBonus: "5",
      matchMode: "on",
    };
    expect((await admin.savePredictionSettings(null, form({ ...s, points: "0" }))).message).toMatch(
      /entre 1 et 100/,
    );
    expect(
      (await admin.savePredictionSettings(null, form({ ...s, exactScoreBonus: "-1" }))).message,
    ).toMatch(/Bonus/);
    expect(
      (await admin.savePredictionSettings(null, form({ ...s, matchMode: "" }))).message,
    ).toMatch(/au moins un mode/);
    expect(
      (
        await admin.savePredictionSettings(
          null,
          form({ ...s, risingPoints: "on", bracketMode: "on" }),
        )
      ).ok,
    ).toBe(true);
  });

  it("Pick'em : points, sujet, clôture, publication et annulation", async () => {
    const q = {
      tournamentId: "coupe-hiver",
      template: "yes_no",
      title: "Prolongation ?",
      subject: "overtime",
      points: "20",
    };
    expect((await admin.createPickem(null, form({ ...q, points: "5" }))).message).toMatch(
      /entre 10 et 50/,
    );
    expect((await admin.createPickem(null, form({ ...q, subject: "" }))).message).toMatch(/sujet/);
    expect(
      (await admin.createPickem(null, form({ ...q, closesAt: "n'importe quoi" }))).message,
    ).toMatch(/Clôture/);
    expect(
      (await admin.createPickem(null, form({ ...q, closesAt: "2027-01-23T18:00", publish: "1" })))
        .message,
    ).toMatch(/publiée/);
    expect((await admin.createPickem(null, form(q))).message).toMatch(/brouillon/);
    expect((await admin.cancelPickem(null, form({ questionId: "q2", reason: "court" }))).ok).toBe(
      false,
    );
    expect(
      (
        await admin.cancelPickem(
          null,
          form({ questionId: "q2", reason: "Statistique non relevée" }),
        )
      ).ok,
    ).toBe(true);
  });

  it("litige : score et motif obligatoires, puis décision", async () => {
    const d = { disputeId: "d1", bestOf: "3" };
    expect(
      (await admin.decideDispute(null, form({ ...d, comment: "Motif assez long" }))).message,
    ).toMatch(/score retenu/);
    expect(
      (await admin.decideDispute(null, form({ ...d, score: ["2", "1"], comment: "court" })))
        .message,
    ).toMatch(/Motive/);
    expect(
      (
        await admin.decideDispute(
          null,
          form({ ...d, score: ["2", "1"], comment: "Capture d'écran vérifiée" }),
        )
      ).ok,
    ).toBe(true);
  });

  it("start.gg : import puis synchronisation", async () => {
    expect((await admin.importStartgg(null, form({ slug: "tournoi-du-phare" }))).ok).toBe(true);
    expect((await admin.syncStartgg(null, form({ tournamentId: "sgg-tournoi-du-phare" }))).ok).toBe(
      true,
    );
  });

  it("création de tournoi : réservée aux administrateurs", async () => {
    const { createTournament } = await import("./admin/tournois/nouveau/actions");
    const input = { name: "Tournoi test" } as Parameters<typeof createTournament>[0];
    expect(await createTournament(input)).toMatchObject({ ok: true });
    await loginAs("spectator");
    expect(await createTournament(input)).toMatchObject({ ok: false });
  }, 10_000);
});

describe("espace public et connecté", () => {
  it("connexion : formulaire invalide, mauvais mot de passe, puis session et redirection", async () => {
    await loginAs(null);
    const { login, register, logout } = await import("@/lib/auth/actions");
    expect((await login({ email: "pas-un-email", password: "" }, "/")).ok).toBe(false);
    expect(
      (await login({ email: "admin@seedline.test", password: "mauvais-mot-de-passe" }, "/")).ok,
    ).toBe(false);
    const { MOCK_SPECTATOR_CREDENTIALS } = await import("@/lib/api/auth-api");
    await expect(login(MOCK_SPECTATOR_CREDENTIALS, "/profil")).rejects.toThrow(
      new RedirectError("/profil"),
    );
    expect(jar.get(SESSION_COOKIE)).toBeTruthy();

    await expect(logout()).rejects.toThrow(new RedirectError("/"));
    expect(jar.has(SESSION_COOKIE)).toBe(false);
    await expect(logout()).rejects.toThrow(RedirectError);

    const account = {
      displayName: "Nouvelle",
      email: `n-${Date.now()}@exemple.test`,
      password: "un-mot-de-passe-long",
      passwordConfirm: "un-mot-de-passe-long",
      role: "spectator" as const,
    };
    expect((await register({ ...account, email: "x" } as never, "/")).ok).toBe(false);
    await expect(register(account as never, "/groupes")).rejects.toThrow(RedirectError);
    await loginAs(null);
    expect(await register(account as never, "/")).toMatchObject({ ok: false, field: "email" });
  });

  it("pronostic d'un match et arbre, avec et sans session", async () => {
    const { predictMatch, saveBracketPrediction } = await import("./tournois/[id]/actions");
    const { mockTournamentData } = await import("@/lib/api/mock-tournaments");
    const bracket = mockTournamentData()["coupe-hiver"]?.bracket;
    const semi = bracket
      ?.flatMap((s) => s.rounds.flatMap((r) => r.matches))
      .find((m) => m.id === "ch-s2");
    const winnerId = semi?.slots[0]?.participantId ?? "";

    await loginAs(null);
    expect((await predictMatch("coupe-hiver", "ch-s2", { winnerId, score: null })).ok).toBe(false);
    await loginAs("spectator");
    expect((await predictMatch("coupe-hiver", "ch-s2", { winnerId, score: [2, 1] })).ok).toBe(true);
    expect(cacheModule.revalidatePath).toHaveBeenCalledWith("/pronostics");
    expect((await predictMatch("coupe-hiver", "ch-q1", { winnerId, score: null })).ok).toBe(false);
    expect((await saveBracketPrediction("coupe-hiver", "ch-stage-2", [])).ok).toBe(true);
    await loginAs(null);
    expect((await saveBracketPrediction("coupe-hiver", "ch-stage-2", [])).ok).toBe(false);
  });

  it("titre du profil, groupes, préférences", async () => {
    await loginAs("spectator");
    const { chooseTitle } = await import("./profil/actions");
    expect(await chooseTitle({ status: "idle" }, new FormData())).toMatchObject({
      status: "error",
    });
    expect(await chooseTitle({ status: "idle" }, form({ badgeId: "" }))).toEqual({
      status: "saved",
    });
    expect(await chooseTitle({ status: "idle" }, form({ badgeId: "badge-inconnu" }))).toMatchObject(
      { status: "error" },
    );

    const { createGroup, joinGroup } = await import("./groupes/actions");
    expect((await createGroup("Les testeurs")).ok).toBe(true);
    expect((await joinGroup("BABY-F7MD")).ok).toBe(true);
    expect((await joinGroup("ZZZZ-ZZZZ")).ok).toBe(false);

    const { savePrefs } = await import("./parametres/actions");
    await expect(savePrefs(form({ theme: "light" }))).rejects.toThrow(
      new RedirectError("/parametres?enregistre=1"),
    );
    expect(jar.get("seedline-prefs")).toContain("light");
    jar.delete("seedline-prefs");
  });
});
