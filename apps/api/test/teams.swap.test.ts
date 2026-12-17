/**
 * Issue #45 : échange titulaire / remplaçant, seul changement de composition permis après le
 * verrou. Dépôt en mémoire, horloge du serveur fixée, données fictives.
 */
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  type HttpException,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { Clock } from "../src/common/clock";
import { RegistrationsService } from "../src/registrations/registrations.service";
import { InvitationsService } from "../src/teams/invitations.service";
import { ROSTER_LOCKED_MESSAGE } from "../src/teams/teams.errors";
import { TeamsService } from "../src/teams/teams.service";
import { MemoryTeamsRepository } from "./memory-teams";

const NOW = new Date("2027-01-10T12:00:00.000Z");
const STARTS = new Date("2027-01-23T09:00:00.000Z");
const T = "tournoi-echange";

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
let teams: TeamsService;
let invitations: InvitationsService;

beforeEach(() => {
  repo = new MemoryTeamsRepository();
  clock = new TestClock();
  const audit = new AuditService({} as never);
  const registrations = new RegistrationsService(repo, audit, clock);
  teams = new TeamsService(repo, registrations, audit, clock);
  invitations = new InvitationsService(repo, teams, clock);
  for (let n = 1; n <= 5; n += 1) repo.names.set(`user-${n}`, `Joueur Fictif ${n}`);
});

/** 2 contre 2 avec 1 remplaçant : user-1 (capitaine) et user-2 titulaires, user-3 remplaçant. */
async function setup() {
  repo.addTeamTournament({
    id: T,
    mode: "open",
    capacity: 4,
    startsAt: STARTS,
    teamSize: 2,
    maxSubs: 1,
  });
  const { team } = await teams.create(T, { name: "Équipe Fictive" }, player(1));
  const starter = await invitations.create(
    team.id,
    { role: "starter", maxUses: 1, expiresInHours: 72 },
    player(1),
  );
  await invitations.accept(starter.token, player(2));
  const sub = await invitations.create(
    team.id,
    { role: "substitute", maxUses: 1, expiresInHours: 72 },
    player(1),
  );
  await invitations.accept(sub.token, player(3));
  return team.id;
}

const swap = (teamId: string, by: AuthUser = player(1)) =>
  teams.swapMembers(teamId, { starterUserId: "user-2", substituteUserId: "user-3" }, by);

const roles = (members: { userId: string; role: string }[]) =>
  Object.fromEntries(members.map((m) => [m.userId, m.role]));

async function errorOf(promise: Promise<unknown>): Promise<HttpException> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).not.toBeNull();
  return error as HttpException;
}
const codeOf = async (p: Promise<unknown>) =>
  ((await errorOf(p)).getResponse() as { code: string }).code;

describe("échange titulaire / remplaçant (#45)", () => {
  it("avant le verrou : le capitaine échange, journal sans pseudo", async () => {
    const teamId = await setup();
    const view = await swap(teamId);
    expect(roles(view.members)).toMatchObject({
      "user-1": "starter",
      "user-2": "substitute",
      "user-3": "starter",
    });
    const entry = repo.state.audit.find((a) => a.action === "team.members.swapped")!;
    expect(entry).toMatchObject({ actorId: "user-1", target: `team:${teamId}` });
    expect(JSON.stringify(entry)).not.toMatch(/Joueur Fictif|example\.test/);
  });

  it("après le verrou (phase générée) : permis, et l'administrateur peut le faire", async () => {
    const teamId = await setup();
    repo.generate(T);
    expect(await codeOf(teams.setRole(teamId, "user-2", "substitute", player(1)))).toBe(
      "roster_locked",
    );
    const view = await swap(teamId, admin);
    expect(roles(view.members)["user-3"]).toBe("starter");
  });

  it("roster_locked garde son message et indique l'échange (hint)", async () => {
    const teamId = await setup();
    clock.time = new Date(STARTS);
    const error = await errorOf(teams.setRole(teamId, "user-2", "substitute", player(1)));
    expect(error.getResponse()).toMatchObject({
      code: "roster_locked",
      message: ROSTER_LOCKED_MESSAGE,
      hint: { action: "swap", method: "POST", path: "/teams/{id}/members/swap" },
    });
  });

  it("409 pendant un match en cours ou en litige, et une fois le tournoi terminé", async () => {
    const teamId = await setup();
    repo.generate(T);
    const before = JSON.stringify(repo.state.teams);
    repo.teamsState.matchActivity = { [teamId]: { busy: true, finished: false } };
    expect(await codeOf(swap(teamId))).toBe("match_in_progress");
    repo.teamsState.matchActivity = { [teamId]: { busy: false, finished: true } };
    expect(await codeOf(swap(teamId))).toBe("tournament_finished");
    expect(JSON.stringify(repo.state.teams)).toBe(before);
    expect(repo.state.audit.some((a) => a.action === "team.members.swapped")).toBe(false);
  });

  it("refus : rôles inversés (400), non-membre (404), joueur qui n'est pas capitaine (403)", async () => {
    const teamId = await setup();
    const inverted = await errorOf(
      teams.swapMembers(teamId, { starterUserId: "user-3", substituteUserId: "user-2" }, player(1)),
    );
    expect(inverted).toBeInstanceOf(BadRequestException);
    expect(
      await errorOf(
        teams.swapMembers(
          teamId,
          { starterUserId: "user-2", substituteUserId: "user-5" },
          player(1),
        ),
      ),
    ).toBeInstanceOf(NotFoundException);
    expect(await errorOf(swap(teamId, player(2)))).toBeInstanceOf(ForbiddenException);
  });
});
