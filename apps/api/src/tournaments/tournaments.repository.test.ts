import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service";
import {
  InvalidTemplateConfigError,
  PrismaTournamentsRepository,
  TemplateNameTakenError,
  TemplateNotFoundError,
  TournamentGameNotFoundError,
  toStoredTemplate,
  toStoredTournament,
  type NewTournament,
} from "./tournaments.repository";

/** Faux Prisma dont `$transaction(fn)` appelle `fn` avec un client de transaction donné. */
const prismaWith = (models: Record<string, unknown>) => {
  const tx = { tournament: models.tournament };
  return {
    tx,
    prisma: {
      ...models,
      $transaction: (fn: (db: unknown) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaService,
  };
};

const noop = async () => undefined;

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("erreur simulée", { code, clientVersion: "test" });

const game = { id: "g1", name: "Baby-foot" };
const createdAt = new Date("2026-12-01T00:00:00Z");

const tournament: NewTournament = {
  name: "Coupe",
  gameId: "g1",
  startsAt: new Date("2027-01-23T09:00:00Z"),
  endsAt: new Date("2027-01-23T19:00:00Z"),
  location: "mixed",
  visibility: "invite",
  participantMode: "team",
  teamSize: { min: 4, max: 5 },
  maxSubs: 1,
  capacity: 8,
  description: null,
  rules: null,
  stages: [
    {
      format: "double_elimination",
      settings: { bestOf: 1, seeding: "auto", stations: null, qualifiers: null, finalBestOf: 3 },
    },
  ],
};

const row = {
  id: "t1",
  name: "Coupe",
  gameId: "g1",
  game,
  source: "INTERNAL",
  externalId: null,
  startsAt: tournament.startsAt,
  endsAt: tournament.endsAt,
  location: "MIXED",
  isPublic: false,
  teamSizeMin: 4,
  teamSize: 5,
  maxSubs: 1,
  capacity: 8,
  description: null,
  rules: null,
  readOnly: false,
  createdAt,
  stages: [
    {
      id: "s1",
      tournamentId: "t1",
      order: 1,
      format: "DOUBLE_ELIMINATION",
      settings: tournament.stages[0]!.settings,
    },
  ],
} as const;

describe("PrismaTournamentsRepository", () => {
  it("écrit les enums en capitales, la visibilité en booléen et les étapes numérotées", async () => {
    const create = vi.fn().mockResolvedValue(row);
    const { prisma } = prismaWith({ tournament: { create } });

    const stored = await new PrismaTournamentsRepository(prisma).create(tournament, noop);

    expect(create.mock.calls[0]![0].data).toMatchObject({
      location: "MIXED",
      isPublic: false,
      teamSizeMin: 4,
      teamSize: 5,
      stages: { create: [{ order: 1, format: "DOUBLE_ELIMINATION" }] },
    });
    const { stages, ...settings } = tournament;
    expect({ ...stored, gameId: "g1" }).toMatchObject({ ...settings, id: "t1", game });
    expect(stored).not.toHaveProperty("gameId");
    expect(stored).toMatchObject({ source: "internal", stages: [{ id: "s1", ...stages[0] }] });
  });

  it("appelle afterCreate dans la transaction et propage son échec", async () => {
    const { prisma, tx } = prismaWith({ tournament: { create: vi.fn().mockResolvedValue(row) } });
    const repository = new PrismaTournamentsRepository(prisma);
    const afterCreate = vi.fn().mockResolvedValue(undefined);

    const stored = await repository.create(tournament, afterCreate);
    expect(afterCreate).toHaveBeenCalledWith(stored, tx);

    const failure = new Error("audit impossible");
    await expect(repository.create(tournament, vi.fn().mockRejectedValue(failure))).rejects.toBe(
      failure,
    );
  });

  it("relit un tournoi solo (taille 1) en participantMode « solo »", () => {
    const solo = toStoredTournament({ ...row, teamSizeMin: 1, teamSize: 1, maxSubs: 0 } as never);
    expect(solo).toMatchObject({ participantMode: "solo", teamSize: { min: 1, max: 1 } });
  });

  it("refuse de relire un modèle dont la configuration est invalide", () => {
    expect(() =>
      toStoredTemplate({
        id: "m1",
        name: "M",
        gameId: "g1",
        game,
        config: { capacity: 1 },
        createdAt,
      }),
    ).toThrow(InvalidTemplateConfigError);
  });

  it("traduit les erreurs Prisma", async () => {
    const fail = (error: unknown) => vi.fn().mockRejectedValue(error);
    const repositoryFailingWith = (error: unknown) =>
      new PrismaTournamentsRepository(
        prismaWith({
          tournament: { create: fail(error) },
          tournamentTemplate: { create: fail(error), delete: fail(error) },
        }).prisma,
      );
    const template = { name: "M", gameId: "g1", config: tournament };

    await expect(
      repositoryFailingWith(prismaError("P2003")).create(tournament, noop),
    ).rejects.toThrow(TournamentGameNotFoundError);
    await expect(
      repositoryFailingWith(prismaError("P2002")).createTemplate(template),
    ).rejects.toThrow(TemplateNameTakenError);
    await expect(
      repositoryFailingWith(prismaError("P2003")).createTemplate(template),
    ).rejects.toThrow(TournamentGameNotFoundError);
    await expect(repositoryFailingWith(prismaError("P2025")).deleteTemplate("m1")).rejects.toThrow(
      TemplateNotFoundError,
    );
    const other = new Error("base injoignable");
    await expect(repositoryFailingWith(other).create(tournament, noop)).rejects.toBe(other);
  });
});
