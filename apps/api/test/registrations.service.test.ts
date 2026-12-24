/**
 * Règles des inscriptions (#30) sur le dépôt en mémoire : modes, places, liste d'attente,
 * promotions, équipe solo, champs, gel et audit. Les transactions en mémoire passent l'une après
 * l'autre (comme derrière le verrou du tournoi) et n'écrivent rien en cas d'erreur ; la même
 * garantie sur un vrai PostgreSQL est vérifiée par registrations.postgres.test.ts.
 */
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { AuditService } from "../src/audit/audit.service";
import { Clock } from "../src/common/clock";
import type { RegistrationTournament } from "../src/registrations/registrations.repository";
import { RegistrationsService } from "../src/registrations/registrations.service";
import { fieldsBodySchema } from "../src/registrations/registration-fields";
import { MemoryRegistrationsRepository } from "./memory-registrations";

const NOW = new Date("2027-01-10T12:00:00.000Z");
const T = "tournoi-1";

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

let repo: MemoryRegistrationsRepository;
let clock: TestClock;
let service: RegistrationsService;

beforeEach(() => {
  repo = new MemoryRegistrationsRepository();
  clock = new TestClock();
  service = new RegistrationsService(repo, new AuditService({} as never), clock);
  for (let n = 1; n <= 10; n += 1) repo.names.set(`user-${n}`, `Joueur Fictif ${n}`);
});

const tournament = (overrides: Partial<RegistrationTournament> = {}) =>
  repo.addTournament({ id: T, mode: "open", capacity: 2, ...overrides });

const register = (n: number, answers?: unknown) => service.register(T, { answers }, player(n));
const statusOf = (n: number) =>
  repo.state.registrations.find((r) => r.userId === `user-${n}`)?.status;
const conflictCode = async (promise: Promise<unknown>) => {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConflictException);
  return ((error as ConflictException).getResponse() as { code: string }).code;
};
const teamsOf = () => repo.state.teams.filter((t) => t.tournamentId === T);
const actions = () => repo.state.audit.map((a) => a.action);

describe("modes d'inscription", () => {
  it("CLOSED par défaut : 409 closed", async () => {
    repo.addTournament({ id: T });
    expect(await conflictCode(register(1))).toBe("closed");
  });

  it("OPEN : acceptée tant qu'il reste une place, puis liste d'attente", async () => {
    tournament();
    expect((await register(1)).registration).toMatchObject({
      status: "accepted",
      waitlistPosition: null,
    });
    expect((await register(2)).registration.status).toBe("accepted");
    expect((await register(3)).registration).toMatchObject({
      status: "waitlisted",
      waitlistPosition: 1,
    });
    expect((await register(4)).registration).toMatchObject({
      status: "waitlisted",
      waitlistPosition: 2,
    });
    expect(await service.summary(T)).toMatchObject({
      state: "full",
      capacity: 2,
      accepted: 2,
      available: 0,
      waitlisted: 2,
    });
  });

  it("VALIDATION : PENDING, ne prend pas de place", async () => {
    tournament({ mode: "validation" });
    expect((await register(1)).registration.status).toBe("pending");
    expect(await service.summary(T)).toMatchObject({
      pending: 1,
      accepted: 0,
      available: 2,
      state: "open",
    });
  });

  it("fenêtre de dates : bornes exactes sur l'horloge du serveur", async () => {
    tournament({ opensAt: new Date(NOW.getTime() + 1) });
    expect(await conflictCode(register(1))).toBe("not_yet_open");
    clock.time = new Date(NOW.getTime() + 1); // ouverture incluse
    expect((await register(1)).created).toBe(true);

    repo.state.tournaments[T]!.closesAt = new Date(NOW.getTime() + 2);
    clock.time = new Date(NOW.getTime() + 2); // fermeture exclue
    expect(await conflictCode(register(2))).toBe("ended");
  });

  it("tournoi importé (lecture seule) : 409 imported", async () => {
    tournament({ source: "startgg", readOnly: true });
    expect(await conflictCode(register(1))).toBe("imported");
    expect(
      await conflictCode(
        service.updateSettings(T, { mode: "open", opensAt: null, closesAt: null }, admin),
      ),
    ).toBe("imported");
  });

  it("tournoi par équipe : 409 team_tournament (issue #31)", async () => {
    tournament({ teamSize: 5 });
    const error = (await register(1).catch((e: unknown) => e)) as ConflictException;
    expect(error.getResponse()).toMatchObject({ code: "team_tournament" });
    expect(error.message).toContain("#31");
  });
});

describe("places et liste d'attente", () => {
  it("capacité 0 : tout le monde en attente", async () => {
    tournament({ capacity: 0 });
    expect((await register(1)).registration.status).toBe("waitlisted");
  });

  it("capacité 1 : une acceptée, la suivante en attente", async () => {
    tournament({ capacity: 1 });
    await register(1);
    await register(2);
    expect([statusOf(1), statusOf(2)]).toEqual(["accepted", "waitlisted"]);
  });

  it("capacité N : ordre d'arrivée déterministe (heure, puis identifiant)", async () => {
    tournament({ capacity: 1 });
    await register(1);
    clock.time = new Date(NOW.getTime() + 5_000);
    await register(2);
    clock.time = new Date(NOW.getTime() + 1_000); // même file, arrivée datée plus tôt
    await register(3);
    clock.time = new Date(NOW.getTime() + 1_000); // même heure : départage par identifiant
    await register(4);
    const ranks = await Promise.all([3, 4, 2].map((n) => service.mine(T, player(n))));
    expect(ranks.map((r) => r.waitlistPosition)).toEqual([1, 2, 3]);
  });

  it("annulation d'un accepté : la première personne en attente est promue", async () => {
    tournament({ capacity: 1 });
    await register(1);
    await register(2);
    await register(3);
    await service.cancelMine(T, player(1));
    expect([statusOf(1), statusOf(2), statusOf(3)]).toEqual([
      "cancelled",
      "accepted",
      "waitlisted",
    ]);
    expect((await service.mine(T, player(3))).waitlistPosition).toBe(1);
    expect(repo.state.audit.at(-1)).toMatchObject({
      actorId: null,
      action: "registration.promoted",
      target: `tournament:${T}`,
      after: { userId: "user-2", from: "waitlisted", status: "accepted" },
    });
  });

  it("refus et retrait d'un accepté : promotion", async () => {
    tournament({ capacity: 1, mode: "open" });
    await register(1);
    await register(2);
    await register(3);
    const reg1 = repo.state.registrations.find((r) => r.userId === "user-1")!;
    await service.reject(T, reg1.id, "Tournoi réservé au club.", admin);
    expect(statusOf(2)).toBe("accepted");
    const reg2 = repo.state.registrations.find((r) => r.userId === "user-2")!;
    await service.remove(T, reg2.id, admin);
    expect([statusOf(2), statusOf(3)]).toEqual(["rejected", "accepted"]);
    expect(actions()).toEqual([
      "registration.rejected",
      "registration.promoted",
      "registration.removed",
      "registration.promoted",
    ]);
  });

  it("capacité augmentée : plusieurs promotions dans l'ordre", async () => {
    tournament({ capacity: 2 });
    for (const n of [1, 2, 3, 4, 5]) await register(n);
    await service.updateSettings(
      T,
      { mode: "open", opensAt: null, closesAt: null, capacity: 4 },
      admin,
    );
    expect([3, 4, 5].map(statusOf)).toEqual(["accepted", "accepted", "waitlisted"]);
    expect(actions()).toEqual([
      "registration.settings.changed",
      "registration.promoted",
      "registration.promoted",
    ]);
    expect(teamsOf()).toHaveLength(4);
  });

  it("capacité réduite sous le nombre d'acceptés : 409, personne n'est retiré", async () => {
    tournament({ capacity: 3 });
    for (const n of [1, 2, 3]) await register(n);
    const lower = { mode: "open" as const, opensAt: null, closesAt: null, capacity: 2 };
    expect(await conflictCode(service.updateSettings(T, lower, admin))).toBe(
      "capacity_below_accepted",
    );
    expect([1, 2, 3].map(statusOf)).toEqual(["accepted", "accepted", "accepted"]);
    // Exactement le nombre d'acceptés : permis
    await service.updateSettings(T, { ...lower, capacity: 3 }, admin);
  });

  it("capacité sous les qualifiés de la première étape : 409", async () => {
    tournament({ capacity: 8, firstStageQualifiers: 4 });
    const settings = { mode: "open" as const, opensAt: null, closesAt: null, capacity: 4 };
    expect(await conflictCode(service.updateSettings(T, settings, admin))).toBe(
      "capacity_below_qualifiers",
    );
  });

  it("concurrence : N demandes simultanées pour la dernière place, une seule acceptée", async () => {
    tournament({ capacity: 1 });
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => register(n)));
    const statuses = results.map((r) => r.registration.status);
    expect(statuses.filter((s) => s === "accepted")).toHaveLength(1);
    expect(statuses.filter((s) => s === "waitlisted")).toHaveLength(4);
    const ranks = results.map((r) => r.registration.waitlistPosition).filter((p) => p !== null);
    expect(ranks.sort()).toEqual([1, 2, 3, 4]);
    expect(teamsOf()).toHaveLength(1);
  });

  it("concurrence : promotion et annulation simultanées, sans doublon", async () => {
    tournament({ capacity: 1 });
    await register(1);
    await register(2);
    await Promise.all([service.cancelMine(T, player(1)), service.cancelMine(T, player(2))]);
    expect([statusOf(1), statusOf(2)]).toEqual(["cancelled", "cancelled"]);
    expect(teamsOf()).toHaveLength(0);

    await register(3);
    await register(4);
    await Promise.all([service.cancelMine(T, player(3)), register(5)]);
    const accepted = repo.state.registrations.filter((r) => r.status === "accepted");
    expect(accepted).toHaveLength(1);
    expect(teamsOf()).toHaveLength(1);
    expect(teamsOf()[0]!.members).toEqual([accepted[0]!.userId]);
  });

  it("atomicité : une panne au milieu n'écrit rien", async () => {
    tournament({ capacity: 1 });
    await register(1);
    await register(2);
    const before = structuredClone(repo.state);
    repo.beforeWrite = (operation) => {
      if (operation === "audit") throw new Error("panne simulée");
    };
    await expect(service.cancelMine(T, player(1))).rejects.toThrow("panne simulée");
    expect(repo.state).toEqual(before);
    expect([statusOf(1), statusOf(2)]).toEqual(["accepted", "waitlisted"]);
  });

  it("réinscription après annulation : fin de file, réponses effacées entre-temps", async () => {
    tournament({ capacity: 1 });
    await register(1);
    await register(2);
    await register(3);
    await service.cancelMine(T, player(2));
    expect(repo.state.registrations.find((r) => r.userId === "user-2")!.answers).toEqual({});
    clock.time = new Date(NOW.getTime() + 60_000);
    const again = await register(2);
    expect(again).toMatchObject({
      created: true,
      registration: { status: "waitlisted", waitlistPosition: 2 },
    });
    expect(repo.state.registrations.filter((r) => r.userId === "user-2")).toHaveLength(1);
  });

  it("refusé : pas de nouvelle demande", async () => {
    tournament({ mode: "validation" });
    await register(1);
    await service.reject(T, repo.state.registrations[0]!.id, null, admin);
    expect(await conflictCode(register(1))).toBe("rejected");
  });

  it("double inscription : idempotente, état actuel inchangé", async () => {
    tournament();
    const first = await register(1);
    const second = await register(1);
    expect(first.created).toBe(true);
    expect(second).toEqual({ created: false, registration: first.registration });
    expect(repo.state.registrations).toHaveLength(1);
  });
});

describe("mode validation : décisions de l'administrateur", () => {
  it("accepte s'il reste une place, sinon liste d'attente validée puis promotion", async () => {
    tournament({ mode: "validation", capacity: 1 });
    await register(1);
    await register(2);
    const [r1, r2] = repo.state.registrations;
    expect((await service.accept(T, r1!.id, admin)).status).toBe("accepted");
    expect((await service.accept(T, r2!.id, admin)).status).toBe("waitlisted");
    // Déjà en liste d'attente et toujours complet : refus explicite, plus de faux succès
    expect(await conflictCode(service.accept(T, r2!.id, admin))).toBe("full");
    await service.cancelMine(T, player(1));
    expect(statusOf(2)).toBe("accepted");
    expect(repo.state.registrations[1]).toMatchObject({ decidedById: admin.id });
  });

  it("refus avec motif, visible de l'auteur ; inscription inconnue : 404", async () => {
    tournament({ mode: "validation" });
    await register(1);
    await service.reject(T, repo.state.registrations[0]!.id, "Complet côté organisation.", admin);
    expect(await service.mine(T, player(1))).toMatchObject({
      status: "rejected",
      reason: "Complet côté organisation.",
    });
    await expect(service.accept(T, "absente", admin)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("une demande annulée ne peut pas être acceptée", async () => {
    tournament({ mode: "validation" });
    await register(1);
    await service.cancelMine(T, player(1));
    expect(await conflictCode(service.accept(T, repo.state.registrations[0]!.id, admin))).toBe(
      "cancelled",
    );
  });
});

describe("équipe solo", () => {
  it("créée à l'acceptation : nom = pseudo, seed nul, un membre", async () => {
    tournament();
    await register(1);
    expect(teamsOf()).toEqual([
      {
        id: expect.any(String),
        tournamentId: T,
        name: "Joueur Fictif 1",
        seed: null,
        members: ["user-1"],
      },
    ]);
    expect(repo.state.registrations[0]!.teamId).toBe(teamsOf()[0]!.id);
  });

  it("pas d'équipe en attente ni en validation", async () => {
    tournament({ capacity: 0 });
    await register(1);
    expect(teamsOf()).toHaveLength(0);
  });

  it("supprimée à l'annulation avant génération, inchangée après (forfait : #45)", async () => {
    tournament();
    await register(1);
    await register(2);
    await service.cancelMine(T, player(1));
    expect(teamsOf().map((t) => t.members)).toEqual([["user-2"]]);

    repo.generate(T);
    const error = (await service
      .cancelMine(T, player(2))
      .catch((e: unknown) => e)) as ConflictException;
    expect(error.getResponse()).toMatchObject({ code: "frozen" });
    expect(error.message).toContain("forfait");
    expect(teamsOf()).toHaveLength(1);
    expect(statusOf(2)).toBe("accepted");
  });
});

describe("gel après génération des matchs", () => {
  beforeEach(async () => {
    tournament();
    await register(1);
    repo.generate(T);
  });

  it("inscription, réglages, champs, décisions et réponses refusés", async () => {
    expect(await conflictCode(register(2))).toBe("frozen");
    expect(
      await conflictCode(
        service.updateSettings(T, { mode: "closed", opensAt: null, closesAt: null }, admin),
      ),
    ).toBe("frozen");
    expect(await conflictCode(service.replaceFields(T, { fields: [] }, admin))).toBe("frozen");
    expect(await conflictCode(service.remove(T, repo.state.registrations[0]!.id, admin))).toBe(
      "frozen",
    );
    expect(await conflictCode(service.updateMine(T, { answers: {} }, player(1)))).toBe("frozen");
    expect((await service.summary(T)).state).toBe("frozen");
  });

  it("une demande déjà active reste lisible et idempotente", async () => {
    expect((await register(1)).created).toBe(false);
  });
});

describe("réglages", () => {
  it("fermeture après le début du tournoi : 400 sur closesAt", async () => {
    tournament();
    const error = await service
      .updateSettings(
        T,
        { mode: "open", opensAt: null, closesAt: new Date("2027-01-23T09:00:00.001Z") },
        admin,
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      errors: [{ field: "closesAt" }],
    });
  });

  it("tournoi sur invitation : le mode ouvert est refusé, la validation permise", async () => {
    tournament({ isPublic: false, mode: "closed" });
    const settings = { mode: "open" as const, opensAt: null, closesAt: null };
    expect(await conflictCode(service.updateSettings(T, settings, admin))).toBe("invite_only");
    await service.updateSettings(T, { ...settings, mode: "validation" }, admin);
  });

  it("changer de mode ne touche pas aux demandes existantes", async () => {
    tournament({ mode: "validation" });
    await register(1);
    await service.updateSettings(T, { mode: "open", opensAt: null, closesAt: null }, admin);
    expect(statusOf(1)).toBe("pending");
    expect(repo.state.audit[0]).toMatchObject({
      action: "registration.settings.changed",
      before: { mode: "validation", capacity: 2 },
      after: { mode: "open", capacity: 2 },
    });
  });
});

describe("champs personnalisés et réponses", () => {
  const fields = (list: unknown[]) => fieldsBodySchema.parse({ fields: list });
  const poste = {
    key: "poste",
    label: "Poste",
    type: "single_choice",
    required: true,
    choices: [
      { key: "attaque", label: "Attaque" },
      { key: "defense", label: "Défense" },
    ],
  };
  const pseudo = { key: "pseudo_jeu", label: "Pseudo en jeu", type: "short_text" };

  beforeEach(async () => {
    tournament();
    await service.replaceFields(T, fields([poste, pseudo]), admin);
  });

  it("réponses validées à l'inscription : obligatoire, champ inconnu, type", async () => {
    const error = (await register(1, { pseudo_jeu: 12, age: 30 }).catch(
      (e: unknown) => e,
    )) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    expect(
      (error.getResponse() as { errors: Array<{ field: string }> }).errors.map((e) => e.field),
    ).toEqual(["answers.pseudo_jeu", "answers.age"]);
    expect(repo.state.registrations).toHaveLength(0);
    const ok = await register(1, { poste: "attaque", pseudo_jeu: " <i>Zorro</i> " });
    expect(ok.registration.answers).toEqual({ poste: "attaque", pseudo_jeu: "<i>Zorro</i>" });
  });

  it("évolution après inscription : facultatif ajouté oui, obligatoire non, type non", async () => {
    await register(1, { poste: "attaque", pseudo_jeu: "Zorro" });
    const comment = { key: "commentaire", label: "Commentaire", type: "long_text" };
    await service.replaceFields(T, fields([poste, pseudo, comment]), admin);
    expect(
      await conflictCode(
        service.replaceFields(
          T,
          fields([poste, pseudo, { ...comment, key: "licence", type: "boolean", required: true }]),
          admin,
        ),
      ),
    ).toBe("fields_locked");
    expect(
      await conflictCode(
        service.replaceFields(T, fields([poste, { ...pseudo, type: "long_text" }]), admin),
      ),
    ).toBe("fields_locked");
  });

  it("archivage : les réponses restent, et survivent à la modification de mes réponses", async () => {
    await register(1, { poste: "attaque", pseudo_jeu: "Zorro" });
    await service.replaceFields(T, fields([poste]), admin);
    expect((await service.fields(T)).map((f) => f.key)).toEqual(["poste"]);
    expect(repo.state.fields.find((f) => f.key === "pseudo_jeu")!.archivedAt).not.toBeNull();

    // Le champ archivé n'est plus modifiable, sa réponse reste
    await expect(
      service.updateMine(T, { answers: { poste: "defense", pseudo_jeu: "Autre" } }, player(1)),
    ).rejects.toBeInstanceOf(BadRequestException);
    const mine = await service.updateMine(T, { answers: { poste: "defense" } }, player(1));
    expect(mine.answers).toEqual({ pseudo_jeu: "Zorro", poste: "defense" });
  });

  it("modifier mes réponses : revalidées ; refusé hors fenêtre ou après annulation", async () => {
    await register(1, { poste: "attaque" });
    await expect(service.updateMine(T, { answers: {} }, player(1))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await service.updateSettings(T, { mode: "closed", opensAt: null, closesAt: null }, admin);
    expect(
      await conflictCode(service.updateMine(T, { answers: { poste: "defense" } }, player(1))),
    ).toBe("closed");
    await service.cancelMine(T, player(1));
    expect(
      await conflictCode(service.updateMine(T, { answers: { poste: "defense" } }, player(1))),
    ).toBe("not_active");
  });

  it("sans inscription : un champ retiré est supprimé, pas archivé", async () => {
    await service.replaceFields(T, fields([poste]), admin);
    expect(repo.state.fields.map((f) => f.key)).toEqual(["poste"]);
  });
});

describe("audit", () => {
  it("entrées des décisions et promotions : identifiants seulement, ni pseudo, ni réponse, ni motif", async () => {
    tournament({ mode: "validation", capacity: 1 });
    await service.replaceFields(
      T,
      fieldsBodySchema.parse({
        fields: [{ key: "pseudo_jeu", label: "Pseudo en jeu", type: "short_text" }],
      }),
      admin,
    );
    await register(1, { pseudo_jeu: "ReponseSecrete" });
    await register(2, { pseudo_jeu: "AutreReponse" });
    const [r1, r2] = repo.state.registrations;
    await service.accept(T, r1!.id, admin);
    await service.accept(T, r2!.id, admin);
    await service.reject(T, r1!.id, "MotifConfidentiel", admin);
    expect(actions()).toEqual([
      "registration.fields.changed",
      "registration.accepted",
      "registration.accepted",
      "registration.rejected",
      "registration.promoted",
    ]);
    const journal = JSON.stringify(repo.state.audit);
    for (const secret of [
      "Joueur Fictif",
      "ReponseSecrete",
      "AutreReponse",
      "MotifConfidentiel",
      "Pseudo en jeu",
    ]) {
      expect(journal).not.toContain(secret);
    }
    expect(repo.state.audit[0]!.after).toEqual({
      added: ["pseudo_jeu"],
      kept: [],
      archived: [],
      removed: [],
    });
  });
});

describe("cas d'erreur des décisions et lectures", () => {
  const idOf = (n: number) => repo.state.registrations.find((r) => r.userId === `user-${n}`)!.id;
  const setStatus = (n: number, status: string) => {
    repo.state.registrations.find((r) => r.userId === `user-${n}`)!.status = status as never;
  };

  it("tournoi inconnu : 404 sur les lectures et les écritures", async () => {
    for (const p of [
      service.fields("x"),
      service.mine("x", player(1)),
      service.list("x", { limit: 10 } as never),
      service.register("x", { answers: {} }, player(1)),
      service.updateMine("x", { answers: {} }, player(1)),
      service.cancelMine("x", player(1)),
    ]) {
      expect(await p.catch((e: unknown) => e)).toBeInstanceOf(NotFoundException);
    }
  });

  it("liste paginée : curseur quand la page est pleine", async () => {
    tournament({ capacity: 5 });
    await register(1);
    await register(2);
    expect((await service.list(T, { limit: 1 } as never)).nextCursor).toBe(idOf(1));
    expect((await service.list(T, { limit: 5 } as never)).nextCursor).toBeNull();
  });

  it("accepter : refusée, annulée ou absente ; phase générée", async () => {
    tournament({ mode: "validation", capacity: 5 });
    for (const n of [1, 2, 3, 4]) await register(n);
    setStatus(1, "rejected");
    setStatus(2, "cancelled");
    setStatus(3, "no_show");
    expect(await conflictCode(service.accept(T, idOf(1), admin))).toBe("rejected");
    expect(await conflictCode(service.accept(T, idOf(2), admin))).toBe("cancelled");
    expect(await conflictCode(service.accept(T, idOf(3), admin))).toBe("no_show");
    expect((await service.reject(T, idOf(1), null, admin)).status).toBe("rejected");
    expect(await conflictCode(service.reject(T, idOf(2), null, admin))).toBe("cancelled");
    expect(await service.accept(T, "inconnue", admin).catch((e: unknown) => e)).toBeInstanceOf(
      NotFoundException,
    );
    expect(
      await service.reject(T, "inconnue", null, admin).catch((e: unknown) => e),
    ).toBeInstanceOf(NotFoundException);
    repo.state.generated.push(T);
    expect(await conflictCode(service.accept(T, idOf(4), admin))).toBeDefined();
    expect(await conflictCode(service.waitlist(T, idOf(4), admin))).toBeDefined();
  });

  it("mes réponses : inscription inactive ; annulation d'une inscription refusée", async () => {
    tournament({ capacity: 5 });
    await register(1);
    setStatus(1, "rejected");
    expect(await conflictCode(service.updateMine(T, { answers: {} }, player(1)))).toBe(
      "not_active",
    );
    expect(await conflictCode(service.cancelMine(T, player(1)))).toBe("rejected");
    setStatus(1, "no_show");
    await service.cancelMine(T, player(1));
    expect(statusOf(1)).toBe("no_show");
  });
});
