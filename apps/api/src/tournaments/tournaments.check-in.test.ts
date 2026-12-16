/**
 * Duplication d'un tournoi et check-in (#32) : la copie reprend la plage, décalée comme les
 * dates, et le délai de grâce ; un tournoi sans plage reste sans plage.
 */
import type { AuthUser } from "@lislestart/shared";
import { describe, expect, it, vi } from "vitest";
import type { AuditService } from "../audit/audit.service";
import type { GamesService } from "../games/games.service";
import {
  TournamentsRepository,
  type AfterCreate,
  type NewTournament,
  type StoredTournament,
} from "./tournaments.repository";
import { TournamentsService } from "./tournaments.service";

const admin: AuthUser = { id: "admin-1", email: "a@example.test", displayName: "A", role: "admin" };

const source: StoredTournament = {
  id: "src",
  name: "Coupe Fictive d'hiver",
  game: { id: "g1", name: "Jeu Fictif" },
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
  stages: [
    {
      id: "s1",
      order: 1,
      format: "single_elimination",
      settings: { bestOf: 1, seeding: "auto", stations: null, qualifiers: null, finalBestOf: null },
    },
  ],
  checkIn: {
    opensAt: new Date("2027-01-23T07:00:00.000Z"),
    closesAt: new Date("2027-01-23T08:30:00.000Z"),
    graceMinutes: 15,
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

const duplicate = async (stored: StoredTournament) => {
  const repo = new Repo(stored);
  const service = new TournamentsService(
    repo,
    {} as GamesService,
    { record: vi.fn() } as unknown as AuditService,
  );
  await service.duplicate(
    "src",
    {
      name: "Coupe Fictive de printemps",
      startsAt: new Date("2027-04-10T09:00:00.000Z"),
      endsAt: new Date("2027-04-10T18:00:00.000Z"),
    },
    admin,
  );
  return repo.created[0]!;
};

describe("duplication : plage de check-in", () => {
  it("décale la plage comme les dates et garde le délai de grâce", async () => {
    expect((await duplicate(source)).checkIn).toEqual({
      opensAt: new Date("2027-04-10T07:00:00.000Z"),
      closesAt: new Date("2027-04-10T08:30:00.000Z"),
      graceMinutes: 15,
    });
  });

  it("sans plage : la copie n'en a pas", async () => {
    const withoutCheckIn: StoredTournament = { ...source };
    delete withoutCheckIn.checkIn;
    expect((await duplicate(withoutCheckIn)).checkIn).toBeUndefined();
  });
});
