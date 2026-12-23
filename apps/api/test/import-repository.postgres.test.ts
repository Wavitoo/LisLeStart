/**
 * Dépôt d'import sur PostgreSQL : création d'un tournoi importé, état de synchronisation, mises à
 * jour, purge et doublon (source, identifiant externe). Sauté sans TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DuplicateImportError,
  PrismaImportRepository,
} from "../src/connectors/import/import.repository";
import { PrismaService } from "../src/prisma/prisma.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("dépôt d'import sur PostgreSQL", () => {
  let prisma: PrismaService;
  let repo: PrismaImportRepository;
  const run = `ir-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];

  beforeAll(() => {
    if (!["localhost", "127.0.0.1", "::1", "db"].includes(new URL(url!).hostname)) {
      throw new Error("TEST_DATABASE_URL doit viser une base locale.");
    }
    prisma = new PrismaService({ datasourceUrl: url });
    repo = new PrismaImportRepository(prisma);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.statDefinition.deleteMany({ where: { game: { name: { startsWith: run } } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  const slot = (id: string | null, seed: number | null) => ({
    participantId: id,
    seed,
    score: null,
    isBye: false,
    from: null,
    fromResult: null,
  });

  it("importe un tournoi complet puis relit son état", async () => {
    const externalId = `${run}-ext`;
    const created = await repo.transaction(async (tx) => {
      const game = await tx.findOrCreateGame(`${run} Jeu`);
      expect(game.created).toBe(true);
      const again = await tx.findOrCreateGame(`${run} JEU`);
      expect(again).toEqual({ id: game.id, created: false });

      const skipped = await tx.ensureChoiceStatistics(
        game.id,
        [
          { key: "perso", label: "Personnage", choices: ["A", "B", "C"] },
          { key: "perso", label: "Personnage", choices: ["B", "D"] },
        ],
        3,
      );
      expect(skipped).toEqual([]);
      await tx.db.statDefinition.create({
        data: { gameId: game.id, key: "kills", label: "Kills", kind: "NUMBER", choices: [] },
      });
      expect(
        await tx.ensureChoiceStatistics(
          game.id,
          [{ key: "kills", label: "Kills", choices: ["x"] }],
          3,
        ),
      ).toEqual(["kills"]);

      const id = await tx.createTournament({
        name: `${run} Open`,
        gameId: game.id,
        source: "STARTGG",
        externalId,
        sourceSlug: "open",
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONLINE",
        teamSize: 1,
        capacity: 4,
        description: "",
      });
      const teams = await tx.createTeams(id, [
        { externalId: "t1", name: "Alpha", seed: 1 },
        { externalId: "t2", name: "Bravo", seed: null },
      ]);
      expect(await tx.createTeams(id, [])).toEqual(teams);
      const stageId = await tx.createStage(id, {
        order: 1,
        format: "single_elimination",
        externalId: "p1",
        settings: { bestOf: 3 },
      });
      const matches = await tx.createMatches(stageId, [
        {
          externalId: "m1",
          round: 1,
          number: 1,
          bestOf: 3,
          status: "scheduled",
          scheduledAt: null,
          startedAt: null,
          slots: [slot(teams.get("t1")!, 1), slot(teams.get("t2")!, null)],
        },
        {
          externalId: "m2",
          round: 2,
          number: 1,
          bestOf: 3,
          status: "scheduled",
          scheduledAt: null,
          startedAt: null,
          slots: [slot(null, null), slot(null, null)],
        },
      ]);
      expect(await tx.createMatches(stageId, [])).toEqual(matches);
      return { id, game, teams, stageId, matches };
    });
    tournamentIds.push(created.id);

    const stat = await prisma.statDefinition.findFirstOrThrow({
      where: { gameId: created.game.id, key: "perso" },
    });
    expect(stat.choices).toEqual(["A", "B", "C"]);

    expect(await repo.findBySource("STARTGG", externalId)).toBe(created.id);
    expect(await repo.findBySource("STARTGG", "inconnu")).toBeNull();
    const record = await repo.findImported(created.id);
    expect(record).toMatchObject({
      source: "STARTGG",
      readOnly: true,
      game: { id: created.game.id },
    });
    expect(record!.teams.map((t) => t.name)).toEqual(["Alpha", "Bravo"]);
    expect(record!.stages[0]).toMatchObject({
      format: "single_elimination",
      settings: { bestOf: 3 },
    });

    const internal = await prisma.tournament.create({
      data: {
        name: `${run} interne`,
        gameId: created.game.id,
        startsAt: new Date("2027-02-01T09:00:00Z"),
        endsAt: new Date("2027-02-01T19:00:00Z"),
        location: "ONLINE",
        capacity: 2,
      },
    });
    tournamentIds.push(internal.id);
    expect(await repo.findImported(internal.id)).toBeNull();
    expect(await repo.findImported("inconnu")).toBeNull();

    await repo.transaction(async (tx) => {
      expect(await tx.lockTournament(created.id)).toMatchObject({
        id: created.id,
        source: "STARTGG",
        externalId,
      });
      expect(await tx.lockTournament("inconnu")).toBeNull();
      expect((await tx.teams(created.id)).map((t) => t.name)).toEqual(["Alpha", "Bravo"]);
      await tx.renameTeam(created.teams.get("t2")!, "Bravo 2");
      await tx.updateTournament(created.id, { name: `${run} Open 2`, sourceSlug: null });
      await tx.updateTeam(created.teams.get("t1")!, { seed: 2, sourceRemovedAt: new Date() });
      await tx.updateStageSettings(created.stageId, { bestOf: 5 });
      await tx.updateImportedMatch(created.matches.get("m1")!, {
        status: "live",
        slots: [slot(created.teams.get("t1")!, 2), slot(created.teams.get("t2")!, null)],
        round: 1,
      });
      await tx.updateImportedMatch(created.matches.get("m2")!, { bestOf: 5 });
    });

    const state = await repo.transaction((tx) => tx.syncState(created.id));
    expect(state.tournament.name).toBe(`${run} Open 2`);
    expect(state.stages[0]).toMatchObject({ externalId: "p1", settings: { bestOf: 5 } });
    expect(state.teams.map((t) => t.name)).toEqual(["Alpha", "Bravo 2"]);
    expect(state.teams[0]!.sourceRemovedAt).toBeInstanceOf(Date);
    expect(state.matches.find((m) => m.externalId === "m1")).toMatchObject({
      status: "live",
      predictions: 0,
      events: 0,
    });

    expect(await repo.transaction((tx) => tx.purgeCounts(created.id))).toEqual({
      stages: 1,
      teams: 2,
      matches: 2,
      games: 0,
      resultEvents: 0,
      predictions: 0,
      pickemQuestions: 0,
    });

    await repo.transaction((tx) => tx.deleteMatch(created.matches.get("m2")!));
    await expect(
      repo.transaction((tx) => tx.deleteMatch(created.matches.get("m2")!)),
    ).rejects.toThrow(/non supprimable/);

    await repo.transaction((tx) => tx.deleteTournament(created.id));
    expect(await repo.findImported(created.id)).toBeNull();
  });

  it("refuse un second import de la même source et du même identifiant", async () => {
    const game = await prisma.game.create({ data: { name: `${run} Doublon` } });
    const data = {
      name: `${run} Dup`,
      gameId: game.id,
      source: "STARTGG" as const,
      externalId: `${run}-dup`,
      sourceSlug: null,
      startsAt: new Date("2027-01-23T09:00:00Z"),
      endsAt: new Date("2027-01-23T19:00:00Z"),
      location: "ONLINE" as const,
      teamSize: 1,
      capacity: 2,
      description: "",
    };
    const id = await repo.transaction((tx) => tx.createTournament(data));
    tournamentIds.push(id);
    await expect(repo.transaction((tx) => tx.createTournament(data))).rejects.toBeInstanceOf(
      DuplicateImportError,
    );
    await expect(
      repo.transaction(async () => {
        throw new Error("autre panne");
      }),
    ).rejects.toThrow("autre panne");
  });
});
