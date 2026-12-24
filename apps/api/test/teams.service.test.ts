/**
 * Équipes et invitations (#31) sur le dépôt en mémoire : création et inscription d'équipe,
 * invitations à usage limité, tailles, verrou de composition, vie privée et audit. Les
 * transactions en mémoire passent l'une après l'autre (comme derrière le verrou du tournoi) et
 * n'écrivent rien en cas d'erreur ; la même garantie sur un vrai PostgreSQL est vérifiée par
 * teams.postgres.test.ts. Jetons générés à l'exécution, jamais écrits en dur.
 */
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  type HttpException,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { Clock } from "../src/common/clock";
import type { RegistrationTournament } from "../src/registrations/registrations.repository";
import { RegistrationsService } from "../src/registrations/registrations.service";
import { fieldsBodySchema } from "../src/registrations/registration-fields";
import { hashInvitationToken, newInvitationToken } from "../src/teams/invitation-token";
import { InvitationsService } from "../src/teams/invitations.service";
import { TEAM_LIMITS } from "../src/teams/teams.limits";
import { TeamsService } from "../src/teams/teams.service";
import { MemoryTeamsRepository } from "./memory-teams";

const NOW = new Date("2027-01-10T12:00:00.000Z");
const STARTS = new Date("2027-01-23T09:00:00.000Z");
const T = "tournoi-equipes";

class TestClock extends Clock {
  time = new Date(NOW);
  now(): Date {
    return new Date(this.time);
  }
}

const admin: AuthUser = {
  id: "admin-1",
  email: "admin@example.test",
  displayName: "Admin Fictif",
  role: "admin",
};
const player = (n: number): AuthUser => ({
  id: `user-${n}`,
  email: `joueur${n}@example.test`,
  displayName: `Joueur Fictif ${n}`,
  role: "player",
});

let repo: MemoryTeamsRepository;
let clock: TestClock;
let registrations: RegistrationsService;
let teams: TeamsService;
let invitations: InvitationsService;

beforeEach(() => {
  repo = new MemoryTeamsRepository();
  clock = new TestClock();
  const audit = new AuditService({} as never);
  registrations = new RegistrationsService(repo, audit, clock);
  teams = new TeamsService(repo, registrations, audit, clock);
  invitations = new InvitationsService(repo, teams, clock);
  for (let n = 1; n <= 20; n += 1) repo.names.set(`user-${n}`, `Joueur Fictif ${n}`);
  repo.names.set(admin.id, admin.displayName);
});

/** 3 contre 3, 1 remplaçant, 2 titulaires minimum, inscriptions ouvertes, 4 places. */
const tournament = (
  overrides: Partial<RegistrationTournament> & {
    teamSizeMin?: number;
    maxSubs?: number;
    name?: string;
  } = {},
) => repo.addTeamTournament({ id: T, mode: "open", capacity: 4, startsAt: STARTS, ...overrides });

const create = (n: number, name = `Équipe Fictive ${n}`, answers?: unknown) =>
  teams.create(T, { name, answers }, player(n));

const errorOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).not.toBeNull();
  return error as HttpException;
};
const codeOf = async (promise: Promise<unknown>, type: new (...args: never[]) => HttpException) => {
  const error = await errorOf(promise);
  expect(error).toBeInstanceOf(type);
  return (error.getResponse() as { code: string }).code;
};
const conflictCode = (p: Promise<unknown>) => codeOf(p, ConflictException);
const goneCode = (p: Promise<unknown>) => codeOf(p, GoneException);

const invite = async (
  teamId: string,
  captain: number,
  role: "starter" | "substitute" = "starter",
  maxUses = 1,
  expiresInHours = 72,
) => invitations.create(teamId, { role, maxUses, expiresInHours }, player(captain));

const actions = () => repo.state.audit.map((a) => a.action);
const teamRows = () => repo.state.teams.filter((t) => t.tournamentId === T);

describe("création d'équipe par le capitaine (critère 1)", () => {
  it("OPEN : équipe, capitaine titulaire et inscription acceptée, en une transaction", async () => {
    tournament();
    const { team, registration } = await create(1);
    expect(team).toMatchObject({
      name: "Équipe Fictive 1",
      captainId: "user-1",
      members: [{ userId: "user-1", role: "starter", isCaptain: true }],
      registration: { status: "accepted" },
      roster: {
        valid: true,
        complete: false,
        missingStarters: 1,
        slots: { starter: 2, substitute: 1 },
      },
      locked: false,
    });
    expect(registration.status).toBe("accepted");
    const row = repo.state.registrations.find((r) => r.id === registration.id)!;
    expect(row).toMatchObject({ userId: "user-1", teamId: team.id });
    expect(actions()).toEqual(["team.created"]);
  });

  it("OPEN complet : liste d'attente ; places comptées en ÉQUIPES, pas en joueurs", async () => {
    tournament({ capacity: 2 });
    const first = await create(1);
    // L'équipe 1 se remplit : 4 joueurs, mais une seule place prise
    const link = await invite(first.team.id, 1, "starter", 2);
    await invitations.accept(link.token, player(2));
    await invitations.accept(link.token, player(3));
    expect((await create(4)).registration.status).toBe("accepted");
    const third = await create(5);
    expect(third.registration).toMatchObject({ status: "waitlisted", waitlistPosition: 1 });
    expect(third.team.registration?.status).toBe("waitlisted");
  });

  it("VALIDATION : en attente de décision", async () => {
    tournament({ mode: "validation" });
    expect((await create(1)).registration.status).toBe("pending");
  });

  it("CLOSED et hors fenêtre : 409", async () => {
    tournament({ mode: "closed" });
    expect(await conflictCode(create(1))).toBe("closed");
    repo.addTeamTournament({ id: T, mode: "open", opensAt: new Date("2027-01-11T00:00:00Z") });
    expect(await conflictCode(create(1))).toBe("not_yet_open");
    repo.addTeamTournament({ id: T, mode: "open", closesAt: NOW });
    expect(await conflictCode(create(1))).toBe("ended");
    expect(teamRows()).toHaveLength(0);
  });

  it("tournoi solo : 409 qui renvoie à l'inscription individuelle", async () => {
    repo.addTeamTournament({ id: T, mode: "open", teamSize: 1, teamSizeMin: 1, maxSubs: 0 });
    const error = await errorOf(create(1));
    expect(error.getResponse()).toMatchObject({
      code: "solo_tournament",
      alternative: { path: `/tournaments/${T}/registrations` },
    });
  });

  it("tournoi importé : 409", async () => {
    tournament({ source: "startgg", readOnly: true });
    expect(await conflictCode(create(1))).toBe("imported");
  });

  it("nom unique sans tenir compte de la casse ni des accents", async () => {
    tournament();
    await create(1, "Les Écureuils");
    expect(await conflictCode(create(2, "  les ECUREUILS "))).toBe("team_name_taken");
    expect(teamRows()).toHaveLength(1);
  });

  it("un joueur n'appartient qu'à une équipe par tournoi (et n'est inscrit qu'une fois)", async () => {
    tournament();
    const { team } = await create(1);
    expect(await conflictCode(create(1, "Autre Nom"))).toBe("already_in_team");
    const link = await invite(team.id, 1);
    await invitations.accept(link.token, player(2));
    expect(await conflictCode(create(2, "Encore Un Nom"))).toBe("already_in_team");
  });

  it("atomicité : une panne au journal d'audit n'écrit ni équipe ni inscription", async () => {
    tournament();
    repo.beforeWrite = (operation) => {
      if (operation === "audit") throw new Error("panne simulée");
    };
    await expect(create(1)).rejects.toThrow("panne simulée");
    repo.beforeWrite = null;
    expect(teamRows()).toHaveLength(0);
    expect(repo.state.registrations).toHaveLength(0);
  });

  it("réponses aux champs remplies par le capitaine pour l'équipe", async () => {
    tournament();
    await registrations.replaceFields(
      T,
      fieldsBodySchema.parse({
        fields: [{ key: "niveau", label: "Niveau", type: "short_text", required: true }],
      }),
      admin,
    );
    expect((await errorOf(create(1))).getStatus()).toBe(400);
    const { team } = await create(1, "Équipe Fictive 1", { niveau: "débutant" });
    expect(team.answers).toEqual({ niveau: "débutant" });
  });

  it("promotion de la liste d'attente : jamais de seconde équipe", async () => {
    tournament({ capacity: 1 });
    const a = await create(1);
    const b = await create(2);
    expect(b.registration.status).toBe("waitlisted");
    await teams.disband(a.team.id, player(1));
    const promoted = repo.state.registrations.find((r) => r.id === b.registration.id)!;
    expect(promoted).toMatchObject({ status: "accepted", teamId: b.team.id });
    expect(teamRows().map((t) => t.id)).toEqual([b.team.id]);
    expect(actions()).toContain("registration.promoted");
  });

  it("mode validation : accepter une équipe ne crée pas de seconde équipe", async () => {
    tournament({ mode: "validation" });
    const { team, registration } = await create(1);
    await registrations.accept(T, registration.id, admin);
    expect(teamRows().map((t) => t.id)).toEqual([team.id]);
    expect(repo.state.registrations[0]).toMatchObject({ status: "accepted", teamId: team.id });
  });

  it("#30 inchangé : 409 team_tournament, même code et message, alternative ajoutée", async () => {
    tournament();
    const error = await errorOf(registrations.register(T, {}, player(1)));
    expect(error.getResponse()).toMatchObject({
      code: "team_tournament",
      alternative: { action: "create_team", method: "POST", path: `/tournaments/${T}/teams` },
    });
    expect(error.message).toContain("#31");
  });

  it("après une dissolution, le capitaine peut recréer une équipe (même ligne d'inscription)", async () => {
    tournament();
    const first = await create(1);
    await teams.disband(first.team.id, player(1));
    const again = await create(1, "Nouvelle Équipe");
    expect(again.registration.id).toBe(first.registration.id);
    expect(repo.state.registrations).toHaveLength(1);
  });

  it("capitaine refusé : pas de nouvelle équipe, mais peut rejoindre une autre équipe", async () => {
    tournament({ mode: "validation" });
    const refused = await create(1);
    await registrations.reject(T, refused.registration.id, null, admin);
    expect(await conflictCode(create(1, "Deuxième Essai"))).toBe("rejected");
    const other = await create(2);
    const link = await invite(other.team.id, 2);
    expect((await invitations.accept(link.token, player(1))).members).toHaveLength(2);
  });
});

describe("invitations par lien à usage limité (critère 2)", () => {
  it("jeton renvoyé une seule fois, 256 bits en base64url, seul le hachage est stocké", async () => {
    tournament();
    const { team } = await create(1);
    const created = await invite(team.id, 1, "starter", 2, 24);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created).toMatchObject({ role: "starter", maxUses: 2, usesCount: 0, active: true });
    expect(created.expiresAt.toISOString()).toBe("2027-01-11T12:00:00.000Z");
    const stored = JSON.stringify(repo.teamsState.invites);
    expect(stored).not.toContain(created.token);
    expect(repo.teamsState.invites[0]!.tokenHash).toBe(hashInvitationToken(created.token));
    // Liste et « mon équipe » : jamais de jeton
    const listed = JSON.stringify(await invitations.list(team.id, player(1)));
    expect(listed).not.toContain(created.token);
    expect(listed).not.toContain("token");
    const mine = await teams.mine(T, player(1));
    expect(mine.invitations).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain(created.token);
  });

  it("maxUses borné par les places libres du rôle ; aucune place : 409", async () => {
    tournament({ maxSubs: 1 });
    const { team } = await create(1);
    expect(await conflictCode(invite(team.id, 1, "starter", 3))).toBe("uses_above_free_slots");
    const sub = await invite(team.id, 1, "substitute", 1);
    await invitations.accept(sub.token, player(2));
    expect(await conflictCode(invite(team.id, 1, "substitute", 1))).toBe("no_free_slot");
  });

  it(`au plus ${TEAM_LIMITS.maxActiveInvites} liens actifs par équipe ; un lien révoqué ne compte plus`, async () => {
    tournament({ teamSize: 10 });
    const { team } = await create(1);
    const links = [];
    for (let i = 0; i < TEAM_LIMITS.maxActiveInvites; i += 1) links.push(await invite(team.id, 1));
    expect(await conflictCode(invite(team.id, 1))).toBe("invitation_limit");
    await invitations.revoke(team.id, links[0]!.id, player(1));
    expect((await invite(team.id, 1)).active).toBe(true);
  });

  it("seul le capitaine crée, liste et révoque (ni un membre, ni un administrateur)", async () => {
    tournament();
    const { team } = await create(1);
    const link = await invite(team.id, 1, "starter", 2);
    await invitations.accept(link.token, player(2));
    for (const who of [player(2), player(9), admin]) {
      await expect(
        invitations.create(team.id, { role: "starter", maxUses: 1, expiresInHours: 1 }, who),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(invitations.list(team.id, who)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(invitations.revoke(team.id, link.id, who)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
  });

  it("révocation : le lien répond 410, révoquer deux fois ne change rien", async () => {
    tournament();
    const { team } = await create(1);
    const link = await invite(team.id, 1);
    await invitations.revoke(team.id, link.id, player(1));
    await invitations.revoke(team.id, link.id, player(1));
    expect(actions().filter((a) => a === "team.invitation.revoked")).toHaveLength(1);
    expect(await goneCode(invitations.preview(link.token))).toBe("invitation_revoked");
    expect(await goneCode(invitations.accept(link.token, player(2)))).toBe("invitation_revoked");
    expect((await invitations.list(team.id, player(1)))[0]).toMatchObject({
      revoked: true,
      active: false,
    });
    await expect(invitations.revoke(team.id, "inconnu", player(1))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("aperçu : nom d'équipe et de tournoi, places par rôle, expiration ; aucun membre", async () => {
    tournament({ name: "Coupe Fictive d'Hiver" });
    const { team } = await create(1);
    const link = await invite(team.id, 1, "substitute");
    const preview = await invitations.preview(link.token);
    expect(preview).toEqual({
      tournamentId: T,
      tournamentName: "Coupe Fictive d'Hiver",
      teamName: "Équipe Fictive 1",
      role: "substitute",
      slots: { starter: 2, substitute: 1 },
      remainingUses: 1,
      expiresAt: link.expiresAt,
    });
    expect(JSON.stringify(preview)).not.toMatch(/Joueur Fictif|user-1/);
  });

  it("jeton inconnu ou mal formé : 404 uniforme, sans le reprendre", async () => {
    tournament();
    const unknown = newInvitationToken();
    for (const token of [unknown, "court", "x".repeat(43) + "!"]) {
      const error = await errorOf(invitations.preview(token));
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.message).toBe("Lien d'invitation inconnu.");
      expect(JSON.stringify(error.getResponse())).not.toContain(token);
    }
  });

  it("expiration : borne exacte avec l'horloge du serveur", async () => {
    tournament();
    const { team } = await create(1);
    const link = await invite(team.id, 1, "starter", 2, 1);
    clock.time = new Date(link.expiresAt.getTime() - 1);
    await invitations.preview(link.token);
    await invitations.accept(link.token, player(2));
    clock.time = new Date(link.expiresAt);
    expect(await goneCode(invitations.preview(link.token))).toBe("invitation_expired");
    expect(await goneCode(invitations.accept(link.token, player(3)))).toBe("invitation_expired");
  });

  it("acceptation : rôle du lien respecté, usage consommé, puis lien épuisé (410)", async () => {
    tournament();
    const { team } = await create(1);
    const link = await invite(team.id, 1, "substitute");
    const joined = await invitations.accept(link.token, player(2));
    expect(joined.members.find((m) => m.userId === "user-2")).toMatchObject({
      role: "substitute",
      isCaptain: false,
    });
    expect(repo.teamsState.invites[0]!.usesCount).toBe(1);
    expect(await goneCode(invitations.accept(link.token, player(3)))).toBe("invitation_exhausted");
    expect(actions()).toContain("team.member.joined");
  });

  it("déjà dans une équipe : 409 et l'usage n'est pas consommé", async () => {
    tournament();
    const a = await create(1);
    await create(2);
    const link = await invite(a.team.id, 1);
    expect(await conflictCode(invitations.accept(link.token, player(2)))).toBe("already_in_team");
    expect(await conflictCode(invitations.accept(link.token, player(1)))).toBe("already_in_team");
    expect(repo.teamsState.invites[0]!.usesCount).toBe(0);
  });

  it("plus de place pour le rôle : 409 roster_full, usage rendu (ROLLBACK)", async () => {
    tournament();
    const { team } = await create(1);
    const a = await invite(team.id, 1, "starter", 2);
    const b = await invite(team.id, 1, "starter", 1);
    await invitations.accept(a.token, player(2));
    await invitations.accept(a.token, player(3));
    const error = await errorOf(invitations.accept(b.token, player(4)));
    expect(error.getResponse()).toMatchObject({
      code: "roster_full",
      issues: [{ code: "too_many_starters" }],
    });
    expect(repo.teamsState.invites.find((i) => i.id === b.id)!.usesCount).toBe(0);
  });

  it("CONCURRENCE : N acceptations simultanées → exactement autant de réussites que d'usages", async () => {
    tournament({ teamSize: 10 });
    const { team } = await create(1);
    const link = await invite(team.id, 1, "starter", 3);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => invitations.accept(link.token, player(i + 2))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(failures.every((f) => f.reason instanceof GoneException)).toBe(true);
    expect(repo.teamsState.invites[0]!.usesCount).toBe(3);
    expect(teamRows()[0]!.members).toHaveLength(4);
  });

  it("CONCURRENCE : N acceptations pour la dernière place (deux liens) → une seule réussite", async () => {
    tournament();
    const { team } = await create(1);
    const first = await invite(team.id, 1);
    await invitations.accept(first.token, player(2));
    const [a, b] = [await invite(team.id, 1), await invite(team.id, 1)];
    const results = await Promise.allSettled([
      invitations.accept(a.token, player(3)),
      invitations.accept(b.token, player(4)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(teamRows()[0]!.members).toHaveLength(3);
  });

  it("équipe dissoute : le lien répond 410 team_disbanded", async () => {
    tournament();
    const { team } = await create(1);
    const link = await invite(team.id, 1);
    await teams.disband(team.id, player(1));
    expect(await goneCode(invitations.preview(link.token))).toBe("team_disbanded");
    expect(await goneCode(invitations.accept(link.token, player(2)))).toBe("team_disbanded");
  });

  it("inscription refusée ou annulée : 410 (l'équipe part avec elle)", async () => {
    tournament({ mode: "validation" });
    const { team, registration } = await create(1);
    const link = await invite(team.id, 1);
    await registrations.reject(T, registration.id, null, admin);
    expect(await goneCode(invitations.preview(link.token))).toBe("team_disbanded");
    const other = await create(2);
    const second = await invite(other.team.id, 2);
    // Statut forcé hors API : le garde-fou reste en place
    repo.state.registrations.find((r) => r.teamId === other.team.id)!.status = "cancelled";
    expect(await goneCode(invitations.preview(second.token))).toBe("registration_inactive");
  });
});

describe("tailles et gestion de l'équipe (critère 3)", () => {
  /** Équipe du joueur 1 avec les joueurs donnés comme titulaires. */
  async function teamWith(...starters: number[]) {
    const { team } = await create(1);
    if (starters.length > 0) {
      const link = await invite(team.id, 1, "starter", starters.length);
      for (const n of starters) await invitations.accept(link.token, player(n));
    }
    return team;
  }

  it("changement de rôle revalidé : remplaçants ou titulaires au maximum → 409 précis", async () => {
    tournament();
    const team = await teamWith(2, 3);
    await teams.setRole(team.id, "user-2", "substitute", player(1));
    const error = await errorOf(teams.setRole(team.id, "user-3", "substitute", player(1)));
    expect(error.getResponse()).toMatchObject({
      code: "roster_full",
      issues: [
        {
          code: "too_many_substitutes",
          message: "Remplaçants au maximum : 1 remplaçant autorisé, 2 dans l'équipe.",
        },
      ],
    });
    const sub = await invite(team.id, 1, "starter", 1);
    await invitations.accept(sub.token, player(4));
    expect(await conflictCode(teams.setRole(team.id, "user-2", "starter", player(1)))).toBe(
      "roster_full",
    );
    expect(actions().filter((a) => a === "team.member.roleChanged")).toHaveLength(1);
  });

  it("maxSubs = 0 : aucun remplaçant possible", async () => {
    tournament({ maxSubs: 0 });
    const team = await teamWith(2);
    expect(await conflictCode(teams.setRole(team.id, "user-2", "substitute", player(1)))).toBe(
      "roster_full",
    );
    expect(await conflictCode(invite(team.id, 1, "substitute"))).toBe("no_free_slot");
  });

  it("retrait, départ ; le capitaine ne part pas seul", async () => {
    tournament();
    const team = await teamWith(2, 3);
    await teams.removeMember(team.id, "user-2", player(1));
    await teams.leave(team.id, player(3));
    expect(await conflictCode(teams.leave(team.id, player(1)))).toBe("captain_must_transfer");
    expect(await conflictCode(teams.removeMember(team.id, "user-1", admin))).toBe(
      "captain_must_transfer",
    );
    await expect(teams.removeMember(team.id, "user-9", player(1))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(teams.removeMember(team.id, "user-1", player(9))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(actions()).toEqual(expect.arrayContaining(["team.member.removed", "team.member.left"]));
  });

  it("transfert de capitanat : l'inscription et ses réponses suivent le capitaine", async () => {
    tournament();
    const team = await teamWith(2);
    const registrationId = repo.state.registrations[0]!.id;
    const after = await teams.transferCaptain(team.id, "user-2", player(1));
    expect(after.captainId).toBe("user-2");
    expect(repo.state.registrations[0]).toMatchObject({ id: registrationId, userId: "user-2" });
    expect((await teams.get(team.id, player(1))).answers).toBeNull();
    expect((await teams.get(team.id, player(2))).answers).toEqual({});
    await teams.leave(team.id, player(1));
    expect(actions()).toContain("team.captain.transferred");
    // L'ancien capitaine, parti, peut créer sa propre équipe
    expect((await create(1, "Équipe Neuve")).registration.status).toBe("accepted");
  });

  it("administrateur : retire un membre et dissout, avec audit", async () => {
    tournament();
    const team = await teamWith(2);
    await teams.removeMember(team.id, "user-2", admin);
    await teams.disband(team.id, admin);
    const disbanded = repo.state.audit.find((a) => a.action === "team.disbanded")!;
    expect(disbanded.actorId).toBe(admin.id);
    expect(repo.state.registrations[0]).toMatchObject({
      status: "cancelled",
      teamId: null,
      answers: {},
    });
  });

  it("équipe incomplète puis complète : état renvoyé par validateRoster", async () => {
    tournament({ teamSizeMin: 3 });
    const team = await teamWith(2);
    expect((await teams.get(team.id, player(1))).roster).toMatchObject({
      complete: false,
      missingStarters: 1,
    });
    const link = await invite(team.id, 1);
    expect((await invitations.accept(link.token, player(3))).roster).toMatchObject({
      complete: true,
      missingStarters: 0,
    });
  });
});

describe("verrou de composition", () => {
  async function setup() {
    tournament();
    const { team } = await create(1);
    const link = await invite(team.id, 1, "starter", 2);
    await invitations.accept(link.token, player(2));
    return { team, link };
  }

  const writes = (teamId: string, linkId: string) => [
    () => teams.setRole(teamId, "user-2", "substitute", player(1)),
    () => teams.removeMember(teamId, "user-2", player(1)),
    () => teams.leave(teamId, player(2)),
    () => teams.transferCaptain(teamId, "user-2", player(1)),
    () => teams.update(teamId, { name: "Nouveau Nom" }, player(1)),
    () => teams.disband(teamId, player(1)),
    () => invite(teamId, 1),
    () => invitations.revoke(teamId, linkId, player(1)),
  ];

  it("après la génération de la première phase : 409 roster_locked, liens en 410", async () => {
    const { team, link } = await setup();
    repo.generate(T);
    for (const write of writes(team.id, link.id)) {
      expect(await conflictCode(write())).toBe("roster_locked");
    }
    expect(await goneCode(invitations.preview(link.token))).toBe("roster_locked");
    expect(await goneCode(invitations.accept(link.token, player(5)))).toBe("roster_locked");
    expect((await teams.get(team.id, player(1))).locked).toBe(true);
  });

  it("début du tournoi : bornes exactes avec l'horloge du serveur", async () => {
    // Lien créé une heure avant le début, pour qu'il n'expire pas avant le verrou
    clock.time = new Date(STARTS.getTime() - 3_600_000);
    const { team, link } = await setup();
    clock.time = new Date(STARTS.getTime() - 1);
    await teams.update(team.id, { name: "Juste Avant" }, player(1));
    clock.time = new Date(STARTS);
    for (const write of writes(team.id, link.id)) {
      const error = await errorOf(write());
      expect((error.getResponse() as { code: string }).code).toBe("roster_locked");
      expect(error.message).toContain("#45");
    }
    expect(await goneCode(invitations.accept(link.token, player(5)))).toBe("roster_locked");
    // Annuler l'inscription de l'équipe (#30) la dissoudrait : même verrou
    expect(await conflictCode(registrations.cancelMine(T, player(1)))).toBe("roster_locked");
  });

  it("annulation par le capitaine (#30) avant le verrou : dissolution journalisée", async () => {
    tournament();
    const { team } = await create(1);
    await registrations.cancelMine(T, player(1));
    expect(teamRows()).toHaveLength(0);
    expect(repo.state.audit.find((a) => a.action === "team.disbanded")?.after).toMatchObject({
      teamId: team.id,
      cause: "registration.cancelled",
    });
  });
});

describe("vie privée", () => {
  it("liste publique : équipes acceptées d'un tournoi public, pseudos seulement", async () => {
    tournament({ capacity: 1 });
    const a = await create(1, "Équipe Acceptée", undefined);
    await create(2, "Équipe En Attente");
    const pub = await teams.list(T, undefined);
    expect(pub).toEqual({
      tournamentId: T,
      scope: "public",
      teams: [
        { id: a.team.id, name: "Équipe Acceptée", members: [{ displayName: "Joueur Fictif 1" }] },
      ],
    });
    expect((await teams.list(T, player(9))).scope).toBe("public");
    const all = await teams.list(T, admin);
    expect(all.scope).toBe("admin");
    expect(all.teams.map((t) => t.status)).toEqual(["accepted", "waitlisted"]);
  });

  it("tournoi sur invitation : 404 sauf pour l'administrateur", async () => {
    tournament({ isPublic: false, mode: "validation" });
    await create(1);
    await expect(teams.list(T, undefined)).rejects.toBeInstanceOf(NotFoundException);
    await expect(teams.list(T, player(1))).rejects.toBeInstanceOf(NotFoundException);
    expect((await teams.list(T, admin)).teams).toHaveLength(1);
  });

  it("détail : membres et administrateur ; réponses au capitaine et à l'administrateur", async () => {
    tournament();
    await registrations.replaceFields(
      T,
      fieldsBodySchema.parse({ fields: [{ key: "niveau", label: "Niveau", type: "short_text" }] }),
      admin,
    );
    const { team } = await create(1, "Équipe Fictive", { niveau: "confirmé" });
    const link = await invite(team.id, 1);
    await invitations.accept(link.token, player(2));
    expect((await teams.get(team.id, player(1))).answers).toEqual({ niveau: "confirmé" });
    expect((await teams.get(team.id, admin)).answers).toEqual({ niveau: "confirmé" });
    expect((await teams.get(team.id, player(2))).answers).toBeNull();
    await expect(teams.get(team.id, player(9))).rejects.toBeInstanceOf(ForbiddenException);
    expect((await teams.mine(T, player(2))).invitations).toBeNull();
  });
});

describe("audit", () => {
  it("toutes les actions, sans jeton, hachage, pseudo, nom d'équipe ni réponse", async () => {
    tournament();
    await registrations.replaceFields(
      T,
      fieldsBodySchema.parse({ fields: [{ key: "niveau", label: "Niveau", type: "short_text" }] }),
      admin,
    );
    const { team } = await create(1, "Équipe Secrète", { niveau: "réponse-privée" });
    const link = await invite(team.id, 1, "starter", 2);
    await invitations.accept(link.token, player(2));
    await invitations.accept(link.token, player(3));
    await teams.setRole(team.id, "user-3", "substitute", player(1));
    await teams.removeMember(team.id, "user-3", player(1));
    await teams.leave(team.id, player(2));
    const other = await invite(team.id, 1);
    await invitations.revoke(team.id, other.id, player(1));
    await teams.transferCaptain(team.id, "user-1", player(1)).catch(() => undefined);
    const third = await invite(team.id, 1);
    await invitations.accept(third.token, player(4));
    await teams.transferCaptain(team.id, "user-4", player(1));
    await teams.disband(team.id, player(4));

    expect(new Set(actions())).toEqual(
      new Set([
        "registration.fields.changed",
        "team.created",
        "team.invitation.created",
        "team.member.joined",
        "team.member.roleChanged",
        "team.member.removed",
        "team.member.left",
        "team.invitation.revoked",
        "team.captain.transferred",
        "team.disbanded",
      ]),
    );
    const journal = JSON.stringify(repo.state.audit);
    for (const secret of [link.token, other.token, third.token]) {
      expect(journal).not.toContain(secret);
      expect(journal).not.toContain(hashInvitationToken(secret));
    }
    expect(journal).not.toMatch(/Joueur Fictif|Équipe Secrète|réponse-privée/);
    const created = repo.state.audit.find((a) => a.action === "team.created")!;
    expect(created).toMatchObject({ actorId: "user-1", target: `team:${team.id}` });
    expect(created.after).toMatchObject({ teamId: team.id, tournamentId: T });
  });
});

describe("modification d'équipe et cas d'erreur", () => {
  const withField = () =>
    registrations.replaceFields(
      T,
      fieldsBodySchema.parse({
        fields: [{ key: "niveau", label: "Niveau", type: "short_text", required: false }],
      }),
      admin,
    );

  it("renomme et change les réponses ; refusé inscription close ou plus active", async () => {
    tournament();
    await withField();
    const { team } = await create(1);
    const renamed = await teams.update(
      team.id,
      { name: "Nouveau Nom", answers: { niveau: "expert" } },
      player(1),
    );
    expect(renamed).toMatchObject({ name: "Nouveau Nom", answers: { niveau: "expert" } });
    expect((await teams.update(team.id, { name: "Nouveau Nom" }, player(1))).name).toBe(
      "Nouveau Nom",
    );

    repo.addTeamTournament({ id: T, mode: "open", capacity: 4, startsAt: STARTS, closesAt: NOW });
    expect(await conflictCode(teams.update(team.id, { answers: {} }, player(1)))).toBe("ended");
    const registration = repo.state.registrations.find((r) => r.teamId === team.id)!;
    registration.status = "cancelled";
    expect(await conflictCode(teams.update(team.id, { answers: {} }, player(1)))).toBe(
      "not_active",
    );
  });

  it("rôle : membre inconnu 404, même rôle sans effet", async () => {
    tournament();
    const { team } = await create(1);
    expect(await errorOf(teams.setRole(team.id, "user-9", "substitute", player(1)))).toBeInstanceOf(
      NotFoundException,
    );
    const view = await teams.setRole(team.id, "user-1", "starter", player(1));
    expect(view.members).toHaveLength(1);
    expect(actions()).not.toContain("team.member.roleChanged");
  });

  it("tournoi inconnu, début passé, joueur déjà absent", async () => {
    expect(await errorOf(teams.create("inconnu", { name: "X" }, player(1)))).toBeInstanceOf(
      NotFoundException,
    );
    expect(await errorOf(teams.mine("inconnu", player(1)))).toBeInstanceOf(NotFoundException);
    expect(await errorOf(teams.list("inconnu", undefined))).toBeInstanceOf(NotFoundException);
    expect(await errorOf(teams.get("inconnue", player(1)))).toBeInstanceOf(NotFoundException);
    tournament({ startsAt: NOW });
    expect(await conflictCode(create(1))).toBe("roster_locked");
  });
});
