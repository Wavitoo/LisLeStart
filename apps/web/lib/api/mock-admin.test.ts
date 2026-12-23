import { beforeEach, describe, expect, it } from "vitest";
import type { ImportFileInput } from "./admin-api";
import { createMockAdminApi } from "./admin-api";
import { createMockAdminStore } from "./mock-admin";

/*
 * Magasin simulé du back-office (API_MOCK=true, tests Playwright) : il doit se comporter comme
 * l'API sur les cas que le web affiche (introuvable, lecture seule, refus, effets visibles).
 */

let store: ReturnType<typeof createMockAdminStore>;
beforeEach(() => {
  store = createMockAdminStore();
});

const detail = async (id: string) => {
  const found = await store.tournament(id);
  if (!found) throw new Error(`tournoi ${id} absent`);
  return found;
};
const READ_ONLY = /lecture seule/;
const NOT_FOUND = /introuvable/;

describe("lectures", () => {
  it("vue d'ensemble, liste, détail, introuvable", async () => {
    expect(await store.overview()).toBeTruthy();
    const list = await store.listTournaments();
    expect(list?.map((t) => t.id)).toContain("sgg-open-des-remparts");
    expect((await detail("coupe-hiver")).stations.map((s) => s.name)).toContain("Scène");
    expect(await store.tournament("inconnu")).toBeNull();
    expect(await store.predictionSettings("inconnu")).toBeNull();
    expect(await store.pickem("inconnu")).toBeNull();
  });

  it("jeux : liste, création, doublon, statistique", async () => {
    const games = await store.listGames();
    expect(games?.length).toBeGreaterThan(0);
    expect((await store.createGame("Pétanque")).ok).toBe(true);
    expect((await store.createGame("pétanque")).ok).toBe(false);
    const gameId = games?.[0]?.id ?? "";
    expect(
      (
        await store.addStatistic(gameId, {
          key: "buts",
          label: "Buts",
          kind: "NUMBER",
          choices: [],
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await store.addStatistic(gameId, {
          key: "buts",
          label: "Buts",
          kind: "NUMBER",
          choices: [],
        })
      ).ok,
    ).toBe(false);
    expect(
      (await store.addStatistic("inconnu", { key: "x1", label: "X", kind: "NUMBER", choices: [] }))
        .message,
    ).toMatch(NOT_FOUND);
  });

  it("journal d'audit : filtres et pagination", async () => {
    const first = (await store.auditLog({})) ?? [];
    expect(first.length).toBeGreaterThan(1);
    const filtered = (await store.auditLog({ action: "score.corrected" })) ?? [];
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((e) => e.action === "score.corrected")).toBe(true);
    expect((await store.auditLog({ target: "pickem:q2" }))?.length).toBe(1);
    const next = (await store.auditLog({ cursor: first[0]?.id })) ?? [];
    expect(next[0]?.id).toBe(first[1]?.id);
  });
});

describe("tournoi : duplication, modèle, inscriptions, check-in", () => {
  it("duplique sans inscrits ni matchs ; refuse un importé ou un inconnu", async () => {
    const edition = {
      name: "Copie",
      startsAt: "2027-01-01T10:00:00Z",
      endsAt: "2027-01-02T10:00:00Z",
    };
    const copy = await store.duplicateTournament("coupe-hiver", edition);
    expect(copy).toMatchObject({ ok: true });
    expect((await detail(copy.id ?? "")).registrations).toEqual([]);
    expect((await store.duplicateTournament("sgg-open-des-remparts", edition)).message).toMatch(
      READ_ONLY,
    );
    expect((await store.duplicateTournament("inconnu", edition)).ok).toBe(false);
  });

  it("modèle enregistré ; tournoi inconnu refusé", async () => {
    expect((await store.saveTemplate("coupe-hiver", "Modèle")).ok).toBe(true);
    expect((await store.saveTemplate("inconnu", "Modèle")).ok).toBe(false);
  });

  it("statut d'inscription, check-in et remplacement des absents", async () => {
    expect(
      (await store.setRegistrationStatus("coupe-hiver", "reg-pending-1", "approved")).message,
    ).toMatch(/acceptée/);
    expect((await store.setRegistrationStatus("coupe-hiver", "inconnue", "approved")).ok).toBe(
      false,
    );
    expect((await store.setCheckIn("coupe-hiver", null)).message).toBe("Check-in désactivé.");
    expect(
      (
        await store.setCheckIn("coupe-hiver", {
          opensAt: "2027-01-01T09:00:00Z",
          closesAt: "2027-01-01T10:00:00Z",
        })
      ).message,
    ).toBe("Check-in enregistré.");
    expect((await store.setCheckIn("inconnu", null)).ok).toBe(false);

    // Coupe d'hiver : personne d'absent ; Open d'échecs : un absent, sans liste d'attente
    expect((await store.replaceAbsent("coupe-hiver")).message).toBe("Absents remplacés.");
    expect((await store.replaceAbsent("open-echecs")).message).toBe("Absents remplacés.");
    expect((await store.replaceAbsent("inconnu")).ok).toBe(false);
  });

  it("mêmes règles que l'API : places libres, liste d'attente pleine, réouverture", async () => {
    const set = (id: string, status: Parameters<typeof store.setRegistrationStatus>[2]) =>
      store.setRegistrationStatus("coupe-hiver", id, status);
    // Coupe d'hiver complète (16/16), check-in fermé : ni promotion ni contrôle des places
    expect((await set("reg-wait-1", "approved")).message).toMatch(/Aucune place libre/);
    await store.setCheckIn("coupe-hiver", null);
    expect((await set("reg-wait-1", "approved")).message).toMatch(/Aucune place libre/);
    await set("reg-team-1", "refused");
    await set("reg-team-2", "refused");
    // 2 places libres pour 1 en attente : on accepte au lieu de mettre en attente
    expect((await set("reg-pending-1", "waitlisted")).message).toMatch(/Il reste des places/);
    expect((await set("reg-wait-1", "approved")).ok).toBe(true);
    expect((await set("reg-wait-1", "pending")).message).toMatch(/Seule une inscription refusée/);
    expect((await set("reg-team-1", "pending")).ok).toBe(true);
  });

  it("remplacement : l'absent cède sa place et sa tête de série au premier en attente", async () => {
    await store.setRegistrationStatus("open-echecs", "reg-p-cavalier-7", "approved");
    // Check-in fermé : liste d'attente possible même avec une place libre (comme l'API)
    await store.setCheckIn("open-echecs", {
      opensAt: "2026-01-01T09:00:00Z",
      closesAt: "2026-01-01T10:00:00Z",
    });
    const before = await detail("open-echecs");
    const absent = before.registrations.find((r) => r.checkIn === "absent");
    expect(absent).toBeDefined();
    // Liste d'attente fabriquée : une inscription refusée remise en attente
    await store.setRegistrationStatus(
      "open-echecs",
      before.registrations[0]?.id ?? "",
      "waitlisted",
    );
    const result = await store.replaceAbsent("open-echecs");
    expect(result.message).toBe("Absents remplacés.");
  });
});

describe("seeding, postes, planning, résultats", () => {
  it("seeding manuel par équipe, automatique, liste périmée, phase inconnue", async () => {
    const teams = (await detail("rondes-echecs")).registrations.map((r) => r.teamId ?? "");
    expect((await store.setSeeding("rs-stage-1", "manual", [...teams].reverse())).message).toBe(
      "Seeding enregistré.",
    );
    expect(
      (await detail("rondes-echecs")).registrations.find((r) => r.teamId === teams.at(-1))?.seed,
    ).toBe(1);
    expect((await store.setSeeding("rs-stage-1", "auto", [])).message).toBe("Seeding enregistré.");
    expect((await store.setSeeding("rs-stage-1", "manual", teams.slice(1))).ok).toBe(false);
    expect((await store.setSeeding("inconnue", "auto", [])).message).toMatch(NOT_FOUND);
    // Phase suivante : automatique seulement tant que les qualifiés ne sont pas connus
    expect((await store.setSeeding("ch-stage-2", "manual", [])).ok).toBe(false);
    expect((await store.setSeeding("ch-stage-2", "auto", [])).ok).toBe(true);
    const { seeding } = await detail("coupe-hiver");
    expect(seeding.map((s) => s.mode)).toEqual(["manual", "auto"]);
    expect(seeding[0]?.entrants.length).toBeGreaterThan(0);
  });

  it("postes : création, doublon, tournoi inconnu ; planification avec un poste", async () => {
    expect((await store.createStation("open-echecs", "Table 9")).ok).toBe(true);
    expect((await store.createStation("open-echecs", "Table 9")).message).toMatch(/existe déjà/);
    expect((await store.createStation("inconnu", "X")).ok).toBe(false);
    const result = await store.scheduleMatch("oe-q2", {
      scheduledAt: "2027-01-09T10:00:00Z",
      estimatedDurationMinutes: 50,
      stationId: "station-table-9",
    });
    expect(result.ok).toBe(true);
    const match = (await detail("open-echecs")).matches.find((m) => m.id === "oe-q2");
    expect(match).toMatchObject({ station: "Table 9", durationMinutes: 50 });
    await store.scheduleMatch("oe-q2", {
      scheduledAt: null,
      estimatedDurationMinutes: null,
      stationId: null,
    });
    expect((await detail("open-echecs")).matches.find((m) => m.id === "oe-q2")?.station).toBeNull();
    expect(
      (
        await store.scheduleMatch("inconnu", {
          scheduledAt: null,
          estimatedDurationMinutes: null,
          stationId: null,
        })
      ).ok,
    ).toBe(false);
  });

  it("résultats : score, égalité refusée, forfait, retard, disqualification", async () => {
    const meta = { tournamentId: "rondes-echecs", bestOf: 1, correction: null };
    expect(
      (await store.recordResult("rs-3-1", { outcome: "score", scores: [1, 1] }, meta)).ok,
    ).toBe(false);
    expect((await store.recordResult("rs-3-1", { outcome: "score", scores: [1] }, meta)).ok).toBe(
      false,
    );
    expect(
      (await store.recordResult("rs-3-1", { outcome: "score", scores: [1, 0] }, meta)).ok,
    ).toBe(true);
    const played = (await detail("rondes-echecs")).matches.find((m) => m.id === "rs-3-1");
    expect(played?.status).toBe("done");
    const [a, b] = played?.slots.map((s) => s.participantId ?? "") ?? [];
    expect(played?.winnerId).toBe(a);

    expect(
      (await store.recordResult("rs-3-2", { outcome: "late", participantId: b ?? "" }, meta))
        .message,
    ).toMatch(/Retard/);
    const forfeit = await store.recordResult(
      "rs-3-3",
      { outcome: "forfeit", participantId: "x" },
      meta,
    );
    expect(forfeit.message).toMatch(/Forfait/);
    const dq = await store.recordResult(
      "rs-3-4",
      { outcome: "disqualification", participantId: "x", reason: "Triche", policy: "keep" },
      meta,
    );
    expect(dq.message).toMatch(/Disqualification/);
    expect(
      (await store.recordResult("inconnu", { outcome: "score", scores: [1, 0] }, meta)).ok,
    ).toBe(false);
  });

  it("tournoi importé : toute écriture refusée", async () => {
    const id = "sgg-open-des-remparts";
    await store.importStartgg("open-des-remparts");
    const input: ImportFileInput = {
      kind: "participants",
      stageId: null,
      allowCorrections: false,
      fileName: "p.csv",
      content: "name\nA",
    };
    expect((await store.previewImport(id, input)).message).toMatch(READ_ONLY);
    expect((await store.previewImport("inconnu", input)).ok).toBe(false);
  });
});

describe("import par aperçu", () => {
  const csv = (kind: ImportFileInput["kind"], content: string): ImportFileInput => ({
    kind,
    stageId: kind === "participants" ? null : "gp-stage-1",
    allowCorrections: false,
    fileName: `${kind}.csv`,
    content,
  });

  it("participants : aperçu, validation, annulation du dernier import seulement", async () => {
    const first = await store.previewImport(
      "ligue-babyfoot",
      csv("participants", "name,seed\nAlpha,1\nBravo,"),
    );
    expect(first).toMatchObject({ ok: true, batch: { rowCount: 2, canCommit: true } });
    expect((await store.commitImport(first.batch?.id ?? "", false)).message).toBe(
      "Import validé : même recalcul qu'une saisie.",
    );
    expect((await detail("ligue-babyfoot")).registrations.map((r) => [r.name, r.seed])).toEqual([
      ["Alpha", 1],
      ["Bravo", null],
    ]);
    // Un aperçu déjà validé ne se valide pas deux fois
    expect((await store.commitImport(first.batch?.id ?? "", false)).ok).toBe(false);

    const second = await store.previewImport(
      "ligue-babyfoot",
      csv("participants", "name\nCharlie"),
    );
    await store.commitImport(second.batch?.id ?? "", false);
    expect((await store.undoImport(first.batch?.id ?? "")).message).toMatch(/dernier import/);
    expect((await store.undoImport(second.batch?.id ?? "")).message).toMatch(/Import annulé/);
    expect((await detail("ligue-babyfoot")).registrations).toHaveLength(2);
  });

  it("ligne sans valeur, colonne absente, fichier vide : non validable", async () => {
    const missing = await store.previewImport(
      "grand-prix-kart",
      csv("participants", "name\nAlpha\n;"),
    );
    expect(missing).toMatchObject({ ok: false, batch: { errorCount: 1, canCommit: false } });
    expect(missing.batch?.rows?.[1]?.errors[0]?.code).toBe("required");
    const noColumn = await store.previewImport(
      "grand-prix-kart",
      csv("results", "round,winner\n1,A"),
    );
    expect(noColumn.batch?.issues[0]?.code).toBe("missing_column");
    expect(noColumn.batch?.rows).toEqual([]);
    const empty = await store.previewImport("grand-prix-kart", csv("seeding", "rank,team"));
    expect(empty.batch?.canCommit).toBe(false);
  });

  it("seeding et résultats : aperçu validable, abandon", async () => {
    const seeding = await store.previewImport(
      "grand-prix-kart",
      csv("seeding", "rank,team\n1,Turbo Lapin"),
    );
    expect(seeding.batch?.canCommit).toBe(true);
    expect((await store.cancelImport(seeding.batch?.id ?? "")).message).toBe("Aperçu abandonné.");
    expect((await store.cancelImport(seeding.batch?.id ?? "")).ok).toBe(false);
    const results = await store.previewImport(
      "grand-prix-kart",
      csv("results", "bracket,round,match\nwinners,1,1"),
    );
    expect((await store.commitImport(results.batch?.id ?? "", true)).ok).toBe(true);
    expect((await detail("grand-prix-kart")).imports[0]).toMatchObject({
      kind: "results",
      undoable: true,
    });
  });
});

describe("pronostics, Pick'em, litiges, start.gg", () => {
  it("réglages des pronostics : lecture par défaut, écriture, étape inconnue", async () => {
    // Écrire avant toute lecture : les réglages par défaut sont créés à la demande
    const saved = await store.savePredictionSettings({
      stageId: "oe-stage-1",
      stageName: "Tableau",
      format: "single_elimination",
      matchMode: true,
      bracketMode: false,
      points: 12,
      exactScoreBonus: 3,
      risingPoints: false,
    });
    expect(saved.message).toBe("Mode et barème des pronostics enregistrés.");
    expect((await store.predictionSettings("open-echecs"))?.[0]).toMatchObject({
      points: 12,
      bracketMode: false,
    });
    expect((await store.predictionSettings("coupe-hiver"))?.[1]).toMatchObject({
      bracketMode: true,
    });
    expect(
      (
        await store.savePredictionSettings({
          stageId: "inconnue",
          stageName: "X",
          format: "swiss",
          matchMode: true,
          bracketMode: false,
          points: 1,
          exactScoreBonus: 0,
          risingPoints: false,
        })
      ).ok,
    ).toBe(false);
  });

  it("Pick'em : publication, brouillon, annulation, inconnus", async () => {
    const base = {
      template: "yes_no" as const,
      title: "Y aura-t-il une prolongation ?",
      subject: "x",
      stageId: null,
      points: 20,
      closesAt: null,
    };
    expect((await store.createPickem("coupe-hiver", { ...base, publish: true })).message).toMatch(
      /publiée/,
    );
    expect((await store.createPickem("coupe-hiver", { ...base, publish: false })).message).toMatch(
      /brouillon/,
    );
    expect((await store.createPickem("rondes-echecs", { ...base, publish: true })).ok).toBe(true);
    expect((await store.createPickem("inconnu", { ...base, publish: true })).ok).toBe(false);
    const pickem = await store.pickem("coupe-hiver");
    expect(pickem?.questions[0]?.status).toBe("draft");
    expect((await store.cancelPickem("q1", "Statistique plus relevée")).message).toMatch(/annulée/);
    expect((await store.cancelPickem("inconnue", "Raison suffisante")).ok).toBe(false);
    expect(await store.pickem("grand-prix-kart")).toBeTruthy();
  });

  it("litige : tranché une seule fois, score appliqué au match", async () => {
    const [dispute] = (await store.disputes()) ?? [];
    expect(dispute?.status).toBe("open");
    const decision = { scores: [2, 1], comment: "Preuve vidéo concluante" };
    expect((await store.decideDispute(dispute?.id ?? "", decision, 3)).ok).toBe(true);
    expect((await store.decideDispute(dispute?.id ?? "", decision, 3)).message).toMatch(
      /déjà tranché/,
    );
    expect((await store.decideDispute("inconnu", decision, 3)).ok).toBe(false);
  });

  it("start.gg : état, recherche, panne, import, doublon, synchro", async () => {
    expect((await store.startgg())?.imports.length).toBeGreaterThan(0);
    expect(await store.searchStartgg("panne")).toBeNull();
    const found = await store.searchStartgg("https://www.start.gg/tournament/tournoi-du-phare");
    expect(found?.[0]).toMatchObject({ slug: "tournoi-du-phare", alreadyImported: false });
    expect((await store.importStartgg("tournoi-du-phare")).ok).toBe(true);
    expect((await store.searchStartgg("phare"))?.[0]?.alreadyImported).toBe(true);
    expect((await store.importStartgg("tournoi-du-phare")).message).toMatch(/déjà importé/);
    expect((await store.importStartgg("inconnu")).ok).toBe(false);
    expect((await store.syncStartgg("sgg-tournoi-du-phare")).message).toBe(
      "Synchronisation lancée.",
    );
    expect((await store.syncStartgg("inconnu")).ok).toBe(false);
  });
});

it("API simulée complète : création de tournoi après une courte attente", async () => {
  const api = createMockAdminApi(0);
  const first = await api.createTournament({ name: "Nouveau" } as never);
  const second = await api.createTournament({ name: "Autre" } as never);
  expect(first).toMatchObject({ ok: true, tournament: { id: "mock-1", name: "Nouveau" } });
  expect(second).toMatchObject({ tournament: { id: "mock-2" } });
});
