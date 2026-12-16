/**
 * Duplication d'un tournoi et inscriptions (#30) : la copie reprend le mode, la fenêtre (décalée
 * comme les dates) et les champs actifs ; jamais les inscriptions ni les réponses.
 */
import type { AuthUser } from "@lislestart/shared";
import { describe, expect, it, vi } from "vitest";
import type { AuditService } from "../audit/audit.service";
import type { GamesService } from "../games/games.service";
import type { PrismaService } from "../prisma/prisma.service";
import {
  PrismaTournamentsRepository,
  TournamentsRepository,
  toStoredTournament,
  type AfterCreate,
  type NewTournament,
  type StoredTournament,
} from "./tournaments.repository";
import { TournamentsService } from "./tournaments.service";

const admin: AuthUser = { id: "admin-1", email: "a@example.test", displayName: "A", role: "admin" };
const game = { id: "g1", name: "Baby-foot" };
const stage = {
  format: "single_elimination" as const,
  settings: {
    bestOf: 1 as const,
    seeding: "auto" as const,
    stations: null,
    qualifiers: null,
    finalBestOf: null,
  },
};

const source: StoredTournament = {
  id: "src",
  name: "Coupe d'hiver",
  game,
  source: "internal",
  readOnly: false,
  startsAt: new Date("2027-01-23T09:00:00.000Z"),
  endsAt: new Date("2027-01-23T19:00:00.000Z"),
  location: "onsite",
  visibility: "public",
  participantMode: "solo",
  teamSize: { min: 1, max: 1 },
  maxSubs: 0,
  capacity: 16,
  description: null,
  rules: null,
  stages: [{ id: "s1", order: 1, ...stage }],
  registration: {
    mode: "validation",
    opensAt: new Date("2027-01-02T09:00:00.000Z"),
    closesAt: new Date("2027-01-20T18:00:00.000Z"),
  },
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
};

class Repo extends TournamentsRepository {
  created: NewTournament[] = [];
  constructor(private readonly stored: StoredTournament) {
    super();
  }
  async findById(id: string) {
    return id === this.stored.id ? this.stored : null;
  }
  async create(tournament: NewTournament, afterCreate: AfterCreate) {
    this.created.push(tournament);
    const copy = { ...this.stored, id: "copy", name: tournament.name };
    await afterCreate(copy, {} as never);
    return copy;
  }
  listTemplates = vi.fn();
  findTemplate = vi.fn();
  createTemplate = vi.fn();
  deleteTemplate = vi.fn();
}

const service = (repo: Repo) =>
  new TournamentsService(repo, {} as GamesService, { record: vi.fn() } as unknown as AuditService);

describe("duplication : réglages d'inscription", () => {
  it("copie le mode et décale la fenêtre comme les dates, champs du tournoi source", async () => {
    const repo = new Repo(source);
    await service(repo).duplicate(
      "src",
      {
        name: "Coupe de printemps",
        startsAt: new Date("2027-04-10T09:00:00.000Z"),
        endsAt: new Date("2027-04-10T18:00:00.000Z"),
      },
      admin,
    );
    // Décalage : 2027-01-23 → 2027-04-10 = 77 jours
    expect(repo.created[0]!.registration).toEqual({
      mode: "validation",
      opensAt: new Date("2027-03-20T09:00:00.000Z"),
      closesAt: new Date("2027-04-07T18:00:00.000Z"),
      copyFieldsFrom: "src",
    });
  });

  it("copie d'un tournoi importé : inscriptions fermées", async () => {
    const repo = new Repo({ ...source, source: "startgg", readOnly: true });
    await service(repo).duplicate(
      "src",
      { name: "Copie", startsAt: source.startsAt, endsAt: source.endsAt },
      admin,
    );
    expect(repo.created[0]!.registration).toMatchObject({ mode: "closed" });
  });
});

describe("dépôt Prisma : création d'une copie", () => {
  const row = {
    id: "copy",
    name: "Copie",
    game,
    gameId: "g1",
    source: "INTERNAL",
    startsAt: source.startsAt,
    endsAt: source.endsAt,
    location: "ONSITE",
    isPublic: true,
    teamSizeMin: 1,
    teamSize: 1,
    maxSubs: 0,
    capacity: 16,
    description: null,
    rules: null,
    readOnly: false,
    registrationMode: "VALIDATION",
    registrationOpensAt: null,
    registrationClosesAt: null,
    createdAt: source.createdAt,
    stages: [{ id: "s1", order: 1, format: "SINGLE_ELIMINATION", settings: stage.settings }],
  };
  const fieldRow = {
    id: "f1",
    tournamentId: "src",
    key: "poste",
    label: "Poste",
    helpText: null,
    type: "SINGLE_CHOICE",
    required: true,
    choices: [
      { key: "a", label: "A" },
      { key: "b", label: "B" },
    ],
    min: null,
    max: null,
    order: 3,
    archivedAt: null,
    createdAt: source.createdAt,
  };

  it("écrit le mode et la fenêtre, recopie les champs actifs, sans toucher aux inscriptions", async () => {
    const tournament = { create: vi.fn().mockResolvedValue(row) };
    const registrationField = {
      findMany: vi.fn().mockResolvedValue([fieldRow]),
      createMany: vi.fn(),
    };
    const registration = { create: vi.fn(), createMany: vi.fn() };
    const tx = { tournament, registrationField, registration };
    const prisma = {
      $transaction: (fn: (db: unknown) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaService;

    const stored = await new PrismaTournamentsRepository(prisma).create(
      {
        name: "Copie",
        gameId: "g1",
        startsAt: source.startsAt,
        endsAt: source.endsAt,
        location: "onsite",
        visibility: "public",
        participantMode: "solo",
        teamSize: { min: 1, max: 1 },
        maxSubs: 0,
        capacity: 16,
        description: null,
        rules: null,
        stages: [stage],
        registration: {
          mode: "validation",
          opensAt: null,
          closesAt: new Date("2027-01-20T18:00:00.000Z"),
          copyFieldsFrom: "src",
        },
      },
      async () => undefined,
    );

    expect(tournament.create.mock.calls[0]![0].data).toMatchObject({
      registrationMode: "VALIDATION",
      registrationOpensAt: null,
      registrationClosesAt: new Date("2027-01-20T18:00:00.000Z"),
    });
    expect(registrationField.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tournamentId: "src", archivedAt: null } }),
    );
    expect(registrationField.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ tournamentId: "copy", key: "poste", order: 1, required: true }),
      ],
    });
    expect(registration.create).not.toHaveBeenCalled();
    expect(registration.createMany).not.toHaveBeenCalled();
    expect(stored.registration).toEqual({ mode: "validation", opensAt: null, closesAt: null });
  });

  it("un tournoi existant se lit en inscriptions fermées par défaut", () => {
    const legacy: Partial<typeof row> = { ...row };
    delete legacy.registrationMode;
    expect(toStoredTournament(legacy as never).registration).toEqual({
      mode: "closed",
      opensAt: null,
      closesAt: null,
    });
  });
});
