/**
 * Garde-fou de génération (#31) sur les deux routes de génération de la première phase
 * (#35 : POST /stages/:id/matches/generate ; #43 : POST /stages/:id/generate) : une équipe
 * acceptée incomplète bloque la génération (409 avec la liste) ; sans équipe incomplète, la
 * génération est inchangée. Le filtre des équipes en attente (requête Prisma) est vérifié sur
 * PostgreSQL par teams.postgres.test.ts.
 */
import type { Role } from "@lislestart/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password";
import { MatchesRepository } from "../src/matches/matches.repository";
import { BracketPredictionsRepository } from "../src/predictions/bracket-predictions.repository";
import { MatchPredictionsRepository } from "../src/predictions/match-predictions.repository";
import { QualificationRepository } from "../src/qualification/qualification.repository";
import { MemoryBracketPredictionsRepository } from "./memory-bracket-predictions";
import { MemoryMatchPredictionsRepository } from "./memory-match-predictions";
import { MemoryMatchesRepository } from "./memory-matches";
import { MemoryQualificationRepository } from "./memory-qualification";
import { createTestApp, type TestApp } from "./support";

let t: TestApp;
let repo: MemoryMatchesRepository;
let admin: string;

beforeEach(async () => {
  repo = new MemoryMatchesRepository();
  t = await createTestApp([], {}, [
    [MatchesRepository, repo],
    [QualificationRepository, new MemoryQualificationRepository(repo)],
    [MatchPredictionsRepository, new MemoryMatchPredictionsRepository(repo)],
    [BracketPredictionsRepository, new MemoryBracketPredictionsRepository(repo)],
  ]);
  repo.auditSink = t.prisma;
  const user = await t.users.create({
    email: "admin@example.test",
    displayName: "Admin Fictif",
    passwordHash: await hashPassword("mot de passe de test"),
    role: "admin" as Role,
  });
  admin = await t.sessions.create(user.id);
});

afterEach(async () => {
  await t.app.close();
});

const SETTINGS = {
  bestOf: 1,
  seeding: "auto",
  stations: null,
  qualifiers: null,
  finalBestOf: null,
};

/** Tournoi interne fictif à 4 équipes, une phase d'élimination simple. */
function seed(): { tournamentId: string; stageId: string } {
  const tournamentId = repo.id("tournament");
  repo.tournaments.set(tournamentId, {
    id: tournamentId,
    gameId: "jeu",
    source: "internal",
    readOnly: false,
  });
  const stageId = repo.id("stage");
  repo.stages.set(stageId, {
    id: stageId,
    tournamentId,
    order: 1,
    format: "single_elimination",
    settings: SETTINGS,
  });
  for (let i = 1; i <= 4; i += 1) {
    repo.teams.push({
      id: `${tournamentId}-equipe-${i}`,
      tournamentId,
      name: `Équipe Fictive ${i}`,
      seed: i,
    });
  }
  return { tournamentId, stageId };
}

const routes = (stageId: string) => [
  `/stages/${stageId}/matches/generate`,
  `/stages/${stageId}/generate`,
];

describe("garde-fou : équipe acceptée incomplète", () => {
  it.each([0, 1])("route %#: 409 incomplete_teams avec la liste, aucun match créé", async (i) => {
    const { tournamentId, stageId } = seed();
    const incomplete = [
      { id: `${tournamentId}-equipe-3`, name: "Équipe Fictive 3", starters: 1, required: 2 },
    ];
    repo.incomplete.set(tournamentId, incomplete);
    const res = await t.app.inject({
      method: "POST",
      url: routes(stageId)[i]!,
      payload: {},
      cookies: { sid: admin },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "incomplete_teams", teams: incomplete });
    expect(res.json().message).toContain("titulaires");
    expect(repo.state.matches).toHaveLength(0);
  });

  it.each([0, 1])("route %#: équipes complètes et acceptées → génération inchangée", async (i) => {
    const { stageId } = seed();
    const res = await t.app.inject({
      method: "POST",
      url: routes(stageId)[i]!,
      payload: {},
      cookies: { sid: admin },
    });
    expect(res.statusCode).toBeLessThan(300);
    expect(repo.state.matches.length).toBeGreaterThan(0);
  });
});
