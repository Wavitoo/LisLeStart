/**
 * Check-in et remplacement automatique des absents (#32) sur les dépôts en mémoire, en temps
 * virtuel : horloge injectée et planificateur en mémoire (`tick`), aucune attente réelle. Les
 * transactions en mémoire passent l'une après l'autre, comme derrière le verrou du tournoi, et
 * n'écrivent rien en cas d'erreur. Données fictives (example.test).
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  type HttpException,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { CheckInService } from "../src/check-in/check-in.service";
import { Clock } from "../src/common/clock";
import type {
  CheckInSettings,
  RegistrationTournament,
  StoredRegistration,
} from "../src/registrations/registrations.repository";
import { RegistrationsService } from "../src/registrations/registrations.service";
import { RedisConnections } from "../src/sync/redis.adapters";
import { MemorySyncScheduler } from "../src/sync/sync.ports";
import { InvitationsService } from "../src/teams/invitations.service";
import { TeamsService } from "../src/teams/teams.service";
import { MemoryCheckInRepository } from "./memory-check-in";

const REGISTER_AT = new Date("2027-01-10T12:00:00.000Z");
const OPENS = new Date("2027-01-23T07:00:00.000Z");
const CLOSES = new Date("2027-01-23T08:30:00.000Z");
const STARTS = new Date("2027-01-23T09:00:00.000Z");
const CHECK_IN: CheckInSettings = { opensAt: OPENS, closesAt: CLOSES, graceMinutes: 10 };
const S = "tournoi-solo";
const T = "tournoi-equipes";
const at = (hhmm: string) => new Date(`2027-01-23T${hhmm}Z`);

class TestClock extends Clock {
  time = new Date(REGISTER_AT);
  now(): Date {
    return new Date(this.time);
  }
  set(date: Date) {
    this.time = new Date(date);
  }
  plus(ms: number) {
    this.time = new Date(this.time.getTime() + ms);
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

let repo: MemoryCheckInRepository;
let clock: TestClock;
let scheduler: MemorySyncScheduler;
let registrations: RegistrationsService;
let teams: TeamsService;
let invitations: InvitationsService;
let service: CheckInService;

function newService(): CheckInService {
  return new CheckInService(
    repo.checkIn,
    registrations,
    clock,
    scheduler,
    new RedisConnections("redis://test.invalid:6379"),
  );
}

beforeEach(async () => {
  repo = new MemoryCheckInRepository();
  clock = new TestClock();
  scheduler = new MemorySyncScheduler({ now: () => clock.now().getTime() });
  const audit = new AuditService({} as never);
  registrations = new RegistrationsService(repo, audit, clock);
  teams = new TeamsService(repo, registrations, audit, clock);
  invitations = new InvitationsService(repo, teams, clock);
  service = newService();
  await service.onApplicationBootstrap();
  for (let n = 1; n <= 40; n += 1) repo.names.set(`user-${n}`, `Joueur Fictif ${n}`);
});

// --- Outils ---------------------------------------------------------------------------------

const errorOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).not.toBeNull();
  return error as HttpException;
};
const body = (e: HttpException) => e.getResponse() as Record<string, unknown>;
const conflict = async (p: Promise<unknown>) => {
  const e = await errorOf(p);
  expect(e).toBeInstanceOf(ConflictException);
  return body(e);
};
const conflictCode = async (p: Promise<unknown>) => (await conflict(p)).code;

/** Tournoi solo à `capacity` places, inscriptions ouvertes, avec check-in par défaut. */
const solo = (capacity: number, overrides: Partial<RegistrationTournament> = {}) =>
  repo.addTournament({
    id: S,
    mode: "open",
    capacity,
    startsAt: STARTS,
    checkIn: { ...CHECK_IN },
    ...overrides,
  });

/** Inscriptions dans l'ordre (une seconde d'écart : la file suit l'ordre d'arrivée). */
async function register(...ns: number[]) {
  for (const n of ns) {
    await registrations.register(S, { answers: {} }, player(n));
    clock.plus(1_000);
  }
}

const reg = (n: number, id = S): StoredRegistration =>
  repo.state.registrations.find((r) => r.tournamentId === id && r.userId === `user-${n}`)!;
const statusOf = (n: number, id = S) => reg(n, id).status;
const statuses = (ns: number[], id = S) => ns.map((n) => statusOf(n, id));
const actions = () => repo.state.audit.map((a) => a.action);

async function checkInAll(ns: number[], id = S) {
  for (const n of ns) await service.checkIn(id, player(n));
}

/** Tournoi par équipes : 3 titulaires max, 2 minimum, 1 remplaçant. */
const teamTournament = (capacity: number) =>
  repo.addTeamTournament({
    id: T,
    mode: "open",
    capacity,
    startsAt: STARTS,
    checkIn: { ...CHECK_IN },
  });

/** Équipe du capitaine `captain` ; `mates` titulaires de plus (par invitation). */
async function team(captain: number, mates: number[] = []) {
  const created = await teams.create(T, { name: `Équipe Fictive ${captain}` }, player(captain));
  for (const mate of mates) {
    const link = await invitations.create(
      created.team.id,
      { role: "starter", maxUses: 1, expiresInHours: 72 },
      player(captain),
    );
    await invitations.accept(link.token, player(mate));
  }
  clock.plus(1_000);
  return created.team.id;
}

// --- Réglage --------------------------------------------------------------------------------

describe("réglage de la plage (administrateur)", () => {
  beforeEach(() => solo(4, { checkIn: null }));

  it("valide ouverture < fermeture ≤ début, délai de grâce dans les bornes (400)", async () => {
    const bad = [
      { opensAt: CLOSES, closesAt: OPENS, graceMinutes: 10 },
      { opensAt: OPENS, closesAt: at("09:00:00.001"), graceMinutes: 10 },
      { opensAt: OPENS, closesAt: CLOSES, graceMinutes: 0 },
      { opensAt: OPENS, closesAt: CLOSES, graceMinutes: 121 },
    ];
    for (const input of bad) {
      expect(await errorOf(service.updateSettings(S, input, admin))).toBeInstanceOf(
        BadRequestException,
      );
    }
    const view = await service.updateSettings(S, { ...CHECK_IN }, admin);
    expect(view).toMatchObject({ state: "not_yet_open", window: CHECK_IN });
    expect(actions()).toContain("tournament.checkin.settings.changed");
  });

  it("fermeture déjà passée : 409 ; plage close : figée (409) ; null supprime avant la fermeture", async () => {
    clock.set(at("08:00:00.000"));
    expect(
      await conflictCode(
        service.updateSettings(
          S,
          { opensAt: at("07:00:00.000"), closesAt: at("08:00:00.000"), graceMinutes: 10 },
          admin,
        ),
      ),
    ).toBe("check_in_closes_in_past");
    await service.updateSettings(S, { ...CHECK_IN }, admin);
    expect((await service.updateSettings(S, null, admin)).state).toBe("not_configured");
    await service.updateSettings(S, { ...CHECK_IN }, admin);
    clock.set(CLOSES);
    expect(await conflictCode(service.updateSettings(S, null, admin))).toBe(
      "check_in_settings_locked",
    );
  });

  it("tournoi importé ou déjà généré : 409", async () => {
    repo.addTournament({ id: "importe", source: "startgg", readOnly: true, startsAt: STARTS });
    expect(await conflictCode(service.updateSettings("importe", { ...CHECK_IN }, admin))).toBe(
      "imported",
    );
    repo.generate(S);
    expect(await conflictCode(service.updateSettings(S, { ...CHECK_IN }, admin))).toBe("frozen");
  });

  it("planifie le traitement à la fermeture ; sans plage, plus de tâche", async () => {
    await service.updateSettings(S, { ...CHECK_IN }, admin);
    expect(scheduler.jobs.get(S)?.nextAt).toBe(CLOSES.getTime());
    await service.updateSettings(S, null, admin);
    expect(scheduler.jobs.has(S)).toBe(false);
  });
});

// --- Critère 1 : plage et éligibilité -------------------------------------------------------

describe("check-in dans la plage (critère 1)", () => {
  beforeEach(async () => {
    solo(4);
    await register(1, 2, 3, 4, 5);
  });

  it("refusé avant l'ouverture, accepté à l'ouverture exacte et juste avant la fermeture, refusé à la fermeture exacte et après", async () => {
    clock.set(new Date(OPENS.getTime() - 1));
    expect(await conflictCode(service.checkIn(S, player(1)))).toBe("check_in_not_open");
    clock.set(OPENS);
    expect((await service.checkIn(S, player(1))).checkedIn).toBe(true);
    clock.set(new Date(CLOSES.getTime() - 1));
    expect((await service.checkIn(S, player(2))).checkedIn).toBe(true);
    clock.set(CLOSES);
    expect(await conflictCode(service.checkIn(S, player(3)))).toBe("check_in_closed");
    clock.set(at("08:45:00.000"));
    expect(await conflictCode(service.checkIn(S, player(4)))).toBe("check_in_closed");
  });

  it("idempotent ; l'annulation remet à zéro tant que la plage est ouverte", async () => {
    clock.set(at("07:10:00.000"));
    await service.checkIn(S, player(1));
    const again = await service.checkIn(S, player(1));
    expect(again).toMatchObject({ checkedIn: true, checkedInAt: at("07:10:00.000") });
    expect(actions().filter((a) => a === "registration.checkedIn")).toHaveLength(1);
    expect(repo.state.teams.find((t) => t.id === reg(1).teamId)?.checkedIn).toBe(true);

    await service.cancel(S, player(1));
    await service.cancel(S, player(1)); // idempotent
    expect(reg(1).checkedInAt).toBeNull();
    expect(repo.state.teams.find((t) => t.id === reg(1).teamId)?.checkedIn).toBe(false);
    await service.checkIn(S, player(1));
    clock.set(CLOSES);
    expect(await conflictCode(service.cancel(S, player(1)))).toBe("check_in_closed");
  });

  it("seules les inscriptions ACCEPTED : chaque autre statut est refusé avec sa raison", async () => {
    clock.set(at("07:10:00.000"));
    expect(await conflict(service.checkIn(S, player(5)))).toMatchObject({
      code: "not_accepted",
      status: "waitlisted",
    });
    await registrations.cancelMine(S, player(4));
    expect(await conflict(service.checkIn(S, player(4)))).toMatchObject({
      code: "not_accepted",
      status: "cancelled",
    });
    await registrations.remove(S, reg(3).id, admin);
    expect(await conflict(service.checkIn(S, player(3)))).toMatchObject({
      code: "not_accepted",
      status: "rejected",
    });
    expect(await errorOf(service.checkIn(S, player(30)))).toBeInstanceOf(NotFoundException);
    // NO_SHOW : après la fermeture
    clock.set(CLOSES);
    await service.process(S);
    expect(statusOf(1)).toBe("no_show");
    expect(await conflictCode(service.checkIn(S, player(1)))).toBe("no_show");
    expect(await conflictCode(registrations.register(S, { answers: {} }, player(1)))).toBe(
      "no_show",
    );
  });

  it("mode validation : une demande PENDING est refusée", async () => {
    repo.addTournament({
      id: "valid",
      mode: "validation",
      capacity: 4,
      startsAt: STARTS,
      checkIn: { ...CHECK_IN },
    });
    await registrations.register("valid", { answers: {} }, player(1));
    clock.set(at("07:10:00.000"));
    expect(await conflict(service.checkIn("valid", player(1)))).toMatchObject({
      code: "not_accepted",
      status: "pending",
    });
  });

  it("sans plage : 409 et aucun comportement de #30 ne change", async () => {
    repo.addTournament({ id: "sans", mode: "open", capacity: 1, startsAt: STARTS });
    await registrations.register("sans", { answers: {} }, player(1));
    await registrations.register("sans", { answers: {} }, player(2));
    expect(await conflictCode(service.checkIn("sans", player(1)))).toBe("check_in_not_configured");
    clock.set(at("08:45:00.000"));
    await registrations.cancelMine("sans", player(1));
    // Promotion standard de #30, sans échéance ni lien
    expect(statusOf(2, "sans")).toBe("accepted");
    expect(reg(2, "sans").checkInDeadlineAt).toBeUndefined();
    expect((await service.process("sans")).applicable).toBe(false);
    expect(actions()).toContain("registration.promoted");
  });

  it("tournoi importé : 409", async () => {
    repo.addTournament({
      id: "importe",
      source: "startgg",
      readOnly: true,
      checkIn: { ...CHECK_IN },
    });
    expect(await conflictCode(service.checkIn("importe", player(1)))).toBe("imported");
  });

  it("vue « moi » : état, échéance, blocages", async () => {
    clock.set(at("06:00:00.000"));
    const before = await service.mine(S, player(1));
    expect(before).toMatchObject({
      state: "not_yet_open",
      status: "accepted",
      deadline: CLOSES,
      canCheckIn: false,
      blockers: [expect.objectContaining({ code: "not_yet_open" })],
    });
    expect((await service.mine(S, player(5))).blockers).toEqual([
      expect.objectContaining({ code: "not_accepted" }),
    ]);
  });
});

describe("check-in d'une équipe (capitaine)", () => {
  beforeEach(() => teamTournament(4));

  it("capitaine oui, simple membre 403 ; équipe incomplète refusée avec le détail", async () => {
    const complete = await team(1, [2]);
    const incomplete = await team(3);
    clock.set(at("07:10:00.000"));
    expect(await errorOf(service.checkIn(T, player(2)))).toBeInstanceOf(ForbiddenException);
    expect((await service.checkIn(T, player(1))).checkedIn).toBe(true);
    expect(await conflict(service.checkIn(T, player(3)))).toMatchObject({
      code: "roster_incomplete",
      missingStarters: 1,
    });
    expect((await service.mine(T, player(2))).isCaptain).toBe(false);
    expect(complete).not.toBe(incomplete);
  });

  it("un changement de composition qui rend l'équipe incomplète annule son check-in", async () => {
    const id = await team(1, [2]);
    clock.set(at("07:10:00.000"));
    await service.checkIn(T, player(1));
    const left = await teams.leave(id, player(2));
    expect(left).toEqual({ checkInCancelled: true });
    expect(reg(1, T).checkedInAt).toBeNull();
    expect(actions()).toContain("registration.checkInCancelled");
    expect(await conflictCode(service.checkIn(T, player(1)))).toBe("roster_incomplete");
  });

  it("changement de rôle : la vue de l'équipe le signale", async () => {
    const id = await team(1, [2]);
    clock.set(at("07:10:00.000"));
    await service.checkIn(T, player(1));
    const view = await teams.setRole(id, "user-2", "starter", player(1));
    expect(view.checkIn).toMatchObject({ checkedIn: true, cancelledByRosterChange: false });
    const view2 = await teams.setRole(id, "user-2", "substitute", player(1));
    expect(view2.checkIn).toMatchObject({ checkedIn: false, cancelledByRosterChange: true });
  });
});

// --- Critère 2 et 3 : remplacement et cascade -----------------------------------------------

describe("remplacement automatique des absents (critère 2)", () => {
  it("capacité N, k absents, m en attente : min(k, éligibles) promus dans l'ordre d'arrivée", async () => {
    solo(4);
    await register(1, 2, 3, 4, 5, 6, 7);
    clock.set(at("07:30:00.000"));
    await checkInAll([1, 2]);
    clock.set(CLOSES);
    const result = await service.process(S);
    expect(result).toMatchObject({ noShow: 2, promoted: 2, freePlaces: 0, pendingReplacements: 2 });
    expect(statuses([3, 4, 5, 6, 7])).toEqual([
      "no_show",
      "no_show",
      "accepted",
      "accepted",
      "waitlisted",
    ]);
    expect(reg(5).checkInDeadlineAt).toEqual(at("08:40:00.000"));
    // Lien vers l'inscription remplacée, dans l'ordre (noShowAt, id)
    expect([reg(5).replacesRegistrationId, reg(6).replacesRegistrationId].sort()).toEqual(
      [reg(3).id, reg(4).id].sort(),
    );
    expect(actions().filter((a) => a === "registration.replaced")).toHaveLength(2);
    expect(result.nextDeadline).toEqual(at("08:40:00.000"));
  });

  it("équipe incomplète en attente : sautée, mais gardée en liste avec son rang", async () => {
    teamTournament(2);
    await team(1, [2]);
    await team(3, [4]);
    await team(5); // incomplète, arrivée avant 7
    await team(7, [8]);
    clock.set(at("07:30:00.000"));
    await service.checkIn(T, player(1));
    clock.set(CLOSES);
    const result = await service.process(T);
    expect(result).toMatchObject({ noShow: 1, promoted: 1, skippedIncomplete: 1 });
    expect(statuses([3, 5, 7], T)).toEqual(["no_show", "waitlisted", "accepted"]);
    expect(reg(7, T).replacesRegistrationId).toBe(reg(3, T).id);
  });

  it("liste vide : les places restent libres ; places ≥ inscrits : aucun promu, absents exclus", async () => {
    solo(8);
    await register(1, 2, 3);
    clock.set(at("07:30:00.000"));
    await checkInAll([1]);
    clock.set(CLOSES);
    expect(await service.process(S)).toMatchObject({ noShow: 2, promoted: 0, freePlaces: 7 });
    expect(statuses([1, 2, 3])).toEqual(["accepted", "no_show", "no_show"]);
    expect((await service.process(S)).nextDeadline).toBeNull();
    expect(scheduler.jobs.has(S)).toBe(false);
  });

  it("le remplaçant qui confirme reste ; l'absent devient NO_SHOW et la place passe au suivant (cascade)", async () => {
    solo(2);
    await register(1, 2, 3, 4, 5);
    await service.resumeAll(); // tâche planifiée (comme après un réglage ou un redémarrage)
    clock.set(at("07:30:00.000"));
    await checkInAll([1]);
    // 08:30 : 2 absent → 3 promu (échéance 08:40)
    clock.set(CLOSES);
    await scheduler.tick();
    expect(statuses([2, 3])).toEqual(["no_show", "accepted"]);
    expect(scheduler.jobs.get(S)?.nextAt).toBe(at("08:40:00.000").getTime());
    // 08:40 exactement : 3 trop tard (fin exclue) → NO_SHOW ; 4 promu (échéance 08:50)
    clock.set(at("08:40:00.000"));
    expect(await conflictCode(service.checkIn(S, player(3)))).toBe("check_in_closed");
    await scheduler.tick();
    expect(statuses([3, 4])).toEqual(["no_show", "accepted"]);
    expect(reg(4).checkInDeadlineAt).toEqual(at("08:50:00.000"));
    expect(reg(4).replacesRegistrationId).toBe(reg(3).id);
    expect(reg(3).replacesRegistrationId).toBe(reg(2).id);
    // 4 confirme : il reste ; plus d'échéance en cours
    clock.set(at("08:45:00.000"));
    expect((await service.mine(S, player(4))).deadline).toEqual(at("08:50:00.000"));
    await service.checkIn(S, player(4));
    clock.set(at("08:50:00.000"));
    await scheduler.tick();
    expect(statuses([1, 4, 5])).toEqual(["accepted", "accepted", "waitlisted"]);
    expect(scheduler.jobs.has(S)).toBe(false);
  });

  it("cascade jusqu'à épuisement de la file", async () => {
    solo(1);
    await register(1, 2, 3);
    clock.set(CLOSES);
    await service.process(S);
    clock.set(at("08:40:00.000"));
    await service.process(S);
    clock.set(at("08:50:00.000"));
    const last = await service.process(S);
    expect(statuses([1, 2, 3])).toEqual(["no_show", "no_show", "no_show"]);
    expect(last).toMatchObject({ promoted: 0, freePlaces: 1, nextDeadline: null });
  });

  it("échéance bornée par le début ; plus de promotion à partir du début ; non confirmés → NO_SHOW", async () => {
    solo(1);
    await register(1, 2, 3);
    clock.set(at("08:55:00.000")); // traitement tardif (Redis en panne, par exemple)
    await service.process(S);
    expect(statusOf(2)).toBe("accepted");
    expect(reg(2).checkInDeadlineAt).toEqual(STARTS);
    clock.set(STARTS);
    const result = await service.process(S);
    expect(result).toMatchObject({ noShow: 1, promoted: 0 });
    expect(statuses([2, 3])).toEqual(["no_show", "waitlisted"]);
  });

  it("une annulation après la fermeture donne la place à un remplaçant (échéance) ; après le début, à personne", async () => {
    solo(2);
    await register(1, 2, 3, 4);
    clock.set(at("07:30:00.000"));
    await checkInAll([1, 2]);
    clock.set(at("08:35:00.000"));
    await registrations.cancelMine(S, player(1));
    expect(statusOf(3)).toBe("accepted");
    expect(reg(3).checkInDeadlineAt).toEqual(at("08:45:00.000"));
    expect(reg(3).replacesRegistrationId ?? null).toBeNull(); // place libérée, pas une absence
    clock.set(STARTS);
    await registrations.cancelMine(S, player(2));
    expect(statusOf(4)).toBe("waitlisted");
  });

  it("une équipe en attente devenue complète après la fermeture remplace un absent tout de suite", async () => {
    teamTournament(1);
    await team(1);
    await team(3);
    clock.set(CLOSES);
    await service.process(T);
    expect(statuses([1, 3], T)).toEqual(["no_show", "waitlisted"]);
    clock.set(at("08:33:00.000"));
    const link = await invitations.create(
      reg(3, T).teamId!,
      { role: "starter", maxUses: 1, expiresInHours: 1 },
      player(3),
    );
    await invitations.accept(link.token, player(4));
    expect(statusOf(3, T)).toBe("accepted");
    expect(reg(3, T).checkInDeadlineAt).toEqual(at("08:43:00.000"));
  });

  it("mode validation : la liste d'attente validée remplace les absents", async () => {
    repo.addTournament({
      id: "valid",
      mode: "validation",
      capacity: 1,
      startsAt: STARTS,
      checkIn: { ...CHECK_IN },
    });
    for (const n of [1, 2]) {
      await registrations.register("valid", { answers: {} }, player(n));
      await registrations.accept("valid", reg(n, "valid").id, admin);
      clock.plus(1_000);
    }
    expect(statuses([1, 2], "valid")).toEqual(["accepted", "waitlisted"]);
    clock.set(CLOSES);
    await service.process("valid");
    expect(statuses([1, 2], "valid")).toEqual(["no_show", "accepted"]);
  });

  it("historique conservé : rien n'est supprimé, l'équipe de l'absent reste", async () => {
    solo(1);
    await register(1, 2);
    const before = repo.state.registrations.length;
    const teamOf1 = reg(1).teamId;
    clock.set(CLOSES);
    await service.process(S);
    expect(repo.state.registrations).toHaveLength(before);
    expect(reg(1)).toMatchObject({ status: "no_show", teamId: teamOf1, noShowAt: CLOSES });
    expect(repo.state.teams.some((t) => t.id === teamOf1)).toBe(true);
  });
});

describe("idempotence et concurrence (critère 3)", () => {
  it("traiter deux fois à la même heure donne le même état, sans double promotion", async () => {
    solo(2);
    await register(1, 2, 3, 4);
    clock.set(CLOSES);
    await service.process(S);
    const state = structuredClone(repo.state.registrations);
    const audit = repo.state.audit.length;
    const second = await service.process(S);
    expect(second).toMatchObject({ noShow: 0, promoted: 0 });
    expect(repo.state.registrations).toEqual(state);
    expect(repo.state.audit).toHaveLength(audit); // aucune entrée pour une passe sans effet
  });

  it("deux traitements simultanés : un seul effet", async () => {
    solo(1);
    await register(1, 2, 3);
    clock.set(CLOSES);
    const [a, b] = await Promise.all([service.process(S), service.process(S)]);
    expect(a.promoted + b.promoted).toBe(1);
    expect(a.noShow + b.noShow).toBe(1);
    expect(statuses([1, 2, 3])).toEqual(["no_show", "accepted", "waitlisted"]);
  });

  it("check-in et traitement simultanés à l'échéance : fin exclue, quel que soit l'ordre", async () => {
    solo(1);
    await register(1, 2);
    clock.set(CLOSES);
    const [checkIn, processed] = await Promise.allSettled([
      service.checkIn(S, player(1)),
      service.process(S),
    ]);
    expect(checkIn.status).toBe("rejected");
    expect(processed.status).toBe("fulfilled");
    expect(statuses([1, 2])).toEqual(["no_show", "accepted"]);
    // Juste avant l'échéance, le check-in gagne et le traitement ne touche à rien
    repo.state.registrations = [];
    repo.state.teams = [];
    clock.set(REGISTER_AT);
    await register(1, 2);
    clock.set(new Date(CLOSES.getTime() - 1));
    await Promise.all([service.checkIn(S, player(1)), service.process(S)]);
    clock.set(CLOSES);
    await service.process(S);
    expect(statuses([1, 2])).toEqual(["accepted", "waitlisted"]);
  });
});

describe("déclencheurs", () => {
  it("reprise après redémarrage : le planificateur est reconstruit depuis la base", async () => {
    solo(1);
    await register(1, 2);
    await service.updateSettings(S, null, admin);
    await service.updateSettings(S, { ...CHECK_IN }, admin);
    // Redémarrage : nouveau planificateur vide, nouveau service
    scheduler = new MemorySyncScheduler({ now: () => clock.now().getTime() });
    service = newService();
    await service.onApplicationBootstrap();
    expect(scheduler.jobs.has(S)).toBe(true);
    clock.set(CLOSES);
    await scheduler.tick(); // passe de reprise : replanifie à la fermeture
    await scheduler.tick();
    expect(statuses([1, 2])).toEqual(["no_show", "accepted"]);
    expect(scheduler.jobs.get(S)?.nextAt).toBe(at("08:40:00.000").getTime());
  });

  it("Redis indisponible : aucune tâche, mais le traitement avant génération suffit", async () => {
    scheduler.up = false;
    solo(1);
    await register(1, 2);
    clock.set(at("08:45:00.000"));
    expect(await scheduler.tick()).toBe(0);
    expect(statusOf(1)).toBe("accepted");
    // Avant génération : traitement opportuniste ; le remplaçant (échéance 08:55) bloque
    expect(
      await conflict(
        service.beforeGeneration(S, { confirmExcludeUnchecked: false, actorId: admin.id }),
      ),
    ).toMatchObject({
      code: "check_in_pending",
      pending: [expect.objectContaining({ registrationId: reg(2).id, isReplacement: true })],
    });
    expect(statuses([1, 2])).toEqual(["no_show", "accepted"]);
  });

  it("déclencheur administrateur : idempotent, comptes sans nom", async () => {
    solo(1);
    await register(1, 2);
    clock.set(CLOSES);
    const first = await service.process(S, admin.id);
    expect(first).toMatchObject({ applicable: true, noShow: 1, promoted: 1 });
    expect(JSON.stringify(first)).not.toContain("Joueur Fictif");
    expect(await service.process(S, admin.id)).toMatchObject({ noShow: 0, promoted: 0 });
  });
});

describe("garde-fou de génération", () => {
  it("refusée tant qu'une échéance court (409 avec la liste) ; avec confirmation : NO_SHOW sans promotion", async () => {
    solo(2);
    await register(1, 2, 3, 4);
    clock.set(at("07:30:00.000"));
    await checkInAll([1]);
    clock.set(CLOSES);
    await service.process(S); // 2 absent → 3 promu
    clock.set(at("08:35:00.000"));
    const refused = await conflict(
      service.beforeGeneration(S, { confirmExcludeUnchecked: false, actorId: admin.id }),
    );
    expect(refused.pending).toEqual([
      {
        registrationId: reg(3).id,
        teamId: reg(3).teamId,
        deadline: at("08:40:00.000"),
        isReplacement: true,
      },
    ]);
    await service.beforeGeneration(S, { confirmExcludeUnchecked: true, actorId: admin.id });
    expect(statuses([1, 2, 3, 4])).toEqual(["accepted", "no_show", "no_show", "waitlisted"]);
    expect(repo.state.audit.at(-1)).toMatchObject({
      actorId: admin.id,
      action: "registration.noShow",
      after: expect.objectContaining({ cause: "excluded_before_generation" }),
    });
  });

  it("avant la fermeture, les inscrits sans check-in bloquent aussi la génération", async () => {
    solo(2);
    await register(1, 2);
    clock.set(at("07:30:00.000"));
    await checkInAll([1]);
    expect(
      await conflictCode(
        service.beforeGeneration(S, { confirmExcludeUnchecked: false, actorId: null }),
      ),
    ).toBe("check_in_pending");
  });

  it("administrateur : check-in au nom d'une équipe, remise d'un NO_SHOW s'il reste une place", async () => {
    solo(2);
    await register(1, 2, 3);
    clock.set(CLOSES);
    await service.process(S); // 1, 2 → NO_SHOW ; 3 promu, une place libre
    const row = await service.adminCheckIn(S, reg(1).teamId!, admin);
    expect(row).toMatchObject({ status: "accepted", state: "confirmed" });
    expect(actions()).toContain("registration.reinstated");
    expect(await conflictCode(service.adminCheckIn(S, reg(2).teamId!, admin))).toBe(
      "no_free_place",
    );
    expect(await errorOf(service.adminCheckIn(S, "equipe-inconnue", admin))).toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe("vie privée et audit", () => {
  it("lecture publique sans nom ; rapport avec pseudos ; audit sans pseudo", async () => {
    solo(1);
    await register(1, 2);
    clock.set(CLOSES);
    await service.process(S);
    const view = await service.publicState(S);
    expect(view).toMatchObject({ expected: 1, checkedIn: 0, pendingReplacements: 1, noShow: 1 });
    expect(JSON.stringify(view)).not.toContain("Joueur Fictif");
    const report = await service.report(S);
    expect(report.rows.map((r) => [r.members, r.state])).toEqual([
      [["Joueur Fictif 1"], "replaced"],
      [["Joueur Fictif 2"], "pending_replacement"],
    ]);
    expect(report.rows[0]!.replacedBy).toBe(reg(2).id);
    expect(JSON.stringify(repo.state.audit)).not.toContain("Joueur Fictif");
    expect(repo.state.audit.filter((a) => a.actorId === null).map((a) => a.action)).toEqual([
      "registration.noShow",
      "registration.replaced",
      "tournament.checkin.processed",
    ]);
  });
});

describe("cas d'erreur et reprise", () => {
  it("tournoi inconnu : 404 sur les lectures ; le job retire sa tâche", async () => {
    for (const p of [service.publicState("x"), service.mine("x", player(1)), service.report("x")]) {
      expect(await errorOf(p)).toBeInstanceOf(NotFoundException);
    }
    await service.runJob("x");
    expect(repo.state.audit).toHaveLength(0);
  });

  it("supprimer une plage absente ne change rien", async () => {
    solo(4, { checkIn: null });
    expect(await service.updateSettings(S, null, admin)).toMatchObject({ window: null });
    expect(actions()).not.toContain("tournament.checkin.settings.changed");
  });

  it("annulation refusée sans inscription acceptée ; rien à annuler sans check-in ; figée après génération", async () => {
    solo(1);
    await register(1, 2);
    clock.set(at("07:30:00.000"));
    expect(await conflictCode(service.cancel(S, player(2)))).toBe("not_accepted");
    await service.cancel(S, player(1));
    await service.checkIn(S, player(1));
    repo.state.generated.push(S);
    expect(await conflictCode(service.cancel(S, player(1)))).toBeDefined();
  });

  it("administrateur : plage absente, équipe inconnue, statut refusé", async () => {
    solo(1, { checkIn: null });
    await register(1);
    expect(await conflictCode(service.adminCheckIn(S, "inconnue", admin))).toBe(
      "check_in_not_configured",
    );
    expect(await conflictCode(service.adminCancelImportedCheckIn(S, "inconnue", admin))).toBe(
      "check_in_not_configured",
    );
    await service.updateSettings(S, { ...CHECK_IN }, admin);
    expect(await errorOf(service.adminCheckIn(S, "inconnue", admin))).toBeInstanceOf(
      NotFoundException,
    );
    expect(await errorOf(service.adminCancelImportedCheckIn(S, "inconnue", admin))).toBeInstanceOf(
      NotFoundException,
    );
  });

  it("reprise : base indisponible ou planificateur absent, aucune tâche", async () => {
    const original = repo.checkIn.resumable.bind(repo.checkIn);
    repo.checkIn.resumable = () => Promise.reject(new Error("base"));
    expect(await service.resumeAll()).toBe(0);
    repo.checkIn.resumable = original;
    solo(4);
    scheduler.available = () => false;
    expect(await service.resumeAll()).toBe(0);
  });
});

describe("vue « moi » : blocages et génération", () => {
  const codes = async (n: number) =>
    (await service.mine(S, player(n))).blockers.map((b: { code: string }) => b.code);

  it("sans plage, absent, échéance passée, phase générée", async () => {
    solo(2, { checkIn: null });
    await register(1, 2, 3);
    expect(await codes(1)).toEqual(["not_configured"]);
    await service.updateSettings(S, { ...CHECK_IN }, admin);
    clock.set(at("09:00:00.000"));
    expect(await codes(1)).toContain("deadline_passed");
    expect(await codes(3)).toContain("not_accepted");
    reg(2).status = "no_show";
    expect(await codes(2)).toContain("no_show");
    repo.state.generated.push(S);
    expect(await codes(1)).toContain("frozen");
    expect(await conflictCode(service.checkIn(S, player(1)))).toBeDefined();
  });

  it("administrateur : refus après génération", async () => {
    solo(1);
    await register(1, 2);
    clock.set(at("07:30:00.000"));
    repo.state.generated.push(S);
    expect(await conflictCode(service.adminCheckIn(S, reg(1).teamId!, admin))).toBeDefined();
    expect(
      await conflictCode(service.adminCancelImportedCheckIn(S, reg(1).teamId!, admin)),
    ).toBeDefined();
  });
});
