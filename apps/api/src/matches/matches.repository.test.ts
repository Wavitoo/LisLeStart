import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import {
  PrismaMatchesRepository,
  PrismaMatchesTransaction,
  toStoredMatch,
  toStoredSlots,
} from "./matches.repository";

const tx = (models: Record<string, unknown>) =>
  new PrismaMatchesTransaction(models as unknown as Prisma.TransactionClient);

describe("PrismaMatchesTransaction", () => {
  it("verrouille l'étape avec SELECT … FOR UPDATE, identifiant passé en paramètre", async () => {
    const $queryRaw = vi.fn(async () => [{ id: "s1" }]);
    expect(await tx({ $queryRaw }).lockStage("s1'; DROP TABLE x; --")).toBe(true);
    const [strings, ...values] = $queryRaw.mock.calls[0] as unknown as [string[], ...unknown[]];
    expect(strings.join("?")).toMatch(/SELECT id FROM "Stage" WHERE id = \? FOR UPDATE/);
    expect(values).toEqual(["s1'; DROP TABLE x; --"]);
  });

  it("lockStage renvoie false pour une étape inconnue", async () => {
    expect(await tx({ $queryRaw: async () => [] }).lockStage("s1")).toBe(false);
  });

  it("ne met à jour un match que s'il a toujours le statut lu", async () => {
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const ok = await tx({ match: { updateMany } }).updateMatch("m1", "scheduled", {
      status: "done",
      slots: [],
    });
    expect(ok).toBe(false);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "m1", status: "SCHEDULED" },
      data: { status: "DONE", slots: [] },
    });
  });

  it("remplace les manches d'un match (état dérivé)", async () => {
    const deleteMany = vi.fn(async () => ({ count: 1 }));
    const createMany = vi.fn(async () => ({ count: 1 }));
    const t = tx({ matchGame: { deleteMany, createMany } });
    await t.replaceGames("m1", [{ number: 1, scores: [1, 0], winnerSlot: 0, stats: {} }]);
    expect(deleteMany).toHaveBeenCalledWith({ where: { matchId: "m1" } });
    expect(createMany).toHaveBeenCalledWith({
      data: [{ matchId: "m1", number: 1, result: { scores: [1, 0], winnerSlot: 0 }, stats: {} }],
    });
    await t.replaceGames("m1", []);
    expect(createMany).toHaveBeenCalledOnce();
  });

  it("enregistre un ResultEvent avec son type, sa source et sa date", async () => {
    const create = vi.fn(async () => ({ id: "e1" }));
    const createdAt = new Date("2027-01-23T10:00:00Z");
    const event = {
      matchId: "m1",
      actorId: "a1",
      type: "CORRECTED" as const,
      source: "INTERNAL" as const,
      createdAt,
      payload: { winnerId: "t1" },
    };
    expect(await tx({ resultEvent: { create } }).createResultEvent(event)).toBe("e1");
    expect(create).toHaveBeenCalledWith({ data: event, select: { id: true } });
  });
});

describe("PrismaMatchesRepository", () => {
  it("exécute la saisie dans une transaction interactive Prisma", async () => {
    const db = { marker: true };
    const $transaction = vi.fn(async (fn: (db: unknown) => Promise<unknown>) => fn(db));
    const repo = new PrismaMatchesRepository({ $transaction } as unknown as PrismaService);
    const seen = await repo.transaction(async (t) => t.db);
    expect(seen).toBe(db);
    expect($transaction).toHaveBeenCalledOnce();
  });
});

describe("conversion des lignes", () => {
  it("relit des emplacements JSON mal formés sans planter", () => {
    expect(toStoredSlots("pas un tableau")).toEqual([]);
    expect(toStoredSlots([null, { participantId: 3, from: { round: "x" } }])).toEqual([
      { participantId: null, seed: null, isBye: false, from: null, fromResult: null, score: null },
      { participantId: null, seed: null, isBye: false, from: null, fromResult: null, score: null },
    ]);
  });

  it("convertit statut, emplacements et manches", () => {
    const match = toStoredMatch({
      id: "m1",
      stageId: "s1",
      round: 2,
      number: 1,
      bestOf: 3,
      status: "DONE",
      scheduledAt: null,
      startedAt: null,
      slots: [{ participantId: "t1", seed: 1, isBye: false, from: null, score: 2 }],
      games: [
        {
          id: "g1",
          matchId: "m1",
          number: 1,
          result: { scores: [13, 9], winnerSlot: 0 },
          stats: {},
        },
      ],
    });
    expect(match.status).toBe("done");
    expect(match.slots[0]).toMatchObject({ participantId: "t1", score: 2, fromResult: null });
    expect(match.games).toEqual([{ number: 1, scores: [13, 9], winnerSlot: 0, stats: {} }]);
  });
});
