/**
 * Issue #46 : planification (horaires par tour et par match, durées, conflits, décalage,
 * aperçu), postes et lectures du planning. Application complète, dépôts en mémoire, horloge
 * du serveur virtuelle, données fictives.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenApiDocument } from "../src/app.setup";
import { scheduleOf } from "./memory-schedule";
import { createScheduleEnv, type ScheduleTestEnv } from "./schedule-support";

let env: ScheduleTestEnv;

beforeEach(async () => {
  env = await createScheduleEnv();
});

afterEach(async () => {
  await env.close();
});

const at = (hhmm: string, day = "23") => `2027-01-${day}T${hhmm}:00.000Z`;

const rounds = (stageId: string, tours: object[], extra: object = {}) =>
  env.request("PUT", `/stages/${stageId}/schedule/rounds`, { tours, ...extra });

const patchMatch = (matchId: string, body: object, as: string | null = "admin") =>
  env.request("PATCH", `/matches/${matchId}/schedule`, body, as);

const station = (tournamentId: string, body: object) =>
  env.request("POST", `/tournaments/${tournamentId}/stations`, body);

describe("horaire par tour, surcharge par match (critère 1)", () => {
  it("recopie l'horaire du tour, puis une surcharge MANUAL n'est jamais écrasée", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const m12 = env.matchAt(stageId, 1, 2);

    let res = await rounds(stageId, [{ round: 1, startsAt: at("10:00"), durationMinutes: 40 }]);
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m11).scheduledAt).toEqual(new Date(at("10:00")));
    expect(env.current(m11).scheduleSource).toBe("ROUND");

    res = await patchMatch(m12.id, { scheduledAt: at("11:30") });
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m12).scheduleSource).toBe("MANUAL");

    // Réapplication d'un nouvel horaire du tour : le match MANUAL ne bouge pas
    res = await rounds(stageId, [{ round: 1, startsAt: at("10:15") }]);
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m11).scheduledAt).toEqual(new Date(at("10:15")));
    expect(env.current(m12).scheduledAt).toEqual(new Date(at("11:30")));

    const view = (await env.request("GET", `/stages/${stageId}/schedule/rounds`)).json();
    expect(view.rounds[0]).toMatchObject({
      round: 1,
      startsAt: at("10:15"),
      startsAtLabel: "sam. 23 janv. à 11:15",
      durationMinutes: null,
      matchCount: 2,
    });
  });

  it("null sur un match : retour à l'horaire du tour", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    await rounds(stageId, [{ round: 1, startsAt: at("10:00") }]);
    await patchMatch(m11.id, { scheduledAt: at("12:00") });
    const res = await patchMatch(m11.id, { scheduledAt: null });
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m11)).toMatchObject({
      scheduledAt: new Date(at("10:00")),
      scheduleSource: "ROUND",
    });
  });

  it("durée : match > tour > phase > jeu > 30 minutes", async () => {
    const { tournamentId, stageId } = await env.tournament({ info: { gameMinutes: 25 } });
    const m11 = env.matchAt(stageId, 1, 1);
    await patchMatch(m11.id, { scheduledAt: at("10:00") });
    const read = async () =>
      (await env.request("GET", `/tournaments/${tournamentId}/schedule`))
        .json()
        .days.flatMap((d: { rounds: { matches: { matchId: string }[] }[] }) =>
          d.rounds.flatMap((r) => r.matches),
        )
        .find((m: { matchId: string }) => m.matchId === m11.id);
    expect((await read()).durationMinutes).toBe(25);
    env.repo.stages.get(stageId)!.settings.matchDurationMinutes = 35;
    expect((await read()).durationMinutes).toBe(35);
    await rounds(stageId, [{ round: 1, startsAt: at("09:00"), durationMinutes: 50 }]);
    expect((await read()).durationMinutes).toBe(50);
    const res = await patchMatch(m11.id, { estimatedDurationMinutes: 70 });
    expect(res.statusCode, res.body).toBe(200);
    expect(await read()).toMatchObject({ durationMinutes: 70, endsAt: at("11:10") });
  });

  it("DELETE retire l'horaire du tour des matchs ROUND, jamais des MANUAL", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const m12 = env.matchAt(stageId, 1, 2);
    await rounds(stageId, [{ round: 1, startsAt: at("10:00") }]);
    await patchMatch(m12.id, { scheduledAt: at("10:30") });
    const res = await env.request("DELETE", `/stages/${stageId}/schedule/rounds?round=1`);
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m11).scheduledAt).toBeNull();
    expect(env.current(m12).scheduledAt).toEqual(new Date(at("10:30")));
    expect(
      (await env.request("DELETE", `/stages/${stageId}/schedule/rounds?round=1`)).statusCode,
    ).toBe(404);
  });
});

describe("validations", () => {
  it("durée hors bornes, horaire dans le passé, tour inconnu : 400 par champ", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    for (const minutes of [4, 721, 1.5]) {
      const res = await patchMatch(m11.id, { estimatedDurationMinutes: minutes });
      expect(res.statusCode).toBe(400);
      expect(res.json().errors[0].field).toBe("estimatedDurationMinutes");
    }
    // Une milliseconde dans le passé (horloge du serveur, jamais celle du client)
    const past = new Date(env.clock.now().getTime() - 1).toISOString();
    let res = await patchMatch(m11.id, { scheduledAt: past });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([
      {
        field: "scheduledAt",
        message: "L'horaire ne peut pas être dans le passé (heure du serveur).",
      },
    ]);
    res = await patchMatch(m11.id, { scheduledAt: env.clock.now().toISOString() });
    expect(res.statusCode, res.body).toBe(200);
    res = await rounds(stageId, [{ round: 9, startsAt: at("10:00") }]);
    expect(res.statusCode).toBe(400);
    expect(res.json().errors[0].field).toBe("tours.0.round");
    res = await patchMatch(m11.id, {});
    expect(res.statusCode).toBe(400);
  });

  it("match démarré, terminé ou gagné d'office : 409", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const m12 = env.matchAt(stageId, 1, 2);
    expect((await env.request("POST", `/matches/${m11.id}/start`)).statusCode).toBe(200);
    let res = await patchMatch(m11.id, { scheduledAt: at("12:00") });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("match_started");
    Object.assign(env.current(m12), { status: "forfeit" });
    res = await patchMatch(m12.id, { stationId: null });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("match_finished");
    Object.assign(env.current(m12), { status: "done" });
    res = await patchMatch(m12.id, { estimatedDurationMinutes: 30 });
    expect(res.json().code).toBe("match_finished");
  });

  it("tournoi importé : 409 pour la planification et les postes", async () => {
    const { tournamentId, stageId } = await env.tournament({ source: "startgg" });
    const m11 = env.matchAt(stageId, 1, 1);
    for (const res of [
      await patchMatch(m11.id, { scheduledAt: at("12:00") }),
      await rounds(stageId, [{ round: 1, startsAt: at("10:00") }]),
      await env.request("POST", `/stages/${stageId}/schedule/shift`, { minutes: 10 }),
      await station(tournamentId, { name: "Table 1" }),
      await env.request("POST", `/matches/${m11.id}/call`, {}),
    ]) {
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("imported");
    }
  });

  it("permissions : administrateur seulement, session obligatoire", async () => {
    const { tournamentId, stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    expect((await patchMatch(m11.id, { scheduledAt: at("12:00") }, "player")).statusCode).toBe(403);
    expect((await patchMatch(m11.id, { scheduledAt: at("12:00") }, null)).statusCode).toBe(401);
    expect(
      (
        await env.request(
          "POST",
          `/tournaments/${tournamentId}/stations`,
          { name: "X" },
          "spectator",
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (await env.request("GET", `/stages/${stageId}/schedule/rounds`, undefined, "player"))
        .statusCode,
    ).toBe(403);
    expect((await patchMatch("inconnu", { scheduledAt: at("12:00") })).statusCode).toBe(404);
  });
});

describe("conflits et confirmation", () => {
  it("poste en conflit : 409 sans confirmConflicts, accepté avec, avertissements renvoyés", async () => {
    const { tournamentId, stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const m12 = env.matchAt(stageId, 1, 2);
    const p1 = (await station(tournamentId, { name: "Table 1" })).json().id;
    await patchMatch(m11.id, { scheduledAt: at("10:00"), stationId: p1 });

    let res = await patchMatch(m12.id, { scheduledAt: at("10:15"), stationId: p1 });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      code: "schedule_conflicts",
      details: {
        conflicts: [
          {
            code: "STATION_OVERLAP",
            severity: "error",
            matchIds: [m11.id, m12.id].sort(),
            stationId: p1,
          },
        ],
      },
    });
    expect(env.current(m12).scheduledAt).toBeNull();

    res = await patchMatch(m12.id, {
      scheduledAt: at("10:15"),
      stationId: p1,
      confirmConflicts: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().conflicts.map((c: { code: string }) => c.code)).toEqual(["STATION_OVERLAP"]);
    const audit = env.t.prisma.auditRows
      .filter((r) => r.action === "schedule.match.changed")
      .at(-1)!;
    expect(audit.after).toMatchObject({ confirmedConflicts: true, stationId: p1 });
  });

  it("équipe dans deux matchs qui se chevauchent : erreur ; ordre et alimentation : avertissements", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const final = env.matchAt(stageId, 2, 1);
    await patchMatch(m11.id, { scheduledAt: at("10:00") });
    // La finale avant la fin estimée de la demi-finale : avertissements seulement
    const res = await patchMatch(final.id, { scheduledAt: at("09:30") });
    expect(res.statusCode, res.body).toBe(200);
    const codes = res.json().conflicts.map((c: { code: string }) => c.code);
    expect(codes).toEqual(expect.arrayContaining(["BEFORE_FEEDER_END", "ROUND_ORDER"]));
    expect(res.json().conflicts.every((c: { severity: string }) => c.severity === "warning")).toBe(
      true,
    );

    // Équipe connue dans deux matchs : place la même équipe dans la finale
    Object.assign(env.current(final).slots[0]!, {
      participantId: env.current(m11).slots[0]!.participantId,
    });
    const blocked = await patchMatch(final.id, { scheduledAt: at("10:10") });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().details.conflicts.map((c: { code: string }) => c.code)).toContain(
      "TEAM_OVERLAP",
    );
  });

  it("hors des dates du tournoi : avertissement, jamais bloquant", async () => {
    const { stageId } = await env.tournament({
      info: { startsAt: new Date(at("09:00")), endsAt: new Date(at("18:00")) },
    });
    const res = await patchMatch(env.matchAt(stageId, 1, 1).id, { scheduledAt: at("20:00") });
    expect(res.statusCode).toBe(200);
    expect(res.json().conflicts).toEqual([
      expect.objectContaining({ code: "OUTSIDE_TOURNAMENT", severity: "warning" }),
    ]);
  });

  it("atomicité : une panne après les notifications annule tout (horaire, audit, notifications)", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    await env.member("alice", env.current(m11).slots[0]!.participantId!);
    await patchMatch(m11.id, { scheduledAt: at("10:00") });
    const auditBefore = env.t.prisma.auditRows.length;
    env.schedule.failAfterNotifications = true;
    const res = await patchMatch(m11.id, { scheduledAt: at("11:00") });
    expect(res.statusCode).toBe(500);
    expect(env.current(m11).scheduledAt).toEqual(new Date(at("10:00")));
    expect(env.notifications.rows).toEqual([]);
    expect(env.t.prisma.auditRows).toHaveLength(auditBefore);
  });

  it("aperçu : conflits et horaires effectifs, aucune écriture", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const snapshot = structuredClone(env.repo.state);
    const audits = env.t.prisma.auditRows.length;
    const res = await env.request("POST", `/stages/${stageId}/schedule/preview`, {
      tours: [{ round: 1, startsAt: at("10:00"), durationMinutes: 60 }],
      matches: [{ matchId: env.matchAt(stageId, 2, 1).id, scheduledAt: at("10:30") }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().matches.find((m: { matchId: string }) => m.matchId === m11.id)).toMatchObject(
      {
        scheduledAt: at("10:00"),
        endsAt: at("11:00"),
      },
    );
    expect(res.json().conflicts.map((c: { code: string }) => c.code)).toContain(
      "BEFORE_FEEDER_END",
    );
    expect(env.repo.state).toEqual(snapshot);
    expect(env.t.prisma.auditRows).toHaveLength(audits);
  });
});

describe("décalage groupé", () => {
  it("décale les tours et les matchs, MANUAL compris, sans toucher aux matchs démarrés", async () => {
    const { stageId } = await env.tournament();
    const m11 = env.matchAt(stageId, 1, 1);
    const m12 = env.matchAt(stageId, 1, 2);
    const final = env.matchAt(stageId, 2, 1);
    await rounds(stageId, [
      { round: 1, startsAt: at("10:00") },
      { round: 2, startsAt: at("12:00") },
    ]);
    await patchMatch(m12.id, { scheduledAt: at("10:45") });
    await env.request("POST", `/matches/${m11.id}/start`);
    const res = await env.request("POST", `/stages/${stageId}/schedule/shift`, { minutes: 20 });
    expect(res.statusCode, res.body).toBe(200);
    expect(env.current(m11).scheduledAt).toEqual(new Date(at("10:00")));
    expect(env.current(m12)).toMatchObject({
      scheduledAt: new Date(at("11:05")),
      scheduleSource: "MANUAL",
    });
    expect(env.current(final)).toMatchObject({
      scheduledAt: new Date(at("12:20")),
      scheduleSource: "ROUND",
    });
    expect(scheduleOf(env.repo.state).rounds.map((r) => r.startsAt.toISOString())).toEqual([
      at("10:20"),
      at("12:20"),
    ]);
    const audit = env.t.prisma.auditRows.find((r) => r.action === "schedule.shifted")!;
    expect(audit.after).toMatchObject({ minutes: 20, fromRound: 1 });
  });

  it("à partir d'un tour ; refuse un horaire dans le passé", async () => {
    const { stageId } = await env.tournament();
    await rounds(stageId, [
      { round: 1, startsAt: at("10:00") },
      { round: 2, startsAt: at("12:00") },
    ]);
    let res = await env.request("POST", `/stages/${stageId}/schedule/shift`, {
      fromRound: 2,
      minutes: -30,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(env.matchAt(stageId, 1, 1).scheduledAt).toEqual(new Date(at("10:00")));
    expect(env.matchAt(stageId, 2, 1).scheduledAt).toEqual(new Date(at("11:30")));
    res = await env.request("POST", `/stages/${stageId}/schedule/shift`, { minutes: -600 });
    expect(res.statusCode).toBe(400);
    expect(env.matchAt(stageId, 1, 1).scheduledAt).toEqual(new Date(at("10:00")));
  });

  it("lot : plusieurs matchs en une transaction", async () => {
    const { stageId } = await env.tournament();
    const res = await env.request("PUT", `/stages/${stageId}/schedule/matches`, {
      matches: [
        { matchId: env.matchAt(stageId, 1, 1).id, scheduledAt: at("10:00") },
        {
          matchId: env.matchAt(stageId, 1, 2).id,
          scheduledAt: at("10:00"),
          estimatedDurationMinutes: 45,
        },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().changed).toHaveLength(2);
    // Un match d'une autre phase ou inconnu : 400 sur le bon champ, rien n'est écrit
    const bad = await env.request("PUT", `/stages/${stageId}/schedule/matches`, {
      matches: [
        { matchId: env.matchAt(stageId, 2, 1).id, scheduledAt: at("13:00") },
        { matchId: "inconnu", scheduledAt: at("13:00") },
      ],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors[0].field).toBe("matches.1.matchId");
    expect(env.matchAt(stageId, 2, 1).scheduledAt).toBeNull();
  });
});

describe("postes, tables et terrains (critère 2)", () => {
  it("CRUD, nom unique sans casse ni accents, suppression d'un poste utilisé refusée", async () => {
    const { tournamentId, stageId } = await env.tournament();
    let res = await station(tournamentId, { name: "Écran  Principal", kind: "TABLE" });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    expect(res.json()).toMatchObject({
      name: "Écran  Principal",
      kind: "TABLE",
      active: true,
      order: 0,
    });

    res = await station(tournamentId, { name: "ecran principal" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("station_name_taken");

    const m11 = env.matchAt(stageId, 1, 1);
    await patchMatch(m11.id, { stationId: id });
    res = await env.request("DELETE", `/tournaments/${tournamentId}/stations/${id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "station_in_use", details: { matchIds: [m11.id] } });

    // Désactivation permise ; un poste désactivé ne s'affecte plus
    res = await env.request("PATCH", `/tournaments/${tournamentId}/stations/${id}`, {
      active: false,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ active: false, pendingMatches: 1 });
    res = await patchMatch(env.matchAt(stageId, 1, 2).id, { stationId: id });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("station_inactive");

    // Match terminé : le poste se supprime
    Object.assign(env.current(m11), { status: "done" });
    expect(
      (await env.request("DELETE", `/tournaments/${tournamentId}/stations/${id}`)).statusCode,
    ).toBe(204);
    expect((await env.request("GET", `/tournaments/${tournamentId}/stations`)).json()).toEqual([]);

    const actions = env.t.prisma.auditRows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(["station.created", "station.updated", "station.deleted"]),
    );
    // Jamais le nom (texte libre) dans l'audit
    expect(JSON.stringify(env.t.prisma.auditRows)).not.toContain("Principal");
  });

  it("tournoi en ligne : 409 ; nombre de postes borné", async () => {
    const online = await env.tournament({ info: { location: "online" } });
    let res = await station(online.tournamentId, { name: "Table 1" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("online");

    const { tournamentId } = await env.tournament({ info: { location: "mixed" } });
    const list = scheduleOf(env.repo.state).stations;
    for (let i = 0; i < 100; i++) {
      list.push({
        id: `poste-${i}`,
        tournamentId,
        name: `Poste ${i}`,
        nameKey: `poste ${i}`,
        kind: "POSTE",
        note: null,
        active: true,
        order: i,
        createdAt: new Date(at("07:00")),
      });
    }
    res = await station(tournamentId, { name: "Poste 101" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("too_many_stations");
  });

  it("suggestion d'affectation : déterministe, sans chevauchement, aucune écriture", async () => {
    const { tournamentId, stageId } = await env.tournament({ teams: 8 });
    const p1 = (await station(tournamentId, { name: "Table 1" })).json().id;
    await rounds(stageId, [{ round: 1, startsAt: at("10:00") }]);
    const snapshot = structuredClone(env.repo.state);
    const res = await env.request("GET", `/stages/${stageId}/schedule/station-suggestion`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.assignments).toEqual([
      expect.objectContaining({ round: 1, number: 1, stationId: p1, stationName: "Table 1" }),
    ]);
    expect(body.unplaced.map((u: { reason: string }) => u.reason)).toEqual([
      "NO_FREE_STATION",
      "NO_FREE_STATION",
      "NO_FREE_STATION",
      "NO_SCHEDULE",
      "NO_SCHEDULE",
      "NO_SCHEDULE",
    ]);
    expect(env.repo.state).toEqual(snapshot);
    expect(
      (await env.request("GET", `/stages/${stageId}/schedule/station-suggestion`)).json(),
    ).toEqual(body);
  });
});

describe("lectures du planning", () => {
  it("public : par jour (fuseau du tournoi) et par tour, filtres équipe, poste et jour", async () => {
    const { tournamentId, stageId, teamIds } = await env.tournament({
      info: { timezone: "America/New_York" },
    });
    const p1 = (await station(tournamentId, { name: "Terrain A", kind: "TERRAIN" })).json().id;
    const m11 = env.matchAt(stageId, 1, 1);
    // 03:30 UTC le 24 = 22:30 le 23 à New York
    await patchMatch(m11.id, { scheduledAt: "2027-01-24T03:30:00.000Z", stationId: p1 });
    await patchMatch(env.matchAt(stageId, 1, 2).id, { scheduledAt: at("15:00", "24") });

    const res = await env.request("GET", `/tournaments/${tournamentId}/schedule`, undefined, null);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      timezone: "America/New_York",
      serverTime: env.clock.now().toISOString(),
    });
    expect(body.days.map((d: { day: string }) => d.day)).toEqual(["2027-01-23", "2027-01-24"]);
    expect(body.days[0].rounds[0].matches[0]).toMatchObject({
      matchId: m11.id,
      scheduledAt: "2027-01-24T03:30:00.000Z",
      scheduledLabel: "sam. 23 janv. à 22:30",
      station: { id: p1, name: "Terrain A", kind: "TERRAIN" },
      called: false,
      participants: [
        { teamId: teamIds[0], name: "Équipe 1" },
        { teamId: teamIds[3], name: "Équipe 4" },
      ],
    });
    expect(body.unscheduled.map((m: { round: number }) => m.round)).toEqual([2]);

    const byTeam = (
      await env.request(
        "GET",
        `/tournaments/${tournamentId}/schedule?teamId=${teamIds[1]}`,
        undefined,
        null,
      )
    ).json();
    expect(
      byTeam.days.flatMap((d: { rounds: { matches: unknown[] }[] }) =>
        d.rounds.flatMap((r) => r.matches),
      ),
    ).toHaveLength(1);
    const byStation = (
      await env.request(
        "GET",
        `/tournaments/${tournamentId}/schedule?stationId=${p1}`,
        undefined,
        null,
      )
    ).json();
    expect(byStation.days).toHaveLength(1);
    const byDay = (
      await env.request(
        "GET",
        `/tournaments/${tournamentId}/schedule?day=2027-01-24`,
        undefined,
        null,
      )
    ).json();
    expect(byDay.days.map((d: { day: string }) => d.day)).toEqual(["2027-01-24"]);
    expect(byDay.unscheduled).toEqual([]);
    expect(
      (
        await env.request(
          "GET",
          `/tournaments/${tournamentId}/schedule?day=24-01-2027`,
          undefined,
          null,
        )
      ).statusCode,
    ).toBe(400);
  });

  it("tournoi privé : 404 sauf administrateur ; « mes matchs » pour un membre", async () => {
    const { tournamentId, stageId, teamIds } = await env.tournament({ isPublic: false });
    expect(
      (await env.request("GET", `/tournaments/${tournamentId}/schedule`, undefined, null))
        .statusCode,
    ).toBe(404);
    expect(
      (await env.request("GET", `/tournaments/${tournamentId}/schedule`, undefined, "spectator"))
        .statusCode,
    ).toBe(404);
    expect((await env.request("GET", `/tournaments/${tournamentId}/schedule`)).statusCode).toBe(
      200,
    );

    await env.member("bruno", teamIds[1]!);
    await patchMatch(env.matchAt(stageId, 1, 2).id, { scheduledAt: at("14:00") });
    const mine = await env.request(
      "GET",
      `/tournaments/${tournamentId}/schedule/me`,
      undefined,
      "bruno",
    );
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().matches).toEqual([
      expect.objectContaining({
        round: 1,
        number: 2,
        scheduledAt: at("14:00"),
        scheduledLabel: "sam. 23 janv. à 15:00",
      }),
    ]);
    expect(
      (await env.request("GET", `/tournaments/${tournamentId}/schedule/me`, undefined, "spectator"))
        .statusCode,
    ).toBe(404);
    expect(
      (await env.request("GET", `/tournaments/${tournamentId}/schedule/me`, undefined, null))
        .statusCode,
    ).toBe(401);
  });
});

describe("génération et regénération (#35, #43)", () => {
  it("réapplique l'horaire par tour, signale les horaires MANUAL perdus", async () => {
    const { stageId, teamIds } = await env.tournament({ teams: 8 });
    // Avant toute regénération : horaire du tour 1 et un horaire MANUAL sur M1.3 et M1.1
    await rounds(stageId, [{ round: 1, startsAt: at("10:00") }]);
    await patchMatch(env.matchAt(stageId, 1, 1).id, { scheduledAt: at("09:30") });
    await patchMatch(env.matchAt(stageId, 1, 3).id, { scheduledAt: at("11:00") });

    // Quatre équipes de moins : M1.3, M1.4 et le tour 3 disparaissent
    env.repo.teams.splice(
      0,
      env.repo.teams.length,
      ...env.repo.teams.filter((t) => teamIds.indexOf(t.id) < 4),
    );
    const res = await env.request("POST", `/stages/${stageId}/generate`, {});
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().scheduleWarnings).toEqual([
      {
        code: "MANUAL_SCHEDULE_LOST",
        round: 1,
        number: 3,
        scheduledAt: at("11:00"),
        message:
          "Le match M1.3 est supprimé par la regénération : son horaire fixé à la main est perdu.",
      },
    ]);
    // M1.1 garde son horaire MANUAL ; M1.2 reçoit celui du tour
    expect(env.matchAt(stageId, 1, 1).scheduledAt).toEqual(new Date(at("09:30")));
    expect(env.matchAt(stageId, 1, 2)).toMatchObject({
      scheduledAt: new Date(at("10:00")),
      scheduleSource: "ROUND",
    });
  });

  it("aucun horaire perdu : pas de champ scheduleWarnings (réponse inchangée)", async () => {
    const { stageId } = await env.tournament();
    const res = await env.request("POST", `/stages/${stageId}/generate`, {});
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).not.toHaveProperty("scheduleWarnings");
  });
});

describe("OpenAPI", () => {
  it("publie toutes les routes de #46 avec leurs codes de réponse", async () => {
    const doc = createOpenApiDocument(env.t.app);
    const routes: [string, string, string[]][] = [
      [
        "/stages/{stageId}/schedule/rounds",
        "put",
        ["200", "400", "401", "403", "404", "409", "429"],
      ],
      ["/stages/{stageId}/schedule/rounds", "get", ["200"]],
      ["/stages/{stageId}/schedule/rounds", "delete", ["200", "409"]],
      ["/stages/{stageId}/schedule/matches", "put", ["200", "409"]],
      ["/stages/{stageId}/schedule/shift", "post", ["200", "400", "409"]],
      ["/stages/{stageId}/schedule/preview", "post", ["200"]],
      ["/stages/{stageId}/schedule/station-suggestion", "get", ["200"]],
      ["/matches/{id}/schedule", "patch", ["200", "400", "401", "403", "404", "409", "429"]],
      ["/matches/{id}/call", "post", ["200", "409", "429"]],
      ["/matches/{id}/call", "delete", ["200", "409"]],
      ["/tournaments/{id}/schedule", "get", ["200", "404"]],
      ["/tournaments/{id}/schedule/me", "get", ["200", "401"]],
      ["/tournaments/{id}/stations", "post", ["201", "409"]],
      ["/tournaments/{id}/stations", "get", ["200"]],
      ["/tournaments/{id}/stations/{stationId}", "patch", ["200", "409"]],
      ["/tournaments/{id}/stations/{stationId}", "delete", ["204", "409"]],
      ["/notifications", "get", ["200", "401"]],
      ["/notifications/unread-count", "get", ["200"]],
      ["/notifications/read", "post", ["200", "400"]],
      ["/devices", "post", ["201", "400"]],
      ["/devices/{id}", "delete", ["204", "404"]],
    ];
    for (const [path, method, codes] of routes) {
      const operation = (
        doc.paths[path] as Record<string, { responses: Record<string, unknown> }>
      )?.[method];
      expect(operation, `${method} ${path}`).toBeDefined();
      for (const code of codes)
        expect(operation!.responses, `${method} ${path} ${code}`).toHaveProperty(code);
    }
    expect(doc.components?.schemas).toHaveProperty("NotificationSocketEventDto");
    expect(doc.components?.schemas).toHaveProperty("ScheduleUpdatedEventDto");
  });
});

describe("postes : modification complète et cas d'erreur", () => {
  it("renomme, change type, note, ordre ; nom pris ; poste inconnu", async () => {
    const { tournamentId } = await env.tournament();
    const a = (await station(tournamentId, { name: "Poste A" })).json().id;
    await station(tournamentId, { name: "Poste B" });
    const url = `/tournaments/${tournamentId}/stations`;
    const res = await env.request("PATCH", `${url}/${a}`, {
      name: "Poste C",
      kind: "TABLE",
      note: "Près de l'entrée",
      order: 3,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ name: "Poste C", kind: "TABLE", order: 3 });
    const renamed = env.t.prisma.auditRows.filter((r) => r.action === "station.updated").at(-1)!;
    expect(renamed.after).toMatchObject({ renamed: true });
    expect((await env.request("PATCH", `${url}/${a}`, { name: "poste b" })).json().code).toBe(
      "station_name_taken",
    );
    expect((await env.request("PATCH", `${url}/inconnu`, { active: false })).statusCode).toBe(404);
    expect((await env.request("DELETE", `${url}/inconnu`)).statusCode).toBe(404);
  });
});

describe("planification : cas restants", () => {
  it("aperçu sans changement ; tour dans le passé refusé ; rien à décaler", async () => {
    const { stageId } = await env.tournament();
    const empty = await env.request("POST", `/stages/${stageId}/schedule/preview`, {});
    expect(empty.statusCode, empty.body).toBe(200);
    const past = await env.request("POST", `/stages/${stageId}/schedule/preview`, {
      tours: [{ round: 1, startsAt: "2020-01-01T10:00:00.000Z" }],
    });
    expect(past.statusCode).toBe(400);
    const shift = await env.request("POST", `/stages/${stageId}/schedule/shift`, { minutes: 10 });
    expect(shift.json().code).toBe("nothing_to_shift");
  });
});
