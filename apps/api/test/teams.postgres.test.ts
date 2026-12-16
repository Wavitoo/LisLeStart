/**
 * Équipes et invitations (#31) sur un vrai PostgreSQL : verrous (tournoi puis équipe), mise à jour
 * conditionnelle de l'usage d'un lien, contraintes uniques, trigger de composition, filtre des
 * équipes à la génération, ROLLBACK. Ce que le dépôt en mémoire ne peut que simuler.
 *
 * Sauté sans TEST_DATABASE_URL (CI, `pnpm test` par défaut). Pour le lancer, sur une base LOCALE
 * migrée (jamais Neon : le test refuse tout hôte distant) :
 *
 *   docker compose up -d db
 *   export TEST_DATABASE_URL=postgresql://lislestart:change-me-local-only@localhost:5432/lislestart_test
 *   DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @lislestart/api exec prisma migrate deploy
 *   pnpm --filter @lislestart/api exec vitest run test/teams.postgres.test.ts
 *
 * Le journal d'audit étant en ajout seul, le test ne supprime que ses tournois et ses jeux ; ses
 * utilisateurs (fictifs, @example.test) restent, avec des identifiants uniques à chaque lancement.
 */
import { GoneException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { Clock } from "../src/common/clock";
import { PrismaMatchesRepository } from "../src/matches/matches.repository";
import { MatchesService } from "../src/matches/matches.service";
import { StageRecomputeService } from "../src/matches/stage-recompute.service";
import { PrismaService } from "../src/prisma/prisma.service";
import { PrismaRegistrationsRepository } from "../src/registrations/registrations.repository";
import { RegistrationsService } from "../src/registrations/registrations.service";
import { hashInvitationToken } from "../src/teams/invitation-token";
import { InvitationsService } from "../src/teams/invitations.service";
import { PrismaTeamsRepository } from "../src/teams/teams.repository";
import { TeamsService } from "../src/teams/teams.service";

const url = process.env.TEST_DATABASE_URL;

function assertLocal(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
    throw new Error(`TEST_DATABASE_URL doit viser une base locale (reçu : ${host}).`);
  }
}

class FixedClock extends Clock {
  now(): Date {
    return new Date("2027-01-10T12:00:00.000Z");
  }
}

describe.skipIf(!url)("équipes sur PostgreSQL", () => {
  let prisma: PrismaService;
  let audit: AuditService;
  let teams: TeamsService;
  let invitations: InvitationsService;
  let matches: MatchesService;
  const run = `pg-team-${Date.now().toString(36)}`;
  const tournamentIds: string[] = [];
  const players: AuthUser[] = [];

  beforeAll(async () => {
    assertLocal(url!);
    prisma = new PrismaService({ datasourceUrl: url });
    audit = new AuditService(prisma);
    const clock = new FixedClock();
    const registrations = new RegistrationsService(
      new PrismaRegistrationsRepository(prisma),
      audit,
      clock,
    );
    const repo = new PrismaTeamsRepository(prisma);
    teams = new TeamsService(repo, registrations, audit, clock);
    invitations = new InvitationsService(repo, teams, clock);
    matches = new MatchesService(
      new PrismaMatchesRepository(prisma),
      audit,
      new StageRecomputeService(audit),
    );
    for (let i = 1; i <= 12; i += 1) {
      const user = await prisma.user.create({
        data: {
          email: `${run}-${i}@example.test`,
          displayName: `Joueur Fictif ${i}`,
          passwordHash: "pas-un-vrai-hash",
          role: "PLAYER",
        },
      });
      players.push({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: "player",
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.tournament.deleteMany({ where: { id: { in: tournamentIds } } });
    await prisma.game.deleteMany({ where: { name: { startsWith: run } } });
    await prisma.$disconnect();
  });

  /** Tournoi interne par équipes, inscriptions ouvertes, une étape d'élimination simple. */
  async function tournament(
    capacity: number,
    sizes = { teamSizeMin: 2, teamSize: 3, maxSubs: 1 },
  ): Promise<{ id: string; stageId: string }> {
    const game = await prisma.game.create({ data: { name: `${run}-${tournamentIds.length}` } });
    const created = await prisma.tournament.create({
      data: {
        name: "Coupe Fictive",
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        capacity,
        ...sizes,
        registrationMode: "OPEN",
        stages: { create: { order: 1, format: "SINGLE_ELIMINATION", settings: { bestOf: 1 } } },
      },
      include: { stages: true },
    });
    tournamentIds.push(created.id);
    return { id: created.id, stageId: created.stages[0]!.id };
  }

  const p = (n: number) => players[n - 1]!;

  it("création : équipe, capitaine titulaire, tournoi recopié sur le membre, nom normalisé", async () => {
    const { id } = await tournament(4);
    const { team } = await teams.create(id, { name: "Les Écureuils" }, p(1));
    const row = await prisma.team.findUniqueOrThrow({
      where: { id: team.id },
      include: { members: true },
    });
    expect(row).toMatchObject({ captainId: p(1).id, nameKey: "les ecureuils" });
    expect(row.members).toEqual([
      expect.objectContaining({ userId: p(1).id, tournamentId: id, role: "STARTER" }),
    ]);
    await expect(teams.create(id, { name: "LES ECUREUILS" }, p(2))).rejects.toMatchObject({
      response: { code: "team_name_taken" },
    });
  });

  it("contrainte unique : un joueur dans une seule équipe par tournoi, même hors API", async () => {
    const { id } = await tournament(4);
    const a = await teams.create(id, { name: "Équipe A" }, p(1));
    await teams.create(id, { name: "Équipe B" }, p(2));
    await expect(
      prisma.teamMember.create({ data: { teamId: a.team.id, tournamentId: id, userId: p(2).id } }),
    ).rejects.toThrow();
  });

  it("jeton : seul le hachage SHA-256 est en base", async () => {
    const { id } = await tournament(4);
    const { team } = await teams.create(id, { name: "Équipe Hachée" }, p(1));
    const link = await invitations.create(
      team.id,
      { role: "starter", maxUses: 1, expiresInHours: 1 },
      p(1),
    );
    const row = await prisma.teamInvite.findUniqueOrThrow({ where: { id: link.id } });
    expect(row.tokenHash).toBe(hashInvitationToken(link.token));
    expect(JSON.stringify(row)).not.toContain(link.token);
  });

  it("CONCURRENCE : 8 acceptations simultanées d'un lien à 2 usages → exactement 2 membres", async () => {
    const { id } = await tournament(4, { teamSizeMin: 2, teamSize: 8, maxSubs: 0 });
    const { team } = await teams.create(id, { name: "Équipe Course" }, p(1));
    const link = await invitations.create(
      team.id,
      { role: "starter", maxUses: 2, expiresInHours: 1 },
      p(1),
    );
    const results = await Promise.allSettled(
      players.slice(1, 9).map((player) => invitations.accept(link.token, player)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await prisma.teamMember.count({ where: { teamId: team.id } })).toBe(3);
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: link.id } })).usesCount).toBe(
      2,
    );
  });

  it("CONCURRENCE : dernière place, plusieurs liens → une seule réussite", async () => {
    const { id } = await tournament(4);
    const { team } = await teams.create(id, { name: "Équipe Dernière Place" }, p(1));
    const first = await invitations.create(
      team.id,
      { role: "starter", maxUses: 1, expiresInHours: 1 },
      p(1),
    );
    await invitations.accept(first.token, p(2));
    const links = [];
    // Une seule place de titulaire : un lien d'un usage à la fois
    links.push(
      await invitations.create(team.id, { role: "starter", maxUses: 1, expiresInHours: 1 }, p(1)),
    );
    links.push(
      await invitations.create(team.id, { role: "starter", maxUses: 1, expiresInHours: 1 }, p(1)),
    );
    links.push(
      await invitations.create(team.id, { role: "starter", maxUses: 1, expiresInHours: 1 }, p(1)),
    );
    const results = await Promise.allSettled(
      links.map((link, i) => invitations.accept(link.token, p(3 + i))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const starters = await prisma.teamMember.count({ where: { teamId: team.id, role: "STARTER" } });
    expect(starters).toBe(3);
    // Les liens perdants n'ont pas consommé d'usage (ROLLBACK)
    const uses = await prisma.teamInvite.findMany({
      where: { id: { in: links.map((l) => l.id) } },
    });
    expect(uses.reduce((sum, row) => sum + row.usesCount, 0)).toBe(1);
  });

  it("trigger : jamais plus de titulaires que teamSize, même hors API", async () => {
    const { id } = await tournament(4, { teamSizeMin: 1, teamSize: 2, maxSubs: 0 });
    const { team } = await teams.create(id, { name: "Équipe Pleine" }, p(1));
    await prisma.teamMember.create({
      data: { teamId: team.id, tournamentId: id, userId: p(2).id },
    });
    await expect(
      prisma.teamMember.create({ data: { teamId: team.id, tournamentId: id, userId: p(3).id } }),
    ).rejects.toThrow();
  });

  it("dissolution : le lien reste connu sans équipe (410), l'inscription est annulée", async () => {
    const { id } = await tournament(4);
    const { team, registration } = await teams.create(id, { name: "Équipe Dissoute" }, p(1));
    const link = await invitations.create(
      team.id,
      { role: "starter", maxUses: 1, expiresInHours: 1 },
      p(1),
    );
    await teams.disband(team.id, p(1));
    expect(
      (await prisma.teamInvite.findUniqueOrThrow({ where: { id: link.id } })).teamId,
    ).toBeNull();
    await expect(invitations.preview(link.token)).rejects.toBeInstanceOf(GoneException);
    expect(
      await prisma.registration.findUniqueOrThrow({ where: { id: registration.id } }),
    ).toMatchObject({
      status: "CANCELLED",
      teamId: null,
    });
  });

  it("génération : équipes en attente exclues, équipe incomplète bloquante (409)", async () => {
    const { id, stageId } = await tournament(2, { teamSizeMin: 2, teamSize: 2, maxSubs: 0 });
    const a = await teams.create(id, { name: "Équipe A" }, p(1));
    const b = await teams.create(id, { name: "Équipe B" }, p(2));
    const waiting = await teams.create(id, { name: "Équipe En Attente" }, p(3));
    expect(waiting.registration.status).toBe("waitlisted");
    await expect(matches.generate(stageId)).rejects.toMatchObject({
      response: { code: "incomplete_teams" },
    });
    for (const [team, captain, mate] of [
      [a, 1, 4],
      [b, 2, 5],
    ] as const) {
      const link = await invitations.create(
        team.team.id,
        { role: "starter", maxUses: 1, expiresInHours: 1 },
        p(captain),
      );
      await invitations.accept(link.token, p(mate));
    }
    const view = await matches.generate(stageId);
    const participants = view.matches.flatMap((m) => m.slots.map((s) => s.participantId));
    expect(new Set(participants)).toEqual(new Set([a.team.id, b.team.id]));
  });

  it("si l'audit échoue à l'acceptation, PostgreSQL annule tout (usage compris)", async () => {
    const { id } = await tournament(4);
    const { team } = await teams.create(id, { name: "Équipe Panne" }, p(1));
    const link = await invitations.create(
      team.id,
      { role: "starter", maxUses: 1, expiresInHours: 1 },
      p(1),
    );
    vi.spyOn(audit, "record").mockRejectedValueOnce(new Error("panne simulée"));
    await expect(invitations.accept(link.token, p(2))).rejects.toThrow("panne simulée");
    expect(await prisma.teamMember.count({ where: { teamId: team.id } })).toBe(1);
    expect((await prisma.teamInvite.findUniqueOrThrow({ where: { id: link.id } })).usesCount).toBe(
      0,
    );
  });
});
