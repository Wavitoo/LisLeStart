import { ConflictException, NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { AuditEntryInput, AuditService } from "../audit/audit.service";
import type { GamesService } from "../games/games.service";
import {
  TemplateNameTakenError,
  TemplateNotFoundError,
  TournamentsRepository,
  type AfterCreate,
  type NewTemplate,
  type NewTournament,
  type StoredTemplate,
  type StoredTournament,
} from "./tournaments.repository";
import { createTournamentSchema, type NewEditionInput } from "./tournaments.schemas";
import { TournamentsService } from "./tournaments.service";

/** Copie sans certaines clés (évite les variables inutilisées des déstructurations). */
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

const GAME = { id: "game-1", name: "Baby-foot" };
const admin: AuthUser = { id: "admin-1", email: "a@example.test", displayName: "A", role: "admin" };
/** Client de transaction factice, transmis tel quel au journal d'audit. */
const TX = { transaction: true } as unknown as Parameters<AfterCreate>[1];

/** Faux dépôt en mémoire, pour tester le service sans base. */
class InMemoryTournaments extends TournamentsRepository {
  tournaments = new Map<string, StoredTournament>();
  templates = new Map<string, StoredTemplate>();
  private next = 0;

  async findById(id: string) {
    return this.tournaments.get(id) ?? null;
  }

  async create({ gameId, stages, ...rest }: NewTournament, afterCreate: AfterCreate) {
    const id = `t${++this.next}`;
    const tournament: StoredTournament = {
      ...rest,
      id,
      game: { id: gameId, name: GAME.name },
      source: "internal",
      readOnly: false,
      stages: stages.map((stage, index) => ({ ...stage, id: `${id}-s${index}`, order: index + 1 })),
      createdAt: new Date(),
    };
    await afterCreate(tournament, TX); // en échec, le tournoi n'est pas gardé (transaction)
    this.tournaments.set(id, tournament);
    return tournament;
  }

  async listTemplates() {
    return [...this.templates.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async findTemplate(id: string) {
    return this.templates.get(id) ?? null;
  }

  async createTemplate({ name, gameId, config }: NewTemplate) {
    if ([...this.templates.values()].some((template) => template.name === name)) {
      throw new TemplateNameTakenError();
    }
    const template = {
      id: `m${++this.next}`,
      name,
      game: { id: gameId, name: GAME.name },
      config,
      createdAt: new Date(),
    };
    this.templates.set(template.id, template);
    return template;
  }

  async deleteTemplate(id: string) {
    if (!this.templates.delete(id)) throw new TemplateNotFoundError();
  }
}

const games = {
  get: async (id: string) => {
    if (id !== GAME.id) throw new NotFoundException("Jeu introuvable.");
    return { ...GAME, statistics: [] };
  },
} as unknown as GamesService;

const input = createTournamentSchema.parse({
  name: "Coupe d'hiver",
  gameId: GAME.id,
  startsAt: "2027-01-23T09:00:00Z",
  endsAt: "2027-01-23T19:00:00Z",
  location: "onsite",
  visibility: "invite",
  participantMode: "team",
  teamSize: { min: 2, max: 2 },
  capacity: 8,
  rules: "Fair-play.",
  stages: [{ format: "single_elimination", settings: { bestOf: 3 } }],
});

const edition: NewEditionInput = {
  name: "Coupe de printemps",
  startsAt: new Date("2027-04-10T09:00:00Z"),
  endsAt: new Date("2027-04-10T18:00:00Z"),
};

describe("TournamentsService", () => {
  let repository: InMemoryTournaments;
  let service: TournamentsService;
  let journal: Array<{ entry: AuditEntryInput; db: unknown }>;

  beforeEach(() => {
    repository = new InMemoryTournaments();
    journal = [];
    const audit = {
      record: async (entry: AuditEntryInput, db: unknown) => journal.push({ entry, db }),
    } as unknown as AuditService;
    service = new TournamentsService(repository, games, audit);
  });

  it("crée un tournoi avec ses étapes ordonnées", async () => {
    const created = await service.create(input, admin);
    expect(created).toMatchObject({ name: "Coupe d'hiver", visibility: "invite", capacity: 8 });
    expect(created.stages).toMatchObject([{ order: 1, format: "single_elimination" }]);
  });

  it("journalise chaque création dans la transaction, avec l'auteur et l'origine", async () => {
    const source = await service.create(input, admin);
    const copy = await service.duplicate(source.id, edition, admin);
    const template = await service.saveAsTemplate(source.id, { name: "Duo" });
    const fromTemplate = await service.createFromTemplate(template.id, edition, admin);

    expect(journal.map(({ db }) => db)).toEqual([TX, TX, TX]);
    expect(journal.map(({ entry }) => entry)).toMatchObject([
      {
        actorId: admin.id,
        action: "tournament.created",
        target: `tournament:${source.id}`,
        after: { from: "scratch", name: "Coupe d'hiver", gameId: GAME.id },
      },
      {
        target: `tournament:${copy.id}`,
        after: { from: "duplicate", tournamentId: source.id, startsAt: "2027-04-10T09:00:00.000Z" },
      },
      {
        target: `tournament:${fromTemplate.id}`,
        after: { from: "template", templateId: template.id, stages: ["single_elimination"] },
      },
    ]);
  });

  it("ne garde pas le tournoi si l'audit échoue", async () => {
    const failing = {
      record: async () => {
        throw new Error("journal indisponible");
      },
    } as unknown as AuditService;
    service = new TournamentsService(repository, games, failing);
    await expect(service.create(input, admin)).rejects.toThrow("journal indisponible");
    expect(repository.tournaments.size).toBe(0);
  });

  it("refuse un jeu inconnu (404)", async () => {
    await expect(service.create({ ...input, gameId: "inconnu" }, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("duplique les réglages et les étapes avec un nouveau nom et de nouvelles dates", async () => {
    const source = await service.create(input, admin);
    const copy = await service.duplicate(source.id, edition, admin);
    expect(copy.id).not.toBe(source.id);
    expect(copy).toMatchObject({ ...edition, rules: "Fair-play.", teamSize: { min: 2, max: 2 } });
    expect(copy.stages.map(({ format, settings }) => ({ format, settings }))).toEqual(
      source.stages.map(({ format, settings }) => ({ format, settings })),
    );
  });

  it("refuse de dupliquer un tournoi inconnu (404)", async () => {
    await expect(service.duplicate("absent", edition, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("duplique un tournoi importé comme un tournoi natif : la copie est interne", async () => {
    const imported = await service.create(input, admin);
    repository.tournaments.set(imported.id, { ...imported, source: "startgg", readOnly: true });

    const copy = await service.duplicate(imported.id, edition, admin);
    expect(copy).toMatchObject({ source: "internal", readOnly: false, capacity: 8 });
    const template = await service.saveAsTemplate(imported.id, { name: "Import" });
    expect(template.config.stages).toEqual(
      copy.stages.map(({ format, settings }) => ({ format, settings })),
    );
  });

  it("refuse (409, erreurs par champ) de reprendre des réglages hors des règles internes", async () => {
    const imported = await service.create(input, admin);
    // Ex. un import start.gg à 4 096 places et à étape sans réglages complets
    repository.tournaments.set(imported.id, {
      ...imported,
      source: "startgg",
      capacity: 4096,
      stages: [{ id: "s", order: 1, format: "swiss", settings: {} as never }],
    });

    const error = await service.duplicate(imported.id, edition, admin).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    const fields = (error as ConflictException).getResponse() as { errors: { field: string }[] };
    expect(fields.errors.map((e) => e.field)).toEqual(["capacity", "stages.0.settings.rounds"]);
    await expect(service.saveAsTemplate(imported.id, { name: "X" })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("enregistre un tournoi comme modèle puis crée un tournoi à partir du modèle", async () => {
    const source = await service.create(input, admin);
    const template = await service.saveAsTemplate(source.id, { name: "Duo, BO3" });
    expect(template.config).not.toHaveProperty("name");
    expect(template.config).not.toHaveProperty("startsAt");

    const created = await service.createFromTemplate(template.id, edition, admin);
    expect(created).toMatchObject({ ...edition, game: { id: GAME.id }, capacity: 8 });
    expect(created.stages).toHaveLength(1);
  });

  it("crée, liste et supprime des modèles ; nom en double → 409", async () => {
    const { gameId, ...config } = omit(input, "name", "startsAt", "endsAt");
    await service.createTemplate({ name: "B", gameId, ...config });
    await service.createTemplate({ name: "A", gameId, ...config });
    expect((await service.listTemplates()).map((template) => template.name)).toEqual(["A", "B"]);

    await expect(service.createTemplate({ name: "A", gameId, ...config })).rejects.toBeInstanceOf(
      ConflictException,
    );

    const [first] = await service.listTemplates();
    await service.deleteTemplate(first!.id);
    await expect(service.getTemplate(first!.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deleteTemplate(first!.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuse un modèle pour un jeu inconnu et une création depuis un modèle inconnu", async () => {
    const config = omit(input, "name", "startsAt", "endsAt");
    await expect(
      service.createTemplate({ ...config, name: "X", gameId: "inconnu" }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.createFromTemplate("absent", edition, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
