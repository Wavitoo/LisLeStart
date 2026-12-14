import { describe, expect, it } from "vitest";
import { AppendOnlyError, createPrismaService } from "./prisma.service";

/** Erreur levée par un appel Prisma (ou undefined s'il réussit). */
const failure = (call: () => PromiseLike<unknown>): Promise<unknown> =>
  Promise.resolve()
    .then(call)
    .then(
      () => undefined,
      (e: unknown) => e,
    );

// Adresse jamais contactée : l'extension refuse avant toute requête vers la base
const prisma = createPrismaService({ datasourceUrl: "postgresql://test@127.0.0.1:1/aucune" });

describe("protection d'ajout seul (ResultEvent, AuditLog)", () => {
  const where = { id: "x" };
  it.each([
    ["ResultEvent", "update", () => prisma.resultEvent.update({ where, data: { payload: {} } })],
    ["ResultEvent", "updateMany", () => prisma.resultEvent.updateMany({ data: { payload: {} } })],
    [
      "ResultEvent",
      "upsert",
      () => prisma.resultEvent.upsert({ where, create: {} as never, update: {} }),
    ],
    ["ResultEvent", "delete", () => prisma.resultEvent.delete({ where })],
    ["ResultEvent", "deleteMany", () => prisma.resultEvent.deleteMany({})],
    ["AuditLog", "update", () => prisma.auditLog.update({ where, data: { target: "x" } })],
    ["AuditLog", "delete", () => prisma.auditLog.delete({ where })],
    ["AuditLog", "deleteMany", () => prisma.auditLog.deleteMany({})],
  ])("%s.%s est refusé", async (model, operation, call) => {
    const error = await failure(call);
    expect(error).toBeInstanceOf(AppendOnlyError);
    expect((error as Error).message).toBe(`${model} est en ajout seul : ${operation} refusé.`);
  });

  it("la lecture et l'ajout ne sont pas refusés par l'extension", async () => {
    for (const call of [
      () => prisma.resultEvent.findMany(),
      () => prisma.auditLog.create({ data: { action: "score.entered", target: "match:x" } }),
    ]) {
      const error = await failure(call);
      // Échec de connexion (aucune base ici), jamais un refus d'ajout seul
      expect(error).not.toBeInstanceOf(AppendOnlyError);
    }
  }, 20_000);
});
