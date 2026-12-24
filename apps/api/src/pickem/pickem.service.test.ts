import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { buildPickemSpec } from "@lislestart/engine";
import { describe, expect, it, vi } from "vitest";
import { readAnswerKey, readChoice, readConfig, resolveTournamentPickem } from "./pickem.data";
import { PickemService } from "./pickem.service";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const PAST = new Date("2026-12-19T10:00:00.000Z");
const FUTURE = new Date("2026-12-21T10:00:00.000Z");
const clock = { now: () => NOW } as never;
const user = { id: "u1", role: "spectator" } as never;
const admin = { id: "admin", role: "admin" } as never;

const OPTIONS = [
  { id: "a", label: "A" },
  { id: "b", label: "B" },
];
const config = (over: Record<string, unknown> = {}) => ({
  title: "Qui gagne ?",
  spec: {
    template: "ranking",
    subject: "winner",
    stageId: null,
    statKind: null,
    bucketWidth: null,
  },
  options: OPTIONS,
  draft: false,
  cancelledByAdmin: false,
  cancelReason: null,
  ...over,
});

const question = (over: Record<string, unknown> = {}) => ({
  id: "q1",
  tournamentId: "t1",
  template: "RANKING",
  status: "OPEN",
  closesAt: FUTURE,
  points: 10,
  config: config(),
  answer: null,
  answers: [] as unknown[],
  tournament: { name: "T", isPublic: true },
  ...over,
});

/** Base fictive : un tournoi à élimination, finale jouée ou non. */
function tournamentRow(final: "done" | "live" | "bye" = "done") {
  return {
    gameId: "g1",
    game: {
      statistics: [
        { id: "st", key: "map", label: "Carte", kind: "CHOICE", choices: ["Nuit", "Aube"] },
      ],
    },
    stages: [
      {
        id: "s1",
        order: 1,
        format: "SINGLE_ELIMINATION",
        matches: [
          {
            round: 1,
            number: 1,
            bestOf: 3,
            status: final === "live" ? "LIVE" : "DONE",
            slots:
              final === "bye"
                ? [
                    { participantId: "a", isBye: true },
                    { participantId: null, isBye: true },
                  ]
                : [
                    { participantId: "a", seed: 1, score: 2 },
                    { participantId: "b", seed: 2, score: 1 },
                  ],
            games: [
              { result: { winnerSlot: 0 }, stats: { map: "Nuit" } },
              { result: { winnerSlot: 1 }, stats: null },
              { result: null, stats: {} },
            ],
          },
        ],
      },
    ],
    teams: [
      { id: "a", name: "A", members: [{ user: { id: "p1", displayName: "Joueur 1" } }] },
      { id: "b", name: "B", members: [] },
    ],
  };
}

function db(over: Record<string, unknown> = {}) {
  const tx = {
    pickemQuestion: {
      findMany: vi.fn(async () => [] as unknown[]),
      findUnique: vi.fn(async () => null as unknown),
      update: vi.fn(async (_args: unknown) => ({})),
      create: vi.fn(async (_args: unknown) => ({ id: "q-new" })),
    },
    pickemAnswer: { upsert: vi.fn(), updateMany: vi.fn() },
    tournament: {
      findUnique: vi.fn(async () => null as unknown),
      findUniqueOrThrow: vi.fn(async () => tournamentRow()),
    },
    prediction: { groupBy: vi.fn(async () => [{ userId: "u1" }]) },
    match: { findFirst: vi.fn(async () => null as unknown) },
    notification: { createMany: vi.fn(async () => ({ count: 1 })) },
    auditLog: { create: vi.fn(async (_args: unknown) => ({})) },
    ...over,
  };
  return Object.assign(tx, { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) });
}

const audit = (prisma: ReturnType<typeof db>) =>
  ({
    record: (e: object, t: ReturnType<typeof db> = prisma) => t.auditLog.create({ data: e }),
  }) as never;

const make = (prisma: ReturnType<typeof db>) =>
  new PickemService(prisma as never, audit(prisma), clock);

describe("pickem.data : lecture défensive", () => {
  it("ignore les valeurs illisibles", () => {
    expect(readConfig(null)).toBeNull();
    expect(readConfig({ spec: {}, options: "x" })).toBeNull();
    expect(readAnswerKey({ correctOptionIds: ["a", 3] })).toEqual(["a"]);
    expect(readAnswerKey([])).toBeNull();
    expect(readChoice({ optionId: 3 })).toBeNull();
  });
});

describe("PickemService.feed", () => {
  it("statuts, réponses, répartition après clôture", async () => {
    const prisma = db();
    prisma.pickemQuestion.findMany.mockResolvedValue([
      question({
        answers: [
          { userId: "u1", value: { optionId: "a" } },
          { userId: "u2", value: null },
        ],
      }),
      question({ id: "q2", closesAt: PAST }),
      question({
        id: "q3",
        status: "RESOLVED",
        closesAt: PAST,
        answer: { correctOptionIds: ["b"] },
      }),
      question({ id: "q4", status: "RESOLVED", closesAt: PAST, answer: null }),
      question({
        id: "q5",
        status: "CANCELLED",
        config: config({ cancelReason: "Finale annulée" }),
      }),
      question({ id: "brouillon", config: config({ draft: true }) }),
      question({ id: "illisible", config: {} }),
    ]);
    const s = make(prisma);
    const { questions } = await s.feed(user);
    expect(questions.map((q) => q.status)).toEqual([
      "open",
      "locked",
      "resolved",
      "resolved",
      "cancelled",
    ]);
    expect(questions[0]).toMatchObject({ myAnswer: "a", distribution: null, answerCount: 1 });
    expect(questions[1]!.distribution).not.toBeNull();
    expect(questions[2]!.correctOptionId).toBe("b");
    expect(questions[3]!.correctOptionId).toBeNull();
    expect(questions[4]!.cancelReason).toBe("Finale annulée");
    expect((await s.feed(undefined)).questions[0]!.myAnswer).toBeNull();
  });
});

describe("PickemService.answer", () => {
  it("enregistre, refuse fermé, choix inconnu, brouillon ou privé", async () => {
    const prisma = db();
    const s = make(prisma);
    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(question());
    expect(await s.answer(user, "q1", "a")).toEqual({ optionId: "a" });
    expect(prisma.pickemAnswer.upsert).toHaveBeenCalledOnce();

    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(question({ closesAt: PAST }));
    await expect(s.answer(user, "q1", "a")).rejects.toBeInstanceOf(ConflictException);
    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(question());
    await expect(s.answer(user, "q1", "z")).rejects.toBeInstanceOf(BadRequestException);
    for (const q of [
      null,
      question({ config: {} }),
      question({ config: config({ draft: true }) }),
      question({ tournament: { isPublic: false } }),
    ]) {
      prisma.pickemQuestion.findUnique.mockResolvedValueOnce(q);
      await expect(s.answer(user, "q1", "a")).rejects.toBeInstanceOf(NotFoundException);
    }
  });
});

describe("PickemService.overview", () => {
  it("statistiques (sauf start.gg), taux de bonnes réponses, brouillons et annulations", async () => {
    const prisma = db();
    const t = (source: string) => ({
      source,
      game: { statistics: [{ id: "st", key: "map", label: "Carte", kind: "CHOICE", choices: [] }] },
      stages: [{ id: "s1", order: 1 }],
      questions: [
        question({
          status: "RESOLVED",
          answer: { correctOptionIds: ["a"] },
          answers: [{ value: { optionId: "a" } }, { value: { optionId: "b" } }, { value: null }],
        }),
        question({
          id: "q2",
          status: "RESOLVED",
          answer: { correctOptionIds: ["a"] },
          answers: [],
        }),
        question({ id: "q3", config: config({ draft: true }) }),
        question({ id: "q4", status: "CANCELLED", config: config({ cancelReason: "motif" }) }),
        question({ id: "q5", config: null }),
      ],
    });
    prisma.tournament.findUnique
      .mockResolvedValueOnce(t("INTERNAL"))
      .mockResolvedValueOnce(t("STARTGG"));
    const s = make(prisma);
    const res = await s.overview("t1");
    expect(res).toMatchObject({
      source: "internal",
      predictorCount: 1,
      stages: [{ name: "Phase 1" }],
    });
    expect(res.statistics).toHaveLength(1);
    expect(res.questions.map((q) => [q.status, q.correctPercent, q.cancelReason])).toEqual([
      ["resolved", 33, null],
      ["resolved", null, null],
      ["draft", null, null],
      ["cancelled", null, "motif"],
    ]);
    expect((await s.overview("t1")).statistics).toEqual([]);
    await expect(s.overview("absent")).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe("PickemService.create", () => {
  const input = {
    template: "ranking" as const,
    subject: "winner",
    stageId: null,
    title: "Vainqueur ?",
    points: 10,
    closesAt: null,
    publish: true,
  };

  it("publiée ou brouillon ; clôture au premier match, sinon au début du tournoi", async () => {
    const prisma = db();
    prisma.tournament.findUnique.mockResolvedValue({ id: "t1", source: "INTERNAL", startsAt: NOW });
    prisma.match.findFirst.mockResolvedValueOnce({ scheduledAt: FUTURE });
    const s = make(prisma);
    expect((await s.create("t1", input as never, admin)).message).toMatch(/publiée/);
    expect(prisma.pickemQuestion.create.mock.calls[0]![0]).toMatchObject({
      data: { closesAt: FUTURE },
    });
    const draft = await s.create("t1", { ...input, publish: false, stageId: "s1" } as never, admin);
    expect(draft.message).toMatch(/brouillon/);
    expect(prisma.pickemQuestion.create.mock.calls[1]![0]).toMatchObject({
      data: { closesAt: NOW },
    });
    await s.create("t1", { ...input, closesAt: PAST.toISOString() } as never, admin);
    expect(prisma.pickemQuestion.create.mock.calls[2]![0]).toMatchObject({
      data: { closesAt: PAST },
    });
  });

  it("refuse tournoi absent, phase étrangère, question non résoluble (stat sur start.gg)", async () => {
    const prisma = db();
    const s = make(prisma);
    await expect(s.create("absent", input as never, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.tournament.findUnique.mockResolvedValue({ id: "t1", source: "STARTGG", startsAt: NOW });
    await expect(s.create("t1", { ...input, stageId: "autre" } as never, admin)).rejects.toThrow(
      /n'appartient pas/,
    );
    await expect(
      s.create("t1", { ...input, template: "most_picked", subject: "map" } as never, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("une erreur inattendue du moteur remonte telle quelle", async () => {
    const prisma = db();
    prisma.tournament.findUnique.mockResolvedValue({ id: "t1", source: "INTERNAL", startsAt: NOW });
    const s = make(prisma);
    await expect(
      s.create("t1", { ...input, template: "inconnu" } as never, admin),
    ).rejects.not.toBeInstanceOf(BadRequestException);
  });
});

describe("PickemService.publish et cancel", () => {
  it("publie un brouillon une fois", async () => {
    const prisma = db();
    const s = make(prisma);
    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(
      question({ config: config({ draft: true }) }),
    );
    expect((await s.publish("q1", admin)).message).toMatch(/publiée/);
    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(question());
    await expect(s.publish("q1", admin)).rejects.toBeInstanceOf(ConflictException);
    await expect(s.publish("absent", admin)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("annule, prévient les participants, refuse une seconde fois", async () => {
    const prisma = db();
    const s = make(prisma);
    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(
      question({ _count: { answers: 1 }, answers: [{ userId: "u1" }] }),
    );
    expect((await s.cancel("q1", { reason: "Erreur" }, admin)).message).toMatch(/1 participants/);
    expect(prisma.notification.createMany).toHaveBeenCalledOnce();
    prisma.pickemQuestion.findUnique.mockResolvedValueOnce(question({ status: "CANCELLED" }));
    await expect(s.cancel("q1", { reason: "x" }, admin)).rejects.toBeInstanceOf(ConflictException);
    await expect(s.cancel("absent", { reason: "x" }, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe("resolveTournamentPickem : recalcul en cascade", () => {
  const ranking = (subject: string) =>
    buildPickemSpec(
      { template: "ranking", subject, stageId: null },
      {
        stages: [{ id: "s1", order: 1, format: "single_elimination" }],
        matches: [],
        teams: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
        players: [],
        stat: null,
      },
    ).spec;

  it("sans question : aucune lecture du tournoi", async () => {
    const prisma = db();
    await resolveTournamentPickem(prisma as never, audit(prisma), "t1", NOW);
    expect(prisma.tournament.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("résout, attribue les points, ignore ce qui est déjà à jour", async () => {
    const prisma = db();
    prisma.pickemQuestion.findMany.mockResolvedValue([
      question({
        config: config({ spec: ranking("winner") }),
        answers: [
          { id: "r1", userId: "u1", value: { optionId: "a" }, points: null },
          { id: "r2", userId: "u2", value: { optionId: "b" }, points: null },
        ],
      }),
      question({
        id: "à-jour",
        status: "RESOLVED",
        closesAt: PAST,
        answer: { correctOptionIds: ["a"] },
        config: config({ spec: ranking("winner") }),
      }),
      question({ id: "brouillon", config: config({ draft: true }) }),
      question({ id: "annulée-main", config: config({ cancelledByAdmin: true }) }),
      question({ id: "illisible", config: null }),
    ]);
    await resolveTournamentPickem(prisma as never, audit(prisma), "t1", NOW);
    expect(prisma.pickemQuestion.update).toHaveBeenCalledOnce();
    expect(prisma.pickemQuestion.update.mock.calls[0]![0]).toMatchObject({
      where: { id: "q1" },
      data: { status: "RESOLVED", closesAt: NOW, answer: { correctOptionIds: ["a"] } },
    });
    expect(prisma.pickemAnswer.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.notification.createMany).toHaveBeenCalledOnce();
  });

  it("annule quand une donnée manque, une seule fois", async () => {
    const prisma = db();
    prisma.tournament.findUniqueOrThrow.mockResolvedValue(tournamentRow());
    const upset = ranking("upset");
    const reason = "Aucune surprise : les favoris ont tous gagné.";
    prisma.pickemQuestion.findMany.mockResolvedValue([
      question({
        config: config({ spec: upset }),
        answers: [{ id: "r1", userId: "u1", value: null, points: null }],
      }),
      question({
        id: "déjà",
        status: "CANCELLED",
        config: config({ spec: upset, cancelReason: reason }),
      }),
    ]);
    await resolveTournamentPickem(prisma as never, audit(prisma), "t1", NOW);
    expect(prisma.pickemQuestion.update).toHaveBeenCalledOnce();
    expect(prisma.pickemQuestion.update.mock.calls[0]![0]).toMatchObject({
      data: { status: "CANCELLED", config: { cancelReason: reason } },
    });
  });

  it("une correction rouvre la portée : questions remises en attente", async () => {
    const prisma = db();
    prisma.tournament.findUniqueOrThrow.mockResolvedValue(tournamentRow("live"));
    prisma.pickemQuestion.findMany.mockResolvedValue([
      question({ status: "RESOLVED", closesAt: PAST, config: config({ spec: ranking("winner") }) }),
      question({
        id: "q2",
        status: "CANCELLED",
        closesAt: FUTURE,
        config: config({ spec: ranking("winner") }),
      }),
      question({ id: "q3", status: "OPEN", config: config({ spec: ranking("winner") }) }),
    ]);
    await resolveTournamentPickem(prisma as never, audit(prisma), "t1", NOW);
    expect(
      prisma.pickemQuestion.update.mock.calls.map(
        (c) => (c as never as [{ data: { status: string } }])[0].data.status,
      ),
    ).toEqual(["LOCKED", "OPEN"]);
  });

  it("un tournoi dont la finale est un exempt : rien à résoudre", async () => {
    const prisma = db();
    prisma.tournament.findUniqueOrThrow.mockResolvedValue(tournamentRow("bye"));
    prisma.pickemQuestion.findMany.mockResolvedValue([
      question({ config: config({ spec: ranking("winner") }) }),
    ]);
    await resolveTournamentPickem(prisma as never, audit(prisma), "t1", NOW);
    expect(prisma.pickemQuestion.update).not.toHaveBeenCalled();
  });
});
