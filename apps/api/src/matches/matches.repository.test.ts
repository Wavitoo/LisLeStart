import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import {
  ConcurrentWriteError,
  PrismaMatchesRepository,
  PrismaMatchesTransaction,
  toStoredMatch,
  toStoredSlots,
} from "./matches.repository";

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("erreur simulée", { code, clientVersion: "test" });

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

  it("manches déjà enregistrées (unicité match + numéro) → ConcurrentWriteError", async () => {
    const createMany = vi.fn(async () => {
      throw prismaError("P2002");
    });
    await expect(
      tx({ matchGame: { createMany } }).createGames("m1", [
        { number: 1, scores: [1, 0], winnerSlot: 0, stats: {} },
      ]),
    ).rejects.toBeInstanceOf(ConcurrentWriteError);
  });

  it("enregistre un ResultEvent ENTERED, source INTERNAL", async () => {
    const create = vi.fn(async () => ({}));
    await tx({ resultEvent: { create } }).createResultEvent({
      matchId: "m1",
      actorId: "a1",
      payload: { winnerId: "t1" },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        matchId: "m1",
        actorId: "a1",
        payload: { winnerId: "t1" },
        type: "ENTERED",
        source: "INTERNAL",
      },
    });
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
