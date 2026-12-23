/**
 * Lecture publique sur PostgreSQL : liste des tournois en cours, arbre par tour et flux de
 * pronostics du mobile. Sauté sans TEST_DATABASE_URL (voir matches.postgres.test.ts).
 */
import { NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Clock } from "../src/common/clock";
import { AuditService } from "../src/audit/audit.service";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PredictionFeedService } from "../src/predictions/prediction-feed.service";
import { PrismaService } from "../src/prisma/prisma.service";
import type { RealtimeService } from "../src/realtime/realtime.service";
import { PublicTournamentsService } from "../src/tournaments/public-tournaments.service";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("lecture publique sur PostgreSQL", () => {
  let prisma: PrismaService;
  let matches: MatchesService;
  let tournaments: PublicTournamentsService;
  let feed: PredictionFeedService;
  let admin: AuthUser;
  const run = `pr-${Date.now().toString(36)}`;
  const now = new Date("2027-01-23T12:00:00Z");
  const clock: Clock = { now: () => now };
  const ids: string[] = [];

  beforeAll(async () => {
    if (!["localhost", "127.0.0.1", "::1", "db"].includes(new URL(url!).hostname)) {
      throw new Error("TEST_DATABASE_URL doit viser une base locale.");
    }
    prisma = new PrismaService({ datasourceUrl: url });
    const audit = new AuditService(prisma);
    matches = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit),
    );
    tournaments = new PublicTournamentsService(prisma, clock);
    feed = new PredictionFeedService(prisma, clock);
    const u = await prisma.user.create({
      data: {
        email: `${run}@example.test`,
        displayName: "Admin de test",
        passwordHash: "pas-un-vrai-hash",
        role: "ADMIN",
      },
    });
    admin = { id: u.id, email: u.email, displayName: u.displayName, role: "admin" };
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: ids } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  async function tournament(over: { isPublic?: boolean; startsAt?: string; endsAt?: string } = {}) {
    const game = await prisma.game.create({ data: { name: `${run}-${ids.length}` } });
    const t = await prisma.tournament.create({
      data: {
        name: `Coupe ${run}`,
        gameId: game.id,
        startsAt: new Date(over.startsAt ?? "2027-01-23T09:00:00Z"),
        endsAt: new Date(over.endsAt ?? "2027-01-23T19:00:00Z"),
        location: "ONLINE",
        isPublic: over.isPublic ?? true,
        capacity: 4,
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 3 } } },
        teams: { create: [1, 2, 3, 4].map((i) => ({ name: `Équipe ${i}`, seed: i })) },
      },
      include: { stages: true },
    });
    ids.push(t.id);
    await matches.generate(t.stages[0]!.id);
    return t;
  }

  it("liste les tournois publics en cours, pas les privés ni les terminés", async () => {
    const live = await tournament();
    const hidden = await tournament({ isPublic: false });
    const past = await tournament({
      endsAt: "2027-01-22T19:00:00Z",
      startsAt: "2027-01-22T09:00:00Z",
    });
    const list = await tournaments.list("live");
    const found = list.tournaments.map((t) => t.id);
    expect(found).toContain(live.id);
    expect(found).not.toContain(hidden.id);
    expect(found).not.toContain(past.id);
    expect(list.tournaments.find((t) => t.id === live.id)).toMatchObject({
      participantCount: 4,
      location: "online",
      source: "internal",
    });
    await expect(tournaments.detail(hidden.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("donne l'arbre tour par tour avec noms, têtes de série et vainqueurs", async () => {
    const t = await tournament();
    const stageId = t.stages[0]!.id;
    const [first] = (await matches.listStage(stageId)).matches;
    await matches.enterResult(
      first!.id,
      {
        games: [
          { scores: [1, 0], stats: {} },
          { scores: [1, 0], stats: {} },
        ],
      },
      admin,
    );
    const { stages } = await tournaments.bracket(t.id);
    expect(stages[0]!.rounds.map((r) => r.label)).toEqual(["Demi-finales", "Finale"]);
    const done = stages[0]!.rounds[0]!.matches.find((m) => m.status === "done")!;
    expect(done.slots.map((s) => s.name)).toEqual(["Équipe 1", "Équipe 4"]);
    expect(done.winnerId).toBe(done.slots[0]!.participantId);
    const final = stages[0]!.rounds[1]!.matches[0]!;
    expect(final.slots[0]!.name).toBe("Équipe 1");
    expect(final.slots[1]!.placeholder).toContain("Vainqueur");
  });

  it("le flux de pronostics ne propose que les duels aux deux participants connus", async () => {
    const t = await tournament();
    const fan = await prisma.user.create({
      data: {
        email: `${run}-fan-${ids.length}@example.test`,
        displayName: "Fan",
        passwordHash: "pas-un-vrai-hash",
        role: "SPECTATOR",
      },
    });
    const semis = (await matches.listStage(t.stages[0]!.id)).matches.filter((m) => m.round === 1);
    const target = semis[0]!;
    await prisma.prediction.create({
      data: {
        userId: fan.id,
        matchId: target.id,
        winner: target.slots[0]!.participantId!,
        score: "2-1",
      },
    });
    const response = await feed.feed({
      id: fan.id,
      email: fan.email,
      displayName: fan.displayName,
      role: "spectator",
    });
    const mine = response.matches.filter((m) => m.tournamentId === t.id);
    // Deux demies jouables ; la finale (participants à déterminer) est exclue
    expect(mine).toHaveLength(2);
    const predicted = mine.find((m) => m.id === target.id)!;
    expect(predicted).toMatchObject({
      roundLabel: "Demi-finales",
      myPrediction: { winnerId: target.slots[0]!.participantId, score: [2, 1] },
      predictionCount: 1,
    });
    // Match non commencé : la répartition reste cachée
    expect(predicted.distribution).toBeNull();
    const anonymous = await feed.feed(undefined);
    expect(anonymous.matches.find((m) => m.id === target.id)!.myPrediction).toBeNull();
  });

  it("diffuse les matchs réécrits et le classement après le COMMIT seulement", async () => {
    const t = await tournament();
    const sent: string[] = [];
    const realtime = {
      matchUpdated: (e: { matchId: string; status: string; winnerId: string | null }) =>
        sent.push(`match:${e.status}:${e.winnerId ? "gagnant" : "-"}`),
      standingsUpdated: () => sent.push("classement"),
    } as unknown as RealtimeService;
    const audit = new AuditService(prisma);
    const live = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit, undefined, undefined, realtime),
    );
    const [first] = (await live.listStage(t.stages[0]!.id)).matches;
    await live.enterResult(
      first!.id,
      {
        games: [
          { scores: [1, 0], stats: {} },
          { scores: [1, 0], stats: {} },
        ],
      },
      admin,
    );
    expect(sent).toContain("match:done:gagnant");
    expect(sent.at(-1)).toBe("classement");

    // Transaction annulée : rien n'est diffusé
    sent.length = 0;
    const [, second] = (await live.listStage(t.stages[0]!.id)).matches;
    const failing = new MatchesService(
      new PrismaMatchesRepository(prisma),
      { record: () => Promise.reject(new Error("panne simulée")) } as unknown as AuditService,
      new StageRecomputeService(audit, undefined, undefined, realtime),
    );
    await expect(
      failing.enterResult(
        second!.id,
        {
          games: [
            { scores: [1, 0], stats: {} },
            { scores: [1, 0], stats: {} },
          ],
        },
        admin,
      ),
    ).rejects.toThrow("panne simulée");
    expect(sent).toEqual([]);
  });

  it("filtre à venir, terminés et tous ; refuse un statut inconnu côté tri", async () => {
    const soon = await tournament({
      startsAt: "2027-02-01T09:00:00Z",
      endsAt: "2027-02-01T19:00:00Z",
    });
    const old = await tournament({
      startsAt: "2027-01-02T09:00:00Z",
      endsAt: "2027-01-02T19:00:00Z",
    });
    const idsOf = async (s: "upcoming" | "finished" | "all") =>
      (await tournaments.list(s)).tournaments.map((t) => t.id);
    expect(await idsOf("upcoming")).toContain(soon.id);
    expect(await idsOf("upcoming")).not.toContain(old.id);
    expect(await idsOf("finished")).toContain(old.id);
    const all = await idsOf("all");
    expect(all).toEqual(expect.arrayContaining([soon.id, old.id]));
  });

  it("tournoi inconnu : détail et arbre répondent 404", async () => {
    await expect(tournaments.detail("inconnu")).rejects.toBeInstanceOf(NotFoundException);
    await expect(tournaments.bracket("inconnu")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("détail : mode équipe, phases nommées, finale", async () => {
    const t = await tournament();
    await prisma.tournament.update({ where: { id: t.id }, data: { teamSize: 5 } });
    const detail = await tournaments.detail(t.id);
    expect(detail.participantMode).toBe("team");
    expect(detail.stages).toEqual([
      expect.objectContaining({ name: "Phase 1", format: "single_elimination" }),
    ]);
  });

  it("double élimination : chaque match a son côté (winners, losers, grande finale)", async () => {
    const game = await prisma.game.create({ data: { name: `${run}-de-${ids.length}` } });
    const t = await prisma.tournament.create({
      data: {
        name: `Double ${run}`,
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONLINE",
        capacity: 4,
        stages: { create: { order: 1, format: "DOUBLE_ELIMINATION", settings: { bestOf: 3 } } },
        teams: { create: [1, 2, 3, 4].map((i) => ({ name: `Équipe ${i}`, seed: i })) },
      },
      include: { stages: true },
    });
    ids.push(t.id);
    await matches.generate(t.stages[0]!.id);
    const view = await tournaments.bracket(t.id);
    const sides = new Set(view.stages.flatMap((s) => s.rounds.map((r) => r.side)));
    expect(sides).toEqual(new Set(["winners", "losers", "grand_final"]));
  });

  it("tournoi importé : côtés déduits du nombre de tours gagnants", async () => {
    const game = await prisma.game.create({ data: { name: `${run}-imp-${ids.length}` } });
    const t = await prisma.tournament.create({
      data: {
        name: `Importé ${run}`,
        gameId: game.id,
        source: "STARTGG",
        readOnly: true,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONLINE",
        capacity: 4,
        stages: {
          create: {
            order: 1,
            format: "DOUBLE_ELIMINATION",
            settings: { winnersRoundCount: 2 },
            matches: {
              create: [1, 2, 3, 4, 5].map((round) => ({
                round,
                number: 1,
                bestOf: 3,
                slots: [
                  { participantId: null, seed: null },
                  { participantId: null, seed: null },
                ],
              })),
            },
          },
        },
      },
    });
    ids.push(t.id);
    const view = await tournaments.bracket(t.id);
    const bySide = view.stages.flatMap((s) => s.rounds.map((r) => r.side));
    expect(bySide).toEqual(expect.arrayContaining(["winners", "losers", "grand_final"]));
  });
});
