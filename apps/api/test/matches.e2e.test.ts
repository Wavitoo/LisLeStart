import type { StatDefinitionInput } from "@lislestart/engine";
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { AuditService } from "../src/audit/audit.service";
import { hashPassword } from "../src/auth/password";
import { MatchesRepository, type StageFormatName } from "../src/matches/matches.repository";
import type { MatchView, StageMatchesView } from "../src/matches/matches.service";
import { MemoryMatchesRepository } from "./memory-matches";
import { createTestApp, type TestApp } from "./support";

let t: TestApp;
let repo: MemoryMatchesRepository;
let cookies: Record<Role, string>;
let adminId: string;

const STATS: StatDefinitionInput[] = [
  { key: "kills", label: "Éliminations", kind: "NUMBER", choices: [] },
  { key: "carte", label: "Carte", kind: "CHOICE", choices: ["Dust2", "Mirage"] },
  { key: "mvp", label: "MVP", kind: "PLAYER", choices: [] },
];

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  t = await createTestApp([], {}, [[MatchesRepository, repo]]);
  // Le journal d'audit est versé dans le faux Prisma que lit GET /audit
  repo.auditSink = t.prisma;
  const passwordHash = await hashPassword("mot de passe de test");
  cookies = {} as Record<Role, string>;
  for (const role of ["admin", "player", "spectator"] as const) {
    const user = await t.users.create({
      email: `${role}@example.test`,
      displayName: role,
      passwordHash,
      role,
    });
    if (role === "admin") adminId = user.id;
    cookies[role] = await t.sessions.create(user.id);
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t.app.close();
});

interface Setup {
  format?: StageFormatName;
  teams: number;
  settings?: Record<string, unknown>;
  readOnly?: boolean;
  source?: "internal" | "startgg";
  order?: number;
}

/** Tournoi interne fictif : équipes « Équipe 1…n » (seed = numéro), 2 joueurs chacune. */
function seedStage({
  format = "single_elimination",
  teams,
  settings = { bestOf: 1, seeding: "auto", stations: null, qualifiers: null, finalBestOf: null },
  readOnly = false,
  source = "internal",
  order = 1,
}: Setup): string {
  const tournamentId = repo.id("tournament");
  const gameId = repo.id("game");
  repo.tournaments.set(tournamentId, { id: tournamentId, gameId, source, readOnly });
  repo.statistics.set(gameId, STATS);
  const stageId = repo.id("stage");
  repo.stages.set(stageId, { id: stageId, tournamentId, order, format, settings });
  for (let i = 1; i <= teams; i++) {
    const id = `team-${String(i).padStart(2, "0")}`;
    repo.teams.push({ id: `${tournamentId}-${id}`, tournamentId, name: `Équipe ${i}`, seed: i });
    for (const n of [1, 2])
      repo.members.push({ teamId: `${tournamentId}-${id}`, userId: `${id}-j${n}` });
  }
  return stageId;
}

const request = (
  method: "GET" | "POST",
  url: string,
  payload?: object,
  role: Role | null = "admin",
) => t.app.inject({ method, url, payload, cookies: role ? { sid: cookies[role] } : {} });

async function generate(stageId: string): Promise<StageMatchesView> {
  const res = await request("POST", `/stages/${stageId}/matches/generate`);
  expect(res.statusCode).toBe(201);
  return res.json();
}

const stage = async (stageId: string): Promise<StageMatchesView> =>
  (await request("GET", `/stages/${stageId}/matches`)).json();

/** Manches qui donnent la victoire à l'emplacement `winner` (scores 1-0 ou 0-1). */
const win = (winner: 0 | 1, bestOf = 1) =>
  Array.from({ length: Math.ceil(bestOf / 2) }, () => ({
    scores: winner === 0 ? [1, 0] : [0, 1],
  }));

const enter = (matchId: string, games: object[], role: Role | null = "admin") =>
  request("POST", `/matches/${matchId}/result`, { games }, role);

/** Le plus petit seed gagne, sauf si `pick` en décide autrement. */
type Pick = (match: MatchView) => 0 | 1;
const favourite: Pick = (m) => ((m.slots[0]!.seed ?? 99) < (m.slots[1]!.seed ?? 99) ? 0 : 1);

/** Joue toute l'étape par l'API ; vérifie à chaque résultat que le vainqueur avance. */
async function playAll(stageId: string, pick: Pick = favourite): Promise<StageMatchesView> {
  for (let guard = 0; guard < 100; guard++) {
    const view = await stage(stageId);
    const ready = view.matches.find((m) => m.state === "ready");
    if (!ready) return view;
    const winnerSlot = pick(ready);
    const res = await enter(ready.id, win(winnerSlot, ready.bestOf));
    expect(res.statusCode, res.body).toBe(201);
    const { match, updated } = res.json() as { match: MatchView; updated: MatchView[] };
    const winnerId = ready.slots[winnerSlot]!.participantId!;
    expect(match).toMatchObject({ status: "done", state: "done", winnerId });
    expect(match.startedAt).not.toBeNull();
    // Un reset devenu inutile est réécrit (skipped) sans recevoir de participant
    const advanced = updated.filter((m) => m.id !== ready.id && m.state !== "skipped");
    const isLast = advanced.length === 0;
    if (!isLast) {
      expect(advanced.some((m) => m.slots.some((s) => s.participantId === winnerId))).toBe(true);
    }
  }
  throw new Error("Étape jamais terminée");
}

const teamId = (stageId: string, n: number) =>
  `${repo.stages.get(stageId)!.tournamentId}-team-${String(n).padStart(2, "0")}`;

describe("POST /stages/:stageId/matches/generate", () => {
  it("génère l'arbre d'élimination simple, par tête de série", async () => {
    const stageId = seedStage({ teams: 8 });
    const view = await generate(stageId);
    expect(view.matches).toHaveLength(7);
    expect(view.matches.filter((m) => m.round === 1).map((m) => m.state)).toEqual(
      Array(4).fill("ready"),
    );
    expect(view.matches[0]!.slots.map((s) => s.seed)).toEqual([1, 8]);
    expect(view.matches.every((m) => m.status === "scheduled")).toBe(true);
  });

  it("résout les exempts : statut done, sans manche, le participant avance", async () => {
    const stageId = seedStage({ teams: 5 });
    const view = await generate(stageId);
    const byes = view.matches.filter((m) => m.state === "bye");
    expect(byes).toHaveLength(3);
    expect(byes.every((m) => m.status === "done" && m.games.length === 0)).toBe(true);
    const round2 = view.matches.filter((m) => m.round === 2).flatMap((m) => m.slots);
    expect(
      round2
        .map((s) => s.seed)
        .filter((s) => s !== null)
        .sort(),
    ).toEqual([1, 2, 3]);
  });

  it("applique le BO de l'étape et celui de la finale", async () => {
    const stageId = seedStage({
      teams: 4,
      settings: { bestOf: 3, finalBestOf: 5, seeding: "auto", stations: null, qualifiers: null },
    });
    const view = await generate(stageId);
    expect(view.matches.map((m) => [m.round, m.bestOf])).toEqual([
      [1, 3],
      [1, 3],
      [2, 5],
    ]);
  });

  it("refuse une seconde génération (409)", async () => {
    const stageId = seedStage({ teams: 4 });
    await generate(stageId);
    const res = await request("POST", `/stages/${stageId}/matches/generate`);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("Les matchs de cette étape sont déjà générés.");
  });

  it.each([
    ["format non pris en charge", { teams: 4, format: "round_robin" as const }, /poules/],
    ["tournoi en lecture seule", { teams: 4, readOnly: true }, /lecture seule/],
    ["tournoi importé", { teams: 4, source: "startgg" as const }, /importé/],
    ["étape suivante", { teams: 4, order: 2 }, /première étape/],
    ["moins de 2 équipes", { teams: 1 }, /au moins 2 participants/],
  ])("refuse : %s (409)", async (_, setup, message) => {
    const res = await request("POST", `/stages/${seedStage(setup)}/matches/generate`);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(message);
  });

  it("404 pour une étape inconnue", async () => {
    expect((await request("POST", "/stages/inconnue/matches/generate")).statusCode).toBe(404);
  });
});

describe("élimination simple jouée entièrement par l'API", () => {
  it("8 équipes : chaque vainqueur avance, le champion est connu, aucun match bloqué", async () => {
    const stageId = seedStage({ teams: 8 });
    await generate(stageId);
    const view = await playAll(stageId);
    expect(view.championId).toBe(teamId(stageId, 1));
    expect(view.matches.every((m) => m.status === "done" && m.state === "done")).toBe(true);
  });

  it("5 équipes : les exempts avancent sans résultat saisi", async () => {
    const stageId = seedStage({ teams: 5 });
    await generate(stageId);
    const view = await playAll(stageId);
    expect(view.championId).toBe(teamId(stageId, 1));
    const played = view.matches.filter((m) => m.state === "done");
    expect(played).toHaveLength(4); // 5 équipes → 4 matchs joués
    expect(view.matches.every((m) => m.status === "done")).toBe(true);
    expect(repo.state.events).toHaveLength(4);
  });
});

describe("élimination double jouée entièrement par l'API", () => {
  const settings = { bestOf: 1, seeding: "auto", stations: null, qualifiers: null };

  it("8 équipes : le perdant descend, grande finale gagnée par le bracket des perdants → reset", async () => {
    const stageId = seedStage({ format: "double_elimination", teams: 8, settings });
    const generated = await generate(stageId);
    expect(generated.matches.filter((m) => m.bracket === "grand_final")).toHaveLength(2);

    // Premier match : le perdant apparaît dans le bracket des perdants
    const first = generated.matches[0]!;
    const res = await enter(first.id, win(0));
    const loserId = first.slots[1]!.participantId;
    const dropped = (res.json().updated as MatchView[]).find((m) => m.bracket === "losers");
    expect(dropped?.slots.some((s) => s.participantId === loserId)).toBe(true);

    // Le champion du bracket des perdants gagne la grande finale, puis le reset
    const view = await playAll(stageId, (m) => (m.bracket === "grand_final" ? 1 : favourite(m)));
    const [final, reset] = view.matches.filter((m) => m.bracket === "grand_final");
    expect(final!.state).toBe("done");
    expect(reset!.state).toBe("done");
    expect(view.championId).toBe(reset!.winnerId);
    expect(view.championId).not.toBeNull();
    expect(view.matches.every((m) => m.status === "done")).toBe(true);
  });

  it("8 équipes : le champion des gagnants remporte la grande finale, le reset n'a pas lieu", async () => {
    const stageId = seedStage({ format: "double_elimination", teams: 8, settings });
    await generate(stageId);
    const view = await playAll(stageId);
    const reset = view.matches.find((m) => m.bracket === "grand_final" && m.bracketRound === 2)!;
    expect(reset).toMatchObject({ state: "skipped", status: "done", games: [] });
    expect(view.championId).toBe(teamId(stageId, 1));
    // 14 matchs joués : 7 gagnants + 6 perdants + grande finale
    expect(view.matches.filter((m) => m.state === "done")).toHaveLength(14);
  });

  it("sans reset dans les réglages : pas de match de reset", async () => {
    const stageId = seedStage({
      format: "double_elimination",
      teams: 4,
      settings: { ...settings, grandFinalReset: false },
    });
    const view = await generate(stageId);
    expect(view.matches.filter((m) => m.bracket === "grand_final")).toHaveLength(1);
  });

  it("6 équipes : exempts dans les deux brackets, l'étape se termine", async () => {
    const stageId = seedStage({ format: "double_elimination", teams: 6, settings });
    await generate(stageId);
    const view = await playAll(stageId, (m) => (m.bracket === "grand_final" ? 1 : favourite(m)));
    expect(view.championId).not.toBeNull();
    expect(view.matches.every((m) => m.status === "done")).toBe(true);
    expect(view.matches.some((m) => m.bracket === "losers" && m.state === "bye")).toBe(true);
  });
});

describe("POST /matches/:id/result : règles du BO", () => {
  async function firstMatch(bestOf: number) {
    const stageId = seedStage({
      teams: 4,
      settings: { bestOf, finalBestOf: null, seeding: "auto", stations: null, qualifiers: null },
    });
    return (await generate(stageId)).matches[0]!;
  }

  it.each([
    [1, [[5, 3]], [1, 0]],
    [
      3,
      [
        [1, 0],
        [0, 1],
        [2, 1],
      ],
      [2, 1],
    ],
    [
      3,
      [
        [0, 1],
        [0, 1],
      ],
      [0, 2],
    ],
    [
      5,
      [
        [1, 0],
        [1, 0],
        [1, 0],
      ],
      [3, 0],
    ],
    [
      5,
      [
        [1, 0],
        [0, 1],
        [1, 0],
        [0, 1],
        [0, 1],
      ],
      [2, 3],
    ],
  ])("BO%i valide %j → %j", async (bestOf, scores, won) => {
    const match = await firstMatch(bestOf);
    const res = await enter(
      match.id,
      scores.map((s) => ({ scores: s })),
    );
    expect(res.statusCode).toBe(201);
    const body = res.json().match as MatchView;
    expect(body.slots.map((s) => s.score)).toEqual(won);
    expect(body.games.map((g) => g.scores)).toEqual(scores);
  });

  it.each([
    ["match incomplet", 3, [[1, 0]], "games", /Match incomplet : 1-0 en BO3/],
    [
      "manche en trop",
      1,
      [
        [1, 0],
        [0, 1],
      ],
      "games.1",
      /au plus/,
    ],
    [
      "manche après la victoire",
      3,
      [
        [1, 0],
        [1, 0],
        [0, 1],
      ],
      "games.2",
      /déjà gagné/,
    ],
    [
      "égalité",
      3,
      [
        [1, 0],
        [2, 2],
      ],
      "games.1",
      /égalité 2-2/,
    ],
    ["score négatif", 1, [[-1, 0]], "games.0", /entiers positifs/],
    ["score non entier", 1, [[1.5, 0]], "games.0", /entiers positifs/],
  ])("400 : %s", async (_, bestOf, scores, field, message) => {
    const match = await firstMatch(bestOf);
    const res = await enter(
      match.id,
      scores.map((s) => ({ scores: s })),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([{ field, message: expect.stringMatching(message) }]);
    expect(repo.state.events).toHaveLength(0);
  });

  it("400 : corps invalide (zod), une erreur par champ", async () => {
    const match = await firstMatch(1);
    const res = await request("POST", `/matches/${match.id}/result`, {
      games: [{ scores: [1], extra: true }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors.map((e: { field: string }) => e.field)).toEqual(
      expect.arrayContaining(["games.0.scores", "games.0.extra"]),
    );
    expect((await request("POST", `/matches/${match.id}/result`, { games: [] })).statusCode).toBe(
      400,
    );
  });
});

describe("POST /matches/:id/result : statistiques", () => {
  let match: MatchView;
  beforeEach(async () => {
    match = (await generate(seedStage({ teams: 4 }))).matches[0]!;
  });
  const player = () => `${match.slots[1]!.participantId!.split("-").slice(-2).join("-")}-j2`;

  it("enregistre des statistiques valides des trois types", async () => {
    const stats = { kills: 27, carte: "Mirage", mvp: player() };
    const res = await enter(match.id, [{ scores: [1, 0], stats }]);
    expect(res.statusCode).toBe(201);
    expect(res.json().match.games).toEqual([{ number: 1, scores: [1, 0], winnerSlot: 0, stats }]);
  });

  it.each([
    ["clé inconnue", { kils: 3 }, /Statistique inconnue : « kils »/],
    ["choix invalide", { carte: "Inferno" }, /n'est pas dans la liste/],
    ["joueur hors match", { mvp: "team-02-j1" }, /ne participe pas à ce match/],
    ["nombre négatif", { kills: -1 }, /nombre positif/],
  ])("400 : %s", async (_, stats, message) => {
    const res = await enter(match.id, [{ scores: [1, 0], stats }]);
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([
      { field: "games.0.stats", message: expect.stringMatching(message) },
    ]);
    expect(repo.state.matches.find((m) => m.id === match.id)!.games).toEqual([]);
  });
});

describe("POST /matches/:id/result : refus", () => {
  it("404 pour un match inconnu", async () => {
    const res = await enter("inconnu", win(0));
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe("Match introuvable.");
  });

  it("409 pour un match déjà terminé, en renvoyant au recalcul (#49)", async () => {
    const [match] = (await generate(seedStage({ teams: 4 }))).matches;
    expect((await enter(match!.id, win(0))).statusCode).toBe(201);
    const res = await enter(match!.id, win(1));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/issue #49/);
  });

  it("409 pour un emplacement encore vide", async () => {
    const view = await generate(seedStage({ teams: 4 }));
    const final = view.matches.find((m) => m.round === 2)!;
    const res = await enter(final.id, win(0));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/attend encore un participant/);
  });

  it("409 pour un exempt", async () => {
    const view = await generate(seedStage({ teams: 3 }));
    const bye = view.matches.find((m) => m.state === "bye")!;
    const res = await enter(bye.id, win(0));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/exempt/);
  });

  it("409 pour un tournoi passé en lecture seule", async () => {
    const stageId = seedStage({ teams: 4 });
    const [match] = (await generate(stageId)).matches;
    repo.tournaments.get(repo.stages.get(stageId)!.tournamentId)!.readOnly = true;
    const res = await enter(match!.id, win(0));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/lecture seule/);
  });

  it("409 pour un format non pris en charge", async () => {
    const stageId = seedStage({ teams: 4, format: "round_robin" });
    repo.state.matches.push({
      id: "match-poule",
      stageId,
      round: 1,
      number: 1,
      bestOf: 1,
      status: "scheduled",
      scheduledAt: null,
      startedAt: null,
      slots: [],
      games: [],
    });
    const res = await enter("match-poule", win(0));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/poules.*pas encore pris en charge/);
  });

  it("401 sans session, 403 pour un joueur ou un spectateur, sur toutes les routes", async () => {
    const stageId = seedStage({ teams: 4 });
    const [match] = (await generate(stageId)).matches;
    const routes: ["GET" | "POST", string, object?][] = [
      ["POST", `/stages/${stageId}/matches/generate`],
      ["GET", `/stages/${stageId}/matches`],
      ["GET", `/matches/${match!.id}`],
      ["POST", `/matches/${match!.id}/result`, { games: win(0) }],
    ];
    for (const [method, url, payload] of routes) {
      expect((await request(method, url, payload, null)).statusCode).toBe(401);
      expect((await request(method, url, payload, "player")).statusCode).toBe(403);
      expect((await request(method, url, payload, "spectator")).statusCode).toBe(403);
    }
    expect(repo.state.events).toHaveLength(0);
  });
});

describe("historique, audit et atomicité", () => {
  it("crée un ResultEvent ENTERED et une entrée d'audit avec acteur, cible, avant et après", async () => {
    const stageId = seedStage({ teams: 4 });
    const [match] = (await generate(stageId)).matches;
    const res = await enter(match!.id, [{ scores: [13, 9], stats: { carte: "Dust2" } }]);
    expect(res.statusCode).toBe(201);
    const winnerId = match!.slots[0]!.participantId;

    expect(repo.state.events).toEqual([
      expect.objectContaining({
        matchId: match!.id,
        actorId: adminId,
        type: "ENTERED",
        source: "INTERNAL",
        payload: expect.objectContaining({ winnerId, gamesWon: [1, 0] }),
      }),
    ]);

    const audit = await request("GET", `/audit?target=match:${match!.id}`);
    const [entry] = audit.json();
    expect(entry).toMatchObject({
      actorId: adminId,
      action: "score.entered",
      target: `match:${match!.id}`,
      before: { status: "scheduled", slots: [{ score: null }, { score: null }] },
      after: {
        status: "done",
        winnerId,
        gamesWon: [1, 0],
        slots: [{ score: 1 }, { score: 0 }],
        games: [{ number: 1, scores: [13, 9], winnerSlot: 0, stats: { carte: "Dust2" } }],
      },
    });
    expect(entry.after.advanced).toHaveLength(1);
  });

  it("si l'audit échoue, rien n'est enregistré (ni manche, ni arbre, ni ResultEvent)", async () => {
    const stageId = seedStage({ teams: 4 });
    const [match] = (await generate(stageId)).matches;
    const before = structuredClone(repo.state);
    vi.spyOn(AuditService.prototype, "record").mockRejectedValueOnce(new Error("panne simulée"));

    const res = await enter(match!.id, win(0));
    expect(res.statusCode).toBe(500);
    expect(repo.state).toEqual(before);
    expect(t.prisma.auditRows).toHaveLength(0);

    // Rien n'est resté à moitié écrit : la saisie suivante passe normalement
    expect((await enter(match!.id, win(0))).statusCode).toBe(201);
  });

  it("deux saisies simultanées d'une même étape : aucune mise à jour perdue", async () => {
    const stageId = seedStage({ teams: 4 });
    const [a, b] = (await generate(stageId)).matches;
    const [ra, rb] = await Promise.all([enter(a!.id, win(0)), enter(b!.id, win(0))]);
    expect([ra.statusCode, rb.statusCode]).toEqual([201, 201]);
    const final = (await stage(stageId)).matches.find((m) => m.round === 2)!;
    expect(final.slots.map((s) => s.seed)).toEqual([1, 2]);
    expect(final.state).toBe("ready");
  });

  it("deux saisies simultanées du même match : une seule passe, l'autre 409", async () => {
    const [match] = (await generate(seedStage({ teams: 4 }))).matches;
    const codes = (await Promise.all([enter(match!.id, win(0)), enter(match!.id, win(1))])).map(
      (r) => r.statusCode,
    );
    expect(codes.sort()).toEqual([201, 409]);
    expect(repo.state.events).toHaveLength(1);
  });
});

describe("lecture", () => {
  it("GET /matches/:id renvoie le match, ses manches et son état", async () => {
    const [match] = (await generate(seedStage({ teams: 4 }))).matches;
    await enter(match!.id, [{ scores: [2, 1], stats: { kills: 4 } }]);
    const res = await request("GET", `/matches/${match!.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: match!.id,
      state: "done",
      status: "done",
      winnerId: match!.slots[0]!.participantId,
      games: [{ scores: [2, 1], stats: { kills: 4 } }],
    });
    expect((await request("GET", "/matches/inconnu")).statusCode).toBe(404);
  });

  it("GET /stages/:id/matches : vide avant génération, 404 si inconnue", async () => {
    const stageId = seedStage({ teams: 4 });
    expect(await stage(stageId)).toEqual({
      stageId,
      format: "single_elimination",
      championId: null,
      matches: [],
    });
    expect((await request("GET", "/stages/inconnue/matches")).statusCode).toBe(404);
  });
});

describe("OpenAPI", () => {
  it("documente les quatre routes avec leurs codes de réponse", () => {
    const doc = createOpenApiDocument(t.app);
    const routes = {
      "/stages/{stageId}/matches/generate": ["post", ["201", "401", "403", "404", "409"]],
      "/stages/{stageId}/matches": ["get", ["200", "401", "403", "404", "409"]],
      "/matches/{id}": ["get", ["200", "401", "403", "404"]],
      "/matches/{id}/result": ["post", ["201", "400", "401", "403", "404", "409"]],
    } as const;
    for (const [path, [method, codes]] of Object.entries(routes)) {
      const operation = doc.paths[path]?.[method];
      expect(operation, path).toBeDefined();
      expect(Object.keys(operation!.responses).sort()).toEqual([...codes].sort());
      expect(operation!.summary).toBeTruthy();
    }
    expect(doc.paths["/matches/{id}/result"]?.post?.requestBody).toBeDefined();
  });
});
