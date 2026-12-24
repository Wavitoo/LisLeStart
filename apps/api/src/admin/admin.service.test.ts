import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { StartggConnector } from "../connectors/startgg/startgg.connector";
import { AdminService } from "./admin.service";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const clock = { now: () => NOW } as never;

const summaryRow = (over: Record<string, unknown> = {}) => ({
  id: "t1",
  name: "Tournoi fictif",
  source: "STARTGG",
  location: "ONLINE",
  startsAt: NOW,
  endsAt: NOW,
  game: { name: "Jeu fictif" },
  _count: { teams: 2 },
  gameId: "g1",
  readOnly: true,
  sourceSlug: "tournament/exemple",
  ...over,
});

const match = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  round: 1,
  number: 1,
  bestOf: 3,
  status: "DONE",
  scheduledAt: null,
  estimatedDurationMinutes: null,
  slots: [
    { participantId: "a", score: 2 },
    { participantId: null, score: null },
  ],
  station: null,
  ...over,
});

function quotaConnector(quota: () => Promise<unknown>) {
  const c = Object.create(StartggConnector.prototype) as StartggConnector;
  Object.assign(c, { id: "startgg", quota });
  return c;
}

const registry = (connectors: unknown[]) =>
  ({
    list: () => connectors,
    bySource: () => ({
      label: "Source",
      sourceUrl: (s: string | null) => `https://exemple.test/${s}`,
    }),
  }) as never;

function service(
  prisma: Record<string, unknown>,
  extra: { connectors?: never; qualification?: never } = {},
) {
  const publicTournaments = { detail: vi.fn(async () => ({ description: "fictif" })) } as never;
  return new AdminService(
    prisma as never,
    publicTournaments,
    extra.connectors,
    clock,
    extra.qualification,
  );
}

describe("AdminService : lectures du back-office", () => {
  it("startgg : erreurs, quota, disjoncteur", async () => {
    const rows = [
      { id: "a", name: "A", sourceSlug: "x", sync: null },
      {
        id: "b",
        name: "B",
        sourceSlug: null,
        sync: {
          status: "IDLE",
          consecutiveFailures: 2,
          lastSuccessAt: NOW,
          nextRunAt: NOW,
          lastErrorCode: "timeout",
          circuitOpenedAt: NOW,
        },
      },
      {
        id: "c",
        name: "C",
        sourceSlug: null,
        sync: {
          status: "TOKEN_REJECTED",
          consecutiveFailures: 0,
          lastSuccessAt: null,
          nextRunAt: null,
          lastErrorCode: null,
          circuitOpenedAt: null,
        },
      },
    ];
    const prisma = { tournament: { findMany: vi.fn(async () => rows) } };
    const connector = quotaConnector(async () => ({
      remaining: 12,
      limit: 60,
      resetsAt: NOW.getTime(),
    }));
    const res = await service(prisma, { connectors: registry([connector]) }).startgg();
    expect(res.available).toBe(false);
    expect(res.rateLimit).toEqual({ remaining: 12, limit: 60, resetsAt: NOW.toISOString() });
    expect(res.imports.map((i) => i.syncStatus)).toEqual(["ok", "error", "error"]);
    expect(res.imports[1]!.error).toMatch(/délai dépassé/);
    expect(res.imports[2]!.error).toBe("Dernière synchronisation en échec.");
    expect(res.imports[0]!.sourceUrl).toBe("https://exemple.test/x");

    const failing = quotaConnector(async () => {
      throw new Error("redis");
    });
    expect(
      (await service(prisma, { connectors: registry([failing]) }).startgg()).rateLimit,
    ).toBeNull();
    expect(
      (await service(prisma, { connectors: registry([{ id: "startgg" }]) }).startgg()).rateLimit,
    ).toBeNull();
    const empty = { tournament: { findMany: async () => [] } };
    const bare = await service(empty).startgg();
    expect(bare).toMatchObject({
      available: false,
      configured: false,
      rateLimit: null,
      imports: [],
    });
    const working = await service(empty, { connectors: registry([connector]) }).startgg();
    expect(working).toMatchObject({ available: true, configured: true });
    const noToken = new StartggConnector(null);
    expect((await service(empty, { connectors: registry([noToken]) }).startgg()).available).toBe(
      false,
    );
  });

  it("predictionSettings : modes et barème, 404 sans tournoi", async () => {
    const prisma = {
      tournament: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            stages: [
              { id: "s1", order: 1, format: "SWISS", settings: {}, predictionMode: "BRACKET" },
              {
                id: "s2",
                order: 2,
                format: "SINGLE_ELIMINATION",
                settings: {},
                predictionMode: "MATCH",
              },
            ],
          })
          .mockResolvedValueOnce(null),
      },
    };
    const s = service(prisma);
    const settings = await s.predictionSettings("t1");
    expect(settings.map((x) => [x.matchMode, x.bracketMode])).toEqual([
      [false, true],
      [true, false],
    ]);
    await expect(s.predictionSettings("absent")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("disputes : déclarations, preuves et décision remise dans l'ordre des emplacements", async () => {
    const base = {
      openedAt: NOW,
      match: {
        id: "m1",
        round: 1,
        number: 2,
        bestOf: 3,
        slots: [{ participantId: "a" }, { participantId: "b" }],
        stage: { order: 1, tournament: { id: "t1", name: "T" } },
      },
      statements: [{ teamId: "a", text: "Capture fournie." }],
      evidence: [{ teamId: "b", url: "https://exemple.test/preuve" }],
    };
    const rows = [
      {
        ...base,
        id: "d1",
        status: "RESOLVED",
        resolvedAt: NOW,
        resolutionNote: null,
        declarations: [
          {
            teamId: "a",
            payload: { games: [{ scores: [1, 0] }, { scores: [1, 0] }] },
            createdAt: NOW,
            team: { name: "A" },
            declaredBy: null,
          },
          {
            teamId: "b",
            payload: {},
            createdAt: NOW,
            team: { name: "B" },
            declaredBy: { displayName: "Capitaine B" },
          },
        ],
        resultEvent: {
          payload: { participants: ["b", "a"], games: [{ scores: [1, 0] }, { scores: [1, 0] }] },
        },
      },
      {
        ...base,
        id: "d2",
        status: "RESOLVED",
        resolvedAt: NOW,
        resolutionNote: "ok",
        declarations: [],
        resultEvent: null,
      },
      {
        ...base,
        id: "d3",
        status: "OPEN",
        resolvedAt: null,
        resolutionNote: null,
        declarations: [],
        resultEvent: null,
      },
    ];
    const findMany = vi.fn(async (_args?: unknown) => rows);
    const team = {
      findMany: async () => [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
    };
    const res = await service({ dispute: { findMany }, team }).disputes();
    // Sans aucune déclaration (contestation seule), les deux camps restent proposés à l'arbitrage
    expect(res[2]!.participants).toEqual([
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ]);
    expect(res[0]!.declarations[0]).toMatchObject({
      declaredBy: "A",
      evidence: { note: "Capture fournie.", url: null },
    });
    expect(res[0]!.declarations[1]).toMatchObject({
      declaredBy: "Capitaine B",
      evidence: { url: expect.any(String) },
    });
    expect(res[0]!.decision).toMatchObject({ comment: "" });
    expect(res[1]!.decision).toEqual({ scores: [], comment: "ok", decidedAt: NOW.toISOString() });
    expect(res[2]!.decision).toBeNull();
    await service({ dispute: { findMany }, team }).disputes(true);
    expect(findMany.mock.calls[1]![0]).toMatchObject({ where: { status: "OPEN" } });
  });

  it("tournament : inscriptions, check-in, seeding par phase, matchs et imports", async () => {
    const row = {
      ...summaryRow({ source: "INTERNAL", readOnly: false, sourceSlug: null }),
      checkInOpensAt: NOW,
      checkInClosesAt: NOW,
      registrationFields: [{ key: "pseudo", label: "Pseudo" }],
      registrations: [
        {
          id: "r1",
          status: "ACCEPTED",
          answers: { pseudo: "x" },
          checkedInAt: NOW,
          noShowAt: null,
          createdAt: NOW,
          teamId: "b",
          user: { displayName: "U1" },
          team: { name: "B", seed: 2 },
        },
        {
          id: "r2",
          status: "ACCEPTED",
          answers: null,
          checkedInAt: null,
          noShowAt: null,
          createdAt: NOW,
          teamId: "a",
          user: { displayName: "U2" },
          team: null,
        },
        {
          id: "r3",
          status: "WITHDRAWN",
          answers: null,
          checkedInAt: null,
          noShowAt: null,
          createdAt: NOW,
          teamId: null,
          user: { displayName: "U3" },
          team: null,
        },
      ],
      teams: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
      stations: [],
      stages: [
        {
          id: "s1",
          order: 1,
          format: "SINGLE_ELIMINATION",
          settings: { seeding: "manual" },
          matches: [match({ station: { id: "p1", name: "Poste 1" } })],
        },
        { id: "s2", order: 2, format: "SINGLE_ELIMINATION", settings: {}, matches: [] },
        { id: "s3", order: 3, format: "SINGLE_ELIMINATION", settings: {}, matches: [] },
        { id: "s4", order: 4, format: "SINGLE_ELIMINATION", settings: {}, matches: [] },
      ],
      competitionEvents: [{ matchId: "m1", teamId: "a" }],
      importBatches: [
        { id: "i1", kind: "TOURNAMENT", rowCount: 2, committedAt: null, createdAt: NOW },
        { id: "i2", kind: "RESULTS", rowCount: 1, committedAt: NOW, createdAt: NOW },
      ],
    };
    const preview = vi
      .fn()
      .mockResolvedValueOnce({ qualifiers: [{ teamId: "a" }, { teamId: "inconnue" }] })
      .mockResolvedValueOnce({ qualifiers: [] })
      .mockRejectedValueOnce(new Error("pas de règle"));
    // Équipes de la génération : inscrites acceptées et importée « c » (sans inscription ni seed)
    const teams = vi.fn(async () => [
      { id: "a", name: "A", seed: 2 },
      { id: "b", name: "B", seed: 1 },
      { id: "c", name: "Importée", seed: null },
    ]);
    const prisma = {
      tournament: { findUniqueOrThrow: vi.fn(async () => row) },
      team: { findMany: teams },
    };
    const detail = await service(prisma, { qualification: { preview } as never }).tournament("t1");
    // Check-in fermé à une date : seules les équipes présentes, comme la génération
    expect(teams).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ checkedIn: true }) }),
    );
    expect(detail.registrations.map((r) => r.name)).toEqual(["B", "U2"]);
    expect(detail.registrations[0]!.answers).toEqual([{ label: "Pseudo", value: "x" }]);
    expect(detail.checkIn).toEqual({ opensAt: NOW.toISOString(), closesAt: NOW.toISOString() });
    expect(detail.seeding[0]).toMatchObject({
      mode: "manual",
      entrants: [{ id: "b" }, { id: "a" }, { id: "c", name: "Importée" }],
      note: null,
    });
    expect(detail.seeding[1]!.entrants).toEqual([
      { id: "a", name: "A" },
      { id: "inconnue", name: "inconnue" },
    ]);
    expect(detail.seeding[2]!.note).toMatch(/pas encore connus/);
    expect(detail.seeding[3]!.note).toMatch(/Aucune règle/);
    expect(detail.matches[0]).toMatchObject({
      station: "Poste 1",
      lateParticipantIds: ["a"],
      winnerId: "a",
    });
    expect(detail.imports.map((i) => i.kind)).toEqual(["participants", "results"]);

    const noQual = await service({
      tournament: { findUniqueOrThrow: async () => ({ ...row, checkInClosesAt: null }) },
      team: { findMany: teams },
    }).tournament("t1");
    expect(noQual.checkIn).toBeNull();
    expect(noQual.seeding[1]).toMatchObject({ entrants: [], note: null });

    // Ordre manuel enregistré : la vue le suit (inconnus de l'ordre à la fin), phase 1 et suivantes
    const ordered = {
      ...row,
      stages: [
        { ...row.stages[0]!, settings: { seeding: "manual", seedingOrder: ["a", "b"] } },
        { ...row.stages[1]!, settings: { seeding: "manual", seedingOrder: ["inconnue"] } },
      ],
    };
    const manual = await service(
      { tournament: { findUniqueOrThrow: async () => ordered }, team: { findMany: teams } },
      {
        qualification: {
          preview: async () => ({ qualifiers: [{ teamId: "a" }, { teamId: "inconnue" }] }),
        } as never,
      },
    ).tournament("t1");
    expect(manual.seeding[0]!.entrants.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(manual.seeding[1]!.entrants.map((e) => e.id)).toEqual(["inconnue", "a"]);
  });

  it("overview : matchs en attente, litiges ouverts et derniers imports", async () => {
    const prisma = {
      tournament: { findMany: vi.fn(async () => [summaryRow()]) },
      match: {
        findMany: vi.fn(async () => [
          {
            ...match({ status: "LIVE" }),
            stage: {
              order: 1,
              format: "SINGLE_ELIMINATION",
              matches: [{ round: 1 }, { round: 2 }],
              tournament: { id: "t1", name: "T", teams: [{ id: "a", name: "A" }] },
            },
          },
        ]),
      },
      dispute: { findMany: vi.fn(async () => []) },
      team: { findMany: vi.fn(async () => []) },
    };
    const res = await service(prisma, { connectors: registry([]) }).overview();
    expect(res.serverTime).toBe(NOW.toISOString());
    expect(res.awaitingResults[0]).toMatchObject({
      tournamentName: "T",
      slots: [{ name: "A" }, { name: null }],
    });
    expect(res.tournaments[0]!.sourceUrl).toBe("https://exemple.test/tournament/exemple");
  });
});
