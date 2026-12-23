/**
 * Import CSV/JSON (#47) de bout en bout : vraie API (gardes, validation, débit, multipart), dépôts
 * en mémoire (transactions tout ou rien), horloge et planificateur virtuels. Aucun vrai sleep.
 */
import { Logger } from "@nestjs/common";
import type { ImportBatchView, Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { hashPassword } from "../src/auth/password";
import { Clock } from "../src/common/clock";
import { ForfeitsRepository } from "../src/forfeits/forfeits.repository";
import { GamesRepository, type StoredGame } from "../src/games/games.repository";
import { ImportExpiryService } from "../src/imports/import-expiry.service";
import { ImportsRepository } from "../src/imports/imports.repository";
import { TEMPLATES } from "../src/imports/templates";
import { MatchesRepository, type StageFormatName } from "../src/matches/matches.repository";
import type { MatchView, StageMatchesView } from "../src/matches/matches.service";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { TournamentsRepository } from "../src/tournaments/tournaments.repository";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryForfeitsRepository } from "./memory-forfeits";
import { MemoryImportsRepository } from "./memory-imports";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchesRepository } from "./memory-matches";
import { MemoryQualificationRepository } from "./memory-qualification";
import { createTestApp } from "./support";

class TestClock extends Clock {
  time = new Date("2026-12-18T18:00:00.000Z");
  now(): Date {
    return new Date(this.time);
  }
}

const GAME: StoredGame = { id: "jeu-fictif", name: "Jeu fictif", statistics: [] };

/** Une API complète, isolée : deux mondes servent au test d'équivalence. */
async function world() {
  const repo = new MemoryMatchesRepository();
  const forfeits = new MemoryForfeitsRepository(repo);
  const qual = new MemoryQualificationRepository(repo);
  const imports = new MemoryImportsRepository(repo, forfeits, qual);
  imports.games.add(GAME.id);
  const clock = new TestClock();
  const t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [ForfeitsRepository, forfeits],
    [QualificationRepository, qual],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(repo)],
    [ImportsRepository, imports],
    [
      TournamentsRepository,
      { create: imports.createTournament.bind(imports), findById: async () => null },
    ],
    [GamesRepository, { findById: async (id: string) => (id === GAME.id ? GAME : null) }],
    [Clock, clock],
  ]);
  repo.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  const cookies = {} as Record<Role, string>;
  const ids = {} as Record<Role, string>;
  for (const role of ["admin", "player", "spectator"] as const) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: `Compte ${role}`,
      passwordHash,
      role,
    });
    ids[role] = user.id;
    cookies[role] = await t.sessions.create(user.id);
  }
  return { t, repo, imports, clock, cookies, ids };
}

type World = Awaited<ReturnType<typeof world>>;
let w: World;

beforeEach(async () => {
  w = await world();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await w.t.app.close();
});

// --- Outils -------------------------------------------------------------------------------

const request = (
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  payload?: object,
  role: Role | null = "admin",
  on: World = w,
) => on.t.app.inject({ method, url, payload, cookies: role ? { sid: on.cookies[role] } : {} });

/** Corps multipart construit à la main (aucune dépendance de test). */
function multipart(data: Buffer, filename = "import.json", type = "application/json") {
  const boundary = "----seedline-import-test";
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          `Content-Type: ${type}\r\n\r\n`,
      ),
      data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

/** Envoie un fichier : CSV en corps brut text/csv, JSON (texte commençant par « { ») en multipart. */
function upload(
  tournamentId: string | null,
  query: string,
  file: string | Buffer,
  role: Role | null = "admin",
  on: World = w,
) {
  const data = typeof file === "string" ? Buffer.from(file, "utf8") : file;
  const isJson = data.toString("utf8").trimStart().startsWith("{");
  const body = isJson
    ? multipart(data)
    : { payload: data, headers: { "content-type": "text/csv; charset=utf-8" } };
  return on.t.app.inject({
    method: "POST",
    url: tournamentId ? `/tournaments/${tournamentId}/imports?${query}` : `/imports?${query}`,
    ...body,
    cookies: role ? { sid: on.cookies[role] } : {},
  });
}

async function preview(tournamentId: string | null, query: string, file: string, on: World = w) {
  const res = await upload(tournamentId, query, file, "admin", on);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<ImportBatchView>();
}

const commit = (id: string, body: object = {}, on: World = w) =>
  request("POST", `/imports/${id}/commit`, body, "admin", on);

const json = (kind: string, body: Record<string, unknown>) =>
  JSON.stringify({ format: "lislestart.import", version: 1, kind, ...body });

const ELIM = { bestOf: 3, seeding: "auto", stations: null, finalBestOf: null };

/** Tournoi interne fictif : équipes t1…tn (« Équipe i », seed i). */
function seedTournament(
  teams: number,
  format: StageFormatName = "single_elimination",
  options: { source?: "internal" | "startgg"; hasCheckIn?: boolean; capacity?: number } = {},
  on: World = w,
) {
  const source = options.source ?? "internal";
  const tournamentId = on.repo.id("tournament");
  on.repo.tournaments.set(tournamentId, {
    id: tournamentId,
    gameId: GAME.id,
    source,
    readOnly: source !== "internal",
    hasCheckIn: options.hasCheckIn ?? false,
  });
  const stageId = on.repo.id("stage");
  on.repo.stages.set(stageId, {
    id: stageId,
    tournamentId,
    order: 1,
    format,
    settings: format === "free_for_all" ? { groupSize: 4, rounds: 1, points: [3, 2, 1, 0] } : ELIM,
  });
  for (let i = 1; i <= teams; i++) {
    on.repo.teams.push({ id: `t${i}`, tournamentId, name: `Équipe ${i}`, seed: i });
  }
  on.imports.info.set(tournamentId, {
    capacity: options.capacity ?? 16,
    teamSize: 1,
    accepted: teams,
  });
  return { tournamentId, stageId };
}

async function generate(stageId: string, on: World = w) {
  const res = await request("POST", `/stages/${stageId}/matches/generate`, {}, "admin", on);
  expect(res.statusCode, res.body).toBe(201);
}

const stageView = async (stageId: string, on: World = w) =>
  (
    await request("GET", `/stages/${stageId}/matches`, undefined, "admin", on)
  ).json<StageMatchesView>();

const nameOf = (id: string, on: World = w) => on.repo.teams.find((x) => x.id === id)!.name;

/** Ligne CSV d'un match jouable : le premier emplacement gagne 2-0 (ou le second). */
function csvLine(m: MatchView, winnerSlot: 0 | 1 = 0, on: World = w) {
  const winner = m.slots[winnerSlot]!.participantId!;
  return `,${m.bracket ?? ""},${m.bracketRound},${m.number},${nameOf(winner, on)},2-0,,`;
}

const RESULTS_HEADER = "stage,bracket,round,match,winner,score,games,forfeit\n";

const auditOf = (action: string, on: World = w) =>
  on.t.prisma.auditRows.filter((r) => r.action === action);

// --- Participants ---------------------------------------------------------------------------

describe("import de participants", () => {
  it("aperçu sans écriture, puis validation : équipes origin=IMPORT, sans compte ni inscription", async () => {
    const { tournamentId } = seedTournament(0);
    const before = w.repo.teams.length;
    const file =
      "name,seed,external_ref,checked_in\nExemple Alpha,1,EX-001,\nExemple Bravo,2,EX-002,\n";
    const view = await preview(tournamentId, "kind=participants", file);
    expect(view).toMatchObject({
      status: "preview",
      kind: "participants",
      format: "csv",
      rowCount: 2,
      errorCount: 0,
      canCommit: true,
      summary: { participants: { create: 2, seeded: 2, occupiedAfter: 2 } },
    });
    expect(w.repo.teams).toHaveLength(before); // l'aperçu n'écrit rien

    const res = await commit(view.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: "committed", rows: null });
    const created = w.imports.teams.filter((x) => x.tournamentId === tournamentId);
    expect(created.map((x) => [x.name, x.seed, x.externalId, x.origin])).toEqual([
      ["Exemple Alpha", 1, "EX-001", "import"],
      ["Exemple Bravo", 2, "EX-002", "import"],
    ]);
    expect(w.t.users.users).toHaveLength(3); // aucun compte créé
    expect((await commit(view.id)).json()).toMatchObject({ code: "already_committed" });
  });

  it("JSON en multipart : chemin exact de l'erreur, puis validation du fichier corrigé", async () => {
    const { tournamentId } = seedTournament(0);
    const participants = [
      { name: "Exemple Alpha", seed: 1 },
      { name: "Exemple Bravo", seed: 0 },
    ];
    const bad = await preview(
      tournamentId,
      "kind=participants",
      json("participants", { participants }),
    );
    expect(bad).toMatchObject({ format: "json", canCommit: false });
    expect(bad.rows![1]!.errors[0]).toMatchObject({
      code: "invalid_value",
      path: "participants[1].seed",
    });
    participants[1]!.seed = 2;
    const good = await preview(
      tournamentId,
      "kind=participants",
      json("participants", { participants }),
    );
    expect((await commit(good.id)).statusCode).toBe(200);
    expect(w.imports.teams.filter((x) => x.tournamentId === tournamentId)).toHaveLength(2);
  });

  it("refuse les doublons (casse, accents, Unicode décomposé), dans le fichier et avec l'existant", async () => {
    const { tournamentId } = seedTournament(1);
    const view = await preview(
      tournamentId,
      "kind=participants",
      "name,seed\nÉQUIPE 1,\nExemple É,2\nExemple E\u0301,3\nExemple Z,2\n",
    );
    expect(view.canCommit).toBe(false);
    expect(view.rows!.map((r) => r.errors.map((e) => e.code))).toEqual([
      ["duplicate_name"],
      [],
      ["duplicate_name"],
      ["duplicate_seed"],
    ]);
    const res = await commit(view.id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "import_has_errors" });
  });

  it("signale la capacité dépassée à partir de la ligne qui dépasse", async () => {
    const { tournamentId } = seedTournament(2, "single_elimination", { capacity: 3 });
    const view = await preview(tournamentId, "kind=participants", "name\nA1\nA2\nA3\n");
    expect(view.rows!.map((r) => r.errors.map((e) => e.code))).toEqual([
      [],
      ["capacity_exceeded"],
      ["capacity_exceeded"],
    ]);
  });

  it("refuse l'import après la génération (409) et sur un tournoi start.gg (409 imported)", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const res = await upload(tournamentId, "kind=participants", "name\nExemple Alpha\n");
    expect(res.statusCode).toBe(409);
    const startgg = seedTournament(0, "single_elimination", { source: "startgg" });
    const ro = await upload(startgg.tournamentId, "kind=participants", "name\nExemple Alpha\n");
    expect(ro.statusCode).toBe(409);
    expect(ro.json()).toMatchObject({ code: "imported" });
  });

  it("garde l'état de check-in du fichier, et les équipes importées entrent dans l'arbre", async () => {
    const checkIn = seedTournament(0, "single_elimination", { hasCheckIn: true });
    const view = await preview(
      checkIn.tournamentId,
      "kind=participants",
      "name,checked_in\nExemple Alpha,true\nExemple Bravo,false\n",
    );
    expect(view.issues.map((i) => i.code)).toEqual(["not_checked_in"]);
    expect((await commit(view.id)).statusCode).toBe(200);
    const flags = w.imports.teams
      .filter((x) => x.tournamentId === checkIn.tournamentId)
      .map((x) => x.checkedIn);
    expect(flags).toEqual([true, false]);

    const { tournamentId, stageId } = seedTournament(0);
    const four = await preview(
      tournamentId,
      "kind=participants",
      "name,seed\nExemple Alpha,4\nExemple Bravo,3\nExemple Charlie,2\nExemple Delta,1\n",
    );
    await commit(four.id);
    await generate(stageId);
    const teams = w.imports.teams.filter((x) => x.tournamentId === tournamentId);
    const firstRound = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const slots = firstRound.flatMap((m) => m.slots.map((x) => x.participantId));
    expect(new Set(slots)).toEqual(new Set(teams.map((x) => x.id)));
    // Seed 1 (Exemple Delta) contre seed 4 (Exemple Alpha)
    expect(firstRound[0]!.slots.map((x) => nameOf(x.participantId!))).toEqual([
      "Exemple Delta",
      "Exemple Alpha",
    ]);
  });

  it("revert : supprime les équipes importées tant que rien n'est généré, refuse ensuite", async () => {
    const { tournamentId, stageId } = seedTournament(2);
    const first = await preview(tournamentId, "kind=participants", "name\nExemple Alpha\n");
    await commit(first.id);
    const reverted = await request("POST", `/imports/${first.id}/revert`, {});
    expect(reverted.statusCode, reverted.body).toBe(200);
    expect(reverted.json()).toMatchObject({ status: "reverted" });
    expect(w.imports.teams.filter((x) => x.origin === "import")).toHaveLength(0);

    const second = await preview(tournamentId, "kind=participants", "name\nExemple Bravo\n");
    await commit(second.id);
    await generate(stageId);
    const refused = await request("POST", `/imports/${second.id}/revert`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "revert_unsafe" });
    expect(w.imports.teams.filter((x) => x.origin === "import")).toHaveLength(1);
  });
});

// --- Seeding --------------------------------------------------------------------------------

describe("import de seeding", () => {
  it("donne le même résultat que PUT /stages/:id/seeding (MANUAL, #43)", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    const view = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,Équipe 4\n2,t3\n3,Équipe 2\n4,Équipe 1\n",
    );
    expect(view.canCommit).toBe(true);
    expect((await commit(view.id)).statusCode).toBe(200);
    const imported = structuredClone(w.repo.stages.get(stageId)!.settings);

    const other = await world();
    try {
      const b = seedTournament(4, "single_elimination", {}, other);
      const res = await request(
        "PUT",
        `/stages/${b.stageId}/seeding`,
        { mode: "MANUAL", order: ["t4", "t3", "t2", "t1"] },
        "admin",
        other,
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(imported).toEqual(other.repo.stages.get(b.stageId)!.settings);
    } finally {
      await other.t.app.close();
    }
  });

  it("refuse une équipe inconnue, en double, manquante ou un rang en double", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    const view = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,Équipe 1\n2,Équipe 1\n2,Équipe 2\n3,Équipe Inconnue\n",
    );
    expect(view.canCommit).toBe(false);
    expect(view.rows!.flatMap((r) => r.errors.map((e) => e.code))).toEqual(
      expect.arrayContaining(["duplicate_team", "duplicate_rank", "unknown_team"]),
    );
  });

  it("après génération : exige confirmInvalidation si des pronostics sont invalidés", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const first = (await stageView(stageId)).matches.find((m) => m.round === 1 && m.number === 1)!;
    w.repo.state.predictions.push({
      id: "prono-1",
      userId: w.ids.spectator,
      matchId: first.id,
      winner: "t1",
      score: null,
      points: null,
      createdAt: w.clock.now(),
      updatedAt: w.clock.now(),
    } as never);
    // t1 quitte le premier match : le pronostic « t1 gagne » est invalidé (#43)
    const view = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,t2\n2,t1\n3,t3\n4,t4\n",
    );
    expect(view).toMatchObject({
      canCommit: true,
      requiresConfirmation: true,
      summary: { seeding: { regenerates: true } },
    });
    const refused = await commit(view.id);
    expect(refused.json()).toMatchObject({ code: "invalidation_required" });
    expect((await commit(view.id, { confirmInvalidation: true })).statusCode).toBe(200);
    expect(w.repo.state.predictions).toHaveLength(1); // conservé, jamais supprimé
  });

  it("refuse le seeding d'une phase verrouillée (résultat déjà saisi)", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const first = (await stageView(stageId)).matches.find((m) => m.round === 1)!;
    await request("POST", `/matches/${first.id}/result`, {
      games: [{ scores: [13, 7] }, { scores: [13, 7] }],
    });
    const view = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,t2\n2,t1\n3,t3\n4,t4\n",
    );
    expect(view.canCommit).toBe(false);
    expect(view.issues[0]!.code).toBe("seeding_refused");
  });
});

// --- Résultats --------------------------------------------------------------------------------

describe("import de résultats", () => {
  it("l'ordre des lignes est sans importance : la finale avant les demi-finales", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const view0 = await stageView(stageId);
    const [semi1, semi2] = view0.matches.filter((m) => m.round === 1);
    const finalist = (m: MatchView) => nameOf(m.slots[0]!.participantId!);
    const file =
      RESULTS_HEADER +
      `,,2,1,${finalist(semi1!)},2-1,,\n` +
      `${csvLine(semi2!)}\n` +
      `${csvLine(semi1!)}\n`;
    const view = await preview(tournamentId, `kind=results&stageId=${stageId}`, file);
    expect(view.errorCount, JSON.stringify(view.issues)).toBe(0);
    expect(view.summary.results).toMatchObject({ entered: 3 });
    expect(w.repo.state.events).toHaveLength(0);
    expect((await commit(view.id)).statusCode).toBe(200);
    const final = (await stageView(stageId)).matches.find((m) => m.round === 2)!;
    expect(final.winnerId).toBe(semi1!.slots[0]!.participantId);
  });

  it("refuse match inconnu, vainqueur hors du match, score incohérent avec le BO", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [semi1, semi2] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const final = (await stageView(stageId)).matches.find((m) => m.round === 2)!;
    const file =
      RESULTS_HEADER +
      ",,9,1,Équipe 1,2-0,,\n" +
      `,,1,${semi1!.number},Équipe Inconnue,2-0,,\n` +
      `,,1,${semi2!.number},${nameOf(semi2!.slots[0]!.participantId!)},3-0,,\n` +
      `,,1,${semi2!.number},${nameOf(semi1!.slots[0]!.participantId!)},2-0,,\n` +
      `,,2,${final.number},Équipe 1,2-0,,\n`;
    const view = await preview(tournamentId, `kind=results&stageId=${stageId}`, file);
    expect(view.rows!.map((r) => r.errors[0]?.code)).toEqual([
      "unknown_match",
      "unknown_team",
      "invalid_result", // 3-0 en BO3 : refusé par les règles de la saisie (#35)
      "duplicate_match",
      "match_not_ready",
    ]);
  });

  it("refuse un match déjà joué, sauf allowCorrections ; confirmation si la suite est invalidée (#49)", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const play = async (id: string) => {
      const res = await request("POST", `/matches/${id}/result`, {
        games: [{ scores: [13, 7] }, { scores: [13, 7] }],
      });
      expect(res.statusCode, res.body).toBe(201);
    };
    const [semi1, semi2] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    await play(semi1!.id);
    const file = RESULTS_HEADER + csvLine(semi1!, 1) + "\n";
    const refused = await preview(tournamentId, `kind=results&stageId=${stageId}`, file);
    expect(refused.rows![0]!.errors[0]!.code).toBe("already_played");

    // Finale jouée : corriger la demi-finale invalide la finale, confirmation exigée
    await play(semi2!.id);
    await play((await stageView(stageId)).matches.find((m) => m.round === 2)!.id);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}&allowCorrections=true`,
      file,
    );
    expect(view).toMatchObject({ canCommit: true, requiresConfirmation: true });
    expect(view.summary.results).toMatchObject({ corrected: 1 });
    expect((await commit(view.id)).json()).toMatchObject({ code: "invalidation_required" });
    expect((await commit(view.id, { confirmInvalidation: true })).statusCode).toBe(200);
    const events = w.repo.state.events.filter((e) => e.matchId === semi1!.id);
    expect(events.map((e) => e.type)).toEqual(["ENTERED", "CORRECTED"]);
    const winner = (await stageView(stageId)).matches.find((m) => m.id === semi1!.id)!.winnerId;
    expect(winner).toBe(semi1!.slots[1]!.participantId);
  });

  it("forfaits : simple et double, par la mécanique de #45", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [semi1, semi2] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const file = RESULTS_HEADER + `,,1,${semi1!.number},,,,b\n` + `,,1,${semi2!.number},,,,both\n`;
    const view = await preview(tournamentId, `kind=results&stageId=${stageId}`, file);
    expect(view.errorCount, JSON.stringify(view.issues)).toBe(0);
    expect((await commit(view.id)).statusCode).toBe(200);
    const after = (await stageView(stageId)).matches;
    expect(after.find((m) => m.id === semi1!.id)).toMatchObject({
      outcome: "forfeit",
      winnerId: semi1!.slots[0]!.participantId,
    });
    expect(after.find((m) => m.id === semi2!.id)).toMatchObject({ outcome: "double_forfeit" });
  });

  it("refuse les lignes d'une phase FFA (format_unsupported, saisie non prise en charge par #35)", async () => {
    const { tournamentId, stageId } = seedTournament(8, "free_for_all");
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + ",,1,1,Équipe 1,1-0,,\n",
    );
    expect(view.canCommit).toBe(false);
    expect(view.issues[0]!.code).toBe("format_unsupported");
  });

  it("validation atomique : une panne au milieu n'écrit aucun résultat", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const semis = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + semis.map((m) => csvLine(m)).join("\n") + "\n",
    );
    w.imports.failAfterEvents = 1;
    const res = await commit(view.id);
    expect(res.statusCode).toBe(500);
    expect(w.repo.state.events).toHaveLength(0);
    expect((await request("GET", `/imports/${view.id}`)).json()).toMatchObject({
      status: "preview",
    });
    w.imports.failAfterEvents = null;
    expect((await commit(view.id)).statusCode).toBe(200);
    expect(w.repo.state.events).toHaveLength(2);
  });

  it("409 preview_stale si le tournoi change entre l'aperçu et la validation", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [semi1, semi2] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + csvLine(semi1!) + "\n",
    );
    await request("POST", `/matches/${semi2!.id}/result`, {
      games: [{ scores: [13, 7] }, { scores: [13, 7] }],
    });
    const res = await commit(view.id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "preview_stale" });
    expect(w.repo.state.events.filter((e) => e.matchId === semi1!.id)).toHaveLength(0);
  });

  it("validations concurrentes : une seule réussit, l'autre reçoit 409", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [semi1] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + csvLine(semi1!) + "\n",
    );
    const [a, b] = await Promise.all([commit(view.id), commit(view.id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(w.repo.state.events).toHaveLength(1);
  });

  it("revert : compense par un événement VOIDED, puis refuse si un résultat a suivi", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [semi1, semi2] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + csvLine(semi1!) + "\n",
    );
    await commit(view.id);
    const reverted = await request("POST", `/imports/${view.id}/revert`, {
      confirmInvalidation: true,
    });
    expect(reverted.statusCode, reverted.body).toBe(200);
    expect(w.repo.state.events.map((e) => e.type)).toEqual(["ENTERED", "VOIDED"]);
    expect((await stageView(stageId)).matches.find((m) => m.id === semi1!.id)!.winnerId).toBe(null);

    // Un résultat importé puis corrigé à la main : le retour arrière n'est plus sûr
    const again = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + csvLine(semi2!) + "\n",
    );
    await commit(again.id);
    const corrected = await request("POST", `/matches/${semi2!.id}/result/correct`, {
      games: [{ scores: [7, 13] }, { scores: [7, 13] }],
      reason: "Correction fictive",
    });
    expect(corrected.statusCode, corrected.body).toBe(201);
    const refused = await request("POST", `/imports/${again.id}/revert`, {
      confirmInvalidation: true,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "revert_unsafe" });
  });

  it("revert : un résultat en aval exige confirmInvalidation, puis il est remis à zéro", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const semis = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}`,
      RESULTS_HEADER + semis.map((m) => csvLine(m)).join("\n") + "\n",
    );
    await commit(view.id);
    const final = (await stageView(stageId)).matches.find((m) => m.round === 2)!;
    await request("POST", `/matches/${final.id}/result`, {
      games: [{ scores: [13, 7] }, { scores: [13, 7] }],
    });
    const refused = await request("POST", `/imports/${view.id}/revert`, {});
    expect(refused.json()).toMatchObject({ code: "invalidation_required" });
    const ok = await request("POST", `/imports/${view.id}/revert`, { confirmInvalidation: true });
    expect(ok.statusCode, ok.body).toBe(200);
    const after = (await stageView(stageId)).matches;
    expect(after.every((m) => m.winnerId === null)).toBe(true);
    expect(auditOf("import.reverted")).toHaveLength(1);
  });
});

// --- Même mécanique qu'une saisie ---------------------------------------------------------

describe("équivalence avec la saisie de #35", () => {
  /** Joue tout l'arbre (le premier emplacement gagne) par la saisie OU par des imports. */
  async function playAll(on: World, format: StageFormatName, byImport: boolean) {
    const { tournamentId, stageId } = seedTournament(4, format, {}, on);
    await generate(stageId, on);
    for (let guard = 0; guard < 20; guard++) {
      const ready = (await stageView(stageId, on)).matches.filter(
        (m) =>
          m.winnerId === null &&
          m.slots.every((s) => s.participantId !== null) &&
          m.state !== "done",
      );
      if (ready.length === 0) break;
      if (byImport) {
        const file = RESULTS_HEADER + ready.map((m) => csvLine(m, 0, on)).join("\n") + "\n";
        const view = await preview(tournamentId, `kind=results&stageId=${stageId}`, file, on);
        expect(view.errorCount, JSON.stringify(view.issues)).toBe(0);
        expect((await commit(view.id, {}, on)).statusCode).toBe(200);
      } else {
        for (const m of ready) {
          const res = await request(
            "POST",
            `/matches/${m.id}/result`,
            { games: [{ scores: [1, 0] }, { scores: [1, 0] }] },
            "admin",
            on,
          );
          expect(res.statusCode, res.body).toBe(201);
        }
      }
    }
    return stageId;
  }

  it.each<StageFormatName>(["single_elimination", "double_elimination"])(
    "%s : même arbre, mêmes événements, même verrou des pronostics (#54)",
    async (format) => {
      const other = await world();
      try {
        const entered = await playAll(w, format, false);
        const imported = await playAll(other, format, true);
        const strip = (v: StageMatchesView) =>
          v.matches.map(({ id: _id, games, startedAt, ...m }) => ({
            ...m,
            locked: startedAt !== null,
            games: games.map((g) => g.scores),
          }));
        expect(strip(await stageView(imported, other))).toEqual(strip(await stageView(entered)));
        const events = (on: World) =>
          on.repo.state.events.map((e) => ({
            type: e.type,
            matchId: e.matchId,
            winner: (e.payload as { winnerId?: unknown }).winnerId ?? null,
          }));
        expect(events(other)).toEqual(events(w));
        // Mêmes verrous (#54) : un résultat importé verrouille les pronostics comme une saisie
        const locks = (on: World) => on.repo.state.matches.map((m) => m.startedAt !== null);
        expect(locks(other)).toEqual(locks(w));
      } finally {
        await other.t.app.close();
      }
    },
  );
});

// --- Tournoi complet (JSON) ---------------------------------------------------------------

describe("import d'un tournoi (JSON)", () => {
  it("crée un tournoi INTERNE modifiable et ses participants, en une transaction", async () => {
    const body = TEMPLATES["tournament.json"]!.body.replace("<identifiant du jeu>", GAME.id);
    const view = await preview(null, "kind=tournament", body);
    expect(view).toMatchObject({ tournamentId: null, canCommit: true });
    const res = await commit(view.id);
    expect(res.statusCode, res.body).toBe(200);
    const tournamentId = res.json<ImportBatchView>().tournamentId!;
    expect(w.repo.tournaments.get(tournamentId)).toMatchObject({
      source: "internal",
      readOnly: false,
    });
    expect(w.imports.teams.filter((x) => x.tournamentId === tournamentId)).toHaveLength(2);
    expect(auditOf("tournament.created")[0]!.after).toMatchObject({ from: "import" });
  });

  it("refuse le CSV (415) et un jeu inconnu", async () => {
    expect((await upload(null, "kind=tournament", "name\nA\n")).statusCode).toBe(415);
    const body = TEMPLATES["tournament.json"]!.body.replace("<identifiant du jeu>", "jeu-absent");
    const view = await preview(null, "kind=tournament", body);
    expect(view.canCommit).toBe(false);
  });
});

// --- Flux, sécurité, journal -----------------------------------------------------------------

describe("flux et sécurité", () => {
  it("401 sans session, 403 pour un joueur ou un spectateur, sur toutes les routes", async () => {
    const { tournamentId } = seedTournament(0);
    expect((await upload(tournamentId, "kind=participants", "name\nA\n", null)).statusCode).toBe(
      401,
    );
    for (const role of ["player", "spectator"] as const) {
      expect((await upload(tournamentId, "kind=participants", "name\nA\n", role)).statusCode).toBe(
        403,
      );
    }
    const view = await preview(tournamentId, "kind=participants", "name\nA\n");
    for (const [method, url] of [
      ["GET", `/imports/${view.id}`],
      ["POST", `/imports/${view.id}/commit`],
      ["DELETE", `/imports/${view.id}`],
      ["POST", `/imports/${view.id}/revert`],
    ] as const) {
      expect((await request(method, url, {}, null)).statusCode).toBe(401);
      expect((await request(method, url, {}, "spectator")).statusCode).toBe(403);
    }
  });

  it("refuse les types binaires (415) et un fichier trop gros (413)", async () => {
    const { tournamentId } = seedTournament(0);
    const pdf = await w.t.app.inject({
      method: "POST",
      url: `/tournaments/${tournamentId}/imports?kind=participants`,
      ...multipart(Buffer.from("%PDF-1.7\n"), "x.pdf", "application/pdf"),
      cookies: { sid: w.cookies.admin },
    });
    expect(pdf.statusCode).toBe(415);
    const zip = await upload(tournamentId, "kind=participants", Buffer.from([0x50, 0x4b, 3, 4]));
    expect(zip.statusCode).toBe(415);
    const big = await upload(
      tournamentId,
      "kind=participants",
      `name\n${"Exemple\n".repeat(200_000)}`,
    );
    expect(big.statusCode).toBe(413);
    const json = await w.t.app.inject({
      method: "POST",
      url: `/tournaments/${tournamentId}/imports?kind=participants`,
      payload: { participants: [] },
      cookies: { sid: w.cookies.admin },
    });
    expect(json.statusCode).toBe(415); // le JSON brut n'est pas accepté : multipart seulement
  });

  it("annulation d'un aperçu, et un nouvel aperçu remplace le précédent", async () => {
    const { tournamentId } = seedTournament(0);
    const first = await preview(tournamentId, "kind=participants", "name\nA\n");
    const second = await preview(tournamentId, "kind=participants", "name\nB\n");
    expect((await request("GET", `/imports/${first.id}`)).json()).toMatchObject({
      status: "cancelled",
      rows: null,
    });
    expect(auditOf("import.cancelled")[0]!.after).toMatchObject({ replacedBy: "new_preview" });
    expect((await request("DELETE", `/imports/${second.id}`)).statusCode).toBe(204);
    expect((await commit(second.id)).json()).toMatchObject({ code: "batch_cancelled" });
    expect(w.imports.batches().every((b) => b.rows === null)).toBe(true);
  });

  it("expiration par la tâche planifiée : lignes effacées, validation refusée", async () => {
    const { tournamentId } = seedTournament(0);
    const view = await preview(tournamentId, "kind=participants", "name\nA\n");
    w.clock.time = new Date(w.clock.time.getTime() + 31 * 60_000);
    expect((await commit(view.id)).json()).toMatchObject({ code: "preview_expired" });
    expect(await w.t.app.get(ImportExpiryService).sweep()).toBe(1);
    expect((await request("GET", `/imports/${view.id}`)).json()).toMatchObject({
      status: "expired",
      rows: null,
    });
    expect(auditOf("import.expired")).toHaveLength(1);
  });

  it("ne journalise jamais le contenu du fichier, ni dans les logs ni dans l'audit", async () => {
    const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level),
    );
    const { tournamentId } = seedTournament(0);
    const marker = "Marqueur Fictif Zulu";
    const view = await preview(
      tournamentId,
      "kind=participants",
      `name,seed\n${marker},1\n${marker} 2,x\n`,
    );
    await upload(tournamentId, "kind=participants", `name\n"${marker}\n`);
    await commit(view.id);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain("Marqueur");
    expect(JSON.stringify(w.t.prisma.auditRows)).not.toContain("Marqueur");
    expect(auditOf("import.previewed")[0]!.after).toMatchObject({
      kind: "participants",
      rowCount: 2,
      fileSha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
    });
  });

  it("limitation de débit : 429 au-delà de 10 envois par minute", async () => {
    const { tournamentId } = seedTournament(0);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push((await upload(tournamentId, "kind=participants", "name\nA\n")).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it("sert les modèles de fichiers, et refuse un nom inconnu", async () => {
    const res = await request("GET", "/import-templates/participants.csv");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect((await request("GET", "/import-templates/..%2F.env")).statusCode).toBe(404);
  });

  it("OpenAPI : toutes les routes de l'import et la route d'annulation du check-in", () => {
    const doc = createOpenApiDocument(w.t.app) as unknown as {
      paths: Record<string, Record<string, { tags?: string[] }>>;
    };
    const expected: Array<[string, string]> = [
      ["/tournaments/{id}/imports", "post"],
      ["/imports", "post"],
      ["/imports/{id}", "get"],
      ["/imports/{id}", "delete"],
      ["/imports/{id}/commit", "post"],
      ["/imports/{id}/revert", "post"],
      ["/import-templates/{file}", "get"],
      ["/tournaments/{id}/teams/{teamId}/check-in", "delete"],
    ];
    for (const [path, method] of expected) {
      expect(doc.paths[path]?.[method], `${method} ${path}`).toBeDefined();
    }
  });
});

describe("cycle de vie : cas restants", () => {
  it("requête incohérente : tournoi + kind=tournament, allowCorrections hors résultats", async () => {
    const { tournamentId } = seedTournament(2);
    const both = await upload(tournamentId, "kind=tournament", json("tournament", {}));
    expect(both.statusCode).toBe(400);
    const corrections = await upload(
      tournamentId,
      "kind=participants&allowCorrections=true",
      "name\nA\n",
    );
    expect(corrections.statusCode).toBe(400);
  });

  it("introuvable, déjà validé, revert d'un aperçu, annulation d'un import validé", async () => {
    expect((await commit("inconnu")).statusCode).toBe(404);
    expect((await request("POST", "/imports/inconnu/revert", {})).statusCode).toBe(404);
    expect((await request("DELETE", "/imports/inconnu")).statusCode).toBe(404);
    const { tournamentId } = seedTournament(1);
    const view = await preview(tournamentId, "kind=participants", "name\nExemple Alpha\n");
    const early = await request("POST", `/imports/${view.id}/revert`, {});
    expect(early.statusCode).toBe(409);
    expect(early.json().message).toMatch(/n'est pas validé/);
    expect((await commit(view.id)).statusCode).toBe(200);
    expect((await commit(view.id)).statusCode).toBe(409);
    expect((await request("DELETE", `/imports/${view.id}`)).statusCode).toBe(409);
    const again = await request("POST", `/imports/${view.id}/revert`, {});
    expect(again.statusCode).toBe(200);
    expect((await request("POST", `/imports/${view.id}/revert`, {})).statusCode).toBe(409);
  });

  it("revert d'un import de tournoi : le tournoi créé est supprimé", async () => {
    const body = TEMPLATES["tournament.json"]!.body.replace("<identifiant du jeu>", GAME.id);
    const view = await preview(null, "kind=tournament", body);
    const tournamentId = (await commit(view.id)).json<ImportBatchView>().tournamentId!;
    const res = await request("POST", `/imports/${view.id}/revert`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(w.repo.tournaments.has(tournamentId)).toBe(false);
  });

  it("revert d'un seeding : mode précédent restauré, refusé une fois la phase générée", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    const file = "rank,team\n1,Équipe 4\n2,Équipe 3\n3,Équipe 2\n4,Équipe 1\n";
    const view = await preview(tournamentId, `kind=seeding&stageId=${stageId}`, file);
    await commit(view.id);
    const res = await request("POST", `/imports/${view.id}/revert`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(w.repo.stages.get(stageId)!.settings).toMatchObject({ seeding: "auto" });

    const second = await preview(tournamentId, `kind=seeding&stageId=${stageId}`, file);
    await commit(second.id);
    await generate(stageId);
    const refused = await request("POST", `/imports/${second.id}/revert`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "revert_unsafe" });
  });

  it("seeding : phase du document différente de celle de la requête", async () => {
    const { tournamentId, stageId } = seedTournament(2);
    const res = await upload(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      json("seeding", { stageId: "autre-phase", order: [{ rank: 1, team: "Équipe 1" }] }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json<ImportBatchView>().canCommit).toBe(false);
  });

  it("seeding : phase absente de la requête, tournoi inconnu, rang manquant, nom ambigu", async () => {
    const { tournamentId, stageId } = seedTournament(3);
    expect((await upload(tournamentId, "kind=seeding", "rank,team\n1,t1\n")).statusCode).toBe(400);
    expect((await upload("inconnu", "kind=participants", "name\nA\n")).statusCode).toBe(404);
    w.repo.teams.push({ id: "t9", tournamentId, name: "Équipe 1", seed: 9 });
    const view = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,Équipe 1\n3,t2\n4,t3\n",
    );
    const codes = [...view.issues, ...view.rows!.flatMap((r) => r.errors)].map((e) => e.code);
    expect(codes).toEqual(expect.arrayContaining(["ambiguous_team"]));
    expect(view.canCommit).toBe(false);
  });

  it("revert d'un seeding manuel : l'ordre précédent est restauré", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    const first = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,t4\n2,t3\n3,t2\n4,t1\n",
    );
    await commit(first.id);
    const second = await preview(
      tournamentId,
      `kind=seeding&stageId=${stageId}`,
      "rank,team\n1,t1\n2,t2\n3,t3\n4,t4\n",
    );
    await commit(second.id);
    expect((await request("POST", `/imports/${second.id}/revert`, {})).statusCode).toBe(200);
    expect(w.repo.stages.get(stageId)!.settings).toMatchObject({
      seeding: "manual",
      seedingOrder: ["t4", "t3", "t2", "t1"],
    });
  });

  it("revert d'une correction importée : le résultat précédent revient (CORRECTED)", async () => {
    const { tournamentId, stageId } = seedTournament(2);
    await generate(stageId);
    const [final] = (await stageView(stageId)).matches;
    const played = await request("POST", `/matches/${final!.id}/result`, {
      games: [{ scores: [13, 7] }, { scores: [13, 7] }],
    });
    expect(played.statusCode, played.body).toBe(201);
    const view = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}&allowCorrections=true`,
      RESULTS_HEADER + csvLine(final!, 1) + "\n",
    );
    expect((await commit(view.id)).statusCode).toBe(200);
    const res = await request("POST", `/imports/${view.id}/revert`, {});
    expect(res.statusCode, res.body).toBe(200);
    const types = w.repo.state.events.filter((e) => e.matchId === final!.id).map((e) => e.type);
    expect(types).toEqual(["ENTERED", "CORRECTED", "CORRECTED"]);
    expect((await stageView(stageId)).matches[0]!.winnerId).toBe(final!.slots[0]!.participantId);
  });
});

describe("import de résultats : lignes refusées", () => {
  it("CSV : autre phase, branche inconnue, vainqueur hors du match ou contredit par le forfait", async () => {
    const { tournamentId, stageId } = seedTournament(8);
    await generate(stageId);
    const r1 = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const [m1, m2] = r1;
    const file =
      RESULTS_HEADER +
      `9,,1,${m1!.number},Équipe 1,2-0,,\n` +
      `,losers,1,${m1!.number},Équipe 1,2-0,,\n` +
      `,,1,${m1!.number},${nameOf(m2!.slots[0]!.participantId!)},2-0,,\n` +
      `,,1,${m2!.number},${nameOf(m2!.slots[0]!.participantId!)},,,a\n`;
    const view = await preview(tournamentId, `kind=results&stageId=${stageId}`, file);
    expect(view.rows!.map((r) => r.errors[0]?.code)).toEqual([
      "stage_mismatch",
      "unknown_match",
      "winner_not_in_match",
      "score_mismatch",
    ]);
  });

  it("JSON : vainqueur contredit par les manches, score différent des manches", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [s1, s2] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const won = { scores: [13, 7], stats: {} };
    const body = json("results", {
      results: [
        {
          round: 1,
          match: s1!.number,
          winner: nameOf(s1!.slots[1]!.participantId!),
          games: [won, won],
        },
        {
          round: 1,
          match: s2!.number,
          winner: nameOf(s2!.slots[0]!.participantId!),
          score: "2-1",
          games: [won, won],
        },
      ],
    });
    const view = await preview(tournamentId, `kind=results&stageId=${stageId}`, body);
    expect(view.rows!.map((r) => r.errors[0]?.code)).toEqual(["score_mismatch", "score_mismatch"]);
    expect(view.rows![1]!.errors[0]!.message).toMatch(/2-1 ne correspond pas/);
  });

  it("un forfait déjà enregistré n'est pas réimporté, même avec allowCorrections", async () => {
    const { tournamentId, stageId } = seedTournament(4);
    await generate(stageId);
    const [s1] = (await stageView(stageId)).matches.filter((m) => m.round === 1);
    const file = RESULTS_HEADER + `,,1,${s1!.number},,,,b\n`;
    const first = await preview(tournamentId, `kind=results&stageId=${stageId}`, file);
    expect((await commit(first.id)).statusCode).toBe(200);
    const again = await preview(
      tournamentId,
      `kind=results&stageId=${stageId}&allowCorrections=true`,
      file,
    );
    expect(again.rows![0]!.errors[0]).toMatchObject({ code: "already_played", column: "forfeit" });
  });
});

describe("revert d'un tournoi importé : refus", () => {
  async function importedTournament() {
    const body = TEMPLATES["tournament.json"]!.body.replace("<identifiant du jeu>", GAME.id);
    const view = await preview(null, "kind=tournament", body);
    const tournamentId = (await commit(view.id)).json<ImportBatchView>().tournamentId!;
    return { batchId: view.id, tournamentId };
  }

  it("inscriptions ou pronostics : le tournoi est gardé", async () => {
    const { batchId, tournamentId } = await importedTournament();
    w.imports.info.set(tournamentId, {
      capacity: 8,
      teamSize: 1,
      accepted: 0,
      registrations: 1,
    } as never);
    const res = await request("POST", `/imports/${batchId}/revert`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/inscriptions ou des pronostics/);
  });

  it("phase générée : le tournoi est gardé ; déjà supprimé : rien à faire", async () => {
    const { batchId, tournamentId } = await importedTournament();
    const stage = [...w.repo.stages.values()].find((s) => s.tournamentId === tournamentId);
    if (stage) {
      w.repo.state.matches.push({
        ...structuredClone(w.repo.state.matches[0] ?? {}),
        id: "m-x",
        stageId: stage.id,
      } as never);
      const res = await request("POST", `/imports/${batchId}/revert`, {});
      expect(res.statusCode).toBe(409);
      w.repo.state.matches = w.repo.state.matches.filter((m) => m.id !== "m-x");
    }
    w.repo.tournaments.delete(tournamentId);
    const gone = await request("POST", `/imports/${batchId}/revert`, {});
    expect(gone.statusCode, gone.body).toBe(200);
  });
});
