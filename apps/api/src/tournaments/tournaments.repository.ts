import { Injectable } from "@nestjs/common";
import type { PredictionMode } from "@lislestart/shared";
import { Prisma, type LocationType, type RegistrationMode, type StageFormat } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  tournamentSettingsSchema,
  type Location,
  type StageFormatName,
  type StageInput,
  type TournamentSettings,
} from "./tournaments.schemas";

export interface StoredStage {
  id: string;
  order: number;
  format: StageFormatName;
  settings: StageInput["settings"];
  /** Mode de pronostic (#53) ; MATCH par défaut. */
  predictionMode?: PredictionMode;
}

/** Mode et fenêtre d'inscription (#30) ; état et places : GET …/registrations/summary. */
export interface TournamentRegistration {
  mode: "open" | "validation" | "closed";
  opensAt: Date | null;
  closesAt: Date | null;
}

/** Réglages d'inscription d'une nouvelle édition (#30) : copie, jamais les inscriptions. */
export interface RegistrationCopy extends TournamentRegistration {
  /** Tournoi dont on recopie les champs personnalisés actifs. */
  copyFieldsFrom: string;
}

/** Plage de check-in (#32) : copiée (décalée) à la duplication ; réglée par PUT …/check-in-settings. */
export interface TournamentCheckIn {
  opensAt: Date;
  closesAt: Date;
  graceMinutes: number;
}

export interface StoredTournament extends Omit<TournamentSettings, "stages"> {
  id: string;
  name: string;
  game: { id: string; name: string };
  source: "internal" | "file_import" | "startgg";
  readOnly: boolean;
  startsAt: Date;
  endsAt: Date;
  stages: StoredStage[];
  /** Absent des faux dépôts des tests antérieurs à #30. */
  registration?: TournamentRegistration;
  /** Check-in (#32) ; absent sans plage. */
  checkIn?: TournamentCheckIn;
  createdAt: Date;
}

export interface StoredTemplate {
  id: string;
  name: string;
  game: { id: string; name: string };
  config: TournamentSettings;
  createdAt: Date;
}

export interface NewTournament extends TournamentSettings {
  name: string;
  gameId: string;
  startsAt: Date;
  endsAt: Date;
  /** Duplication (#30) : mode, fenêtre décalée et champs du tournoi source. */
  registration?: RegistrationCopy;
  /** Duplication (#32) : plage de check-in décalée comme le début du tournoi. */
  checkIn?: TournamentCheckIn;
}

export interface NewTemplate {
  name: string;
  gameId: string;
  config: TournamentSettings;
}

/** Levée quand le jeu n'existe pas (ou plus). */
export class TournamentGameNotFoundError extends Error {}
/** Levée quand un autre modèle porte déjà ce nom. */
export class TemplateNameTakenError extends Error {}
/** Levée quand le modèle à supprimer n'existe pas. */
export class TemplateNotFoundError extends Error {}
/** Levée quand un modèle enregistré ne respecte plus le schéma (base modifiée à la main). */
export class InvalidTemplateConfigError extends Error {}

/**
 * Appelé dans la transaction de création, avec le client de cette transaction : le journal
 * d'audit y écrit son entrée, pour qu'il n'y ait pas de tournoi sans trace ni l'inverse.
 */
export type AfterCreate = (
  tournament: StoredTournament,
  db: Prisma.TransactionClient,
) => Promise<unknown>;

/** Accès aux tournois internes et à leurs modèles ; remplacé par un faux en mémoire dans les tests. */
export abstract class TournamentsRepository {
  abstract findById(id: string): Promise<StoredTournament | null>;
  /**
   * Crée le tournoi et ses étapes, puis appelle `afterCreate`, le tout dans une transaction.
   * `db` : transaction déjà ouverte (import de fichier, #47), sinon une nouvelle.
   * @throws TournamentGameNotFoundError
   */
  abstract create(
    tournament: NewTournament,
    afterCreate: AfterCreate,
    db?: Prisma.TransactionClient,
  ): Promise<StoredTournament>;
  /** Modèles triés par nom. */
  abstract listTemplates(): Promise<StoredTemplate[]>;
  abstract findTemplate(id: string): Promise<StoredTemplate | null>;
  /** @throws TournamentGameNotFoundError, TemplateNameTakenError */
  abstract createTemplate(template: NewTemplate): Promise<StoredTemplate>;
  /** @throws TemplateNotFoundError */
  abstract deleteTemplate(id: string): Promise<void>;
}

const tournamentInclude = {
  game: { select: { id: true, name: true } },
  stages: { orderBy: { order: "asc" } },
} as const satisfies Prisma.TournamentInclude;

const templateInclude = {
  game: { select: { id: true, name: true } },
} as const satisfies Prisma.TournamentTemplateInclude;

type TournamentRow = Prisma.TournamentGetPayload<{ include: typeof tournamentInclude }>;
type TemplateRow = Prisma.TournamentTemplateGetPayload<{ include: typeof templateInclude }>;

const isPrismaError = (error: unknown, code: string): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;

// L'API parle en minuscules, l'enum Prisma en capitales
const toDbLocation = (location: Location) => location.toUpperCase() as LocationType;
const toDbFormat = (format: StageFormatName) => format.toUpperCase() as StageFormat;

/** Ligne Prisma → forme de l'API. Exportée pour les tests. */
export function toStoredTournament(row: TournamentRow): StoredTournament {
  const solo = row.teamSize === 1;
  return {
    id: row.id,
    name: row.name,
    game: row.game,
    source: row.source.toLowerCase() as StoredTournament["source"],
    readOnly: row.readOnly,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    location: row.location.toLowerCase() as Location,
    // Lignes simulées des tests antérieurs à #46 : pas de colonne
    ...(row.timezone ? { timezone: row.timezone } : {}),
    visibility: row.isPublic ? "public" : "invite",
    participantMode: solo ? "solo" : "team",
    teamSize: { min: row.teamSizeMin, max: row.teamSize },
    maxSubs: row.maxSubs,
    capacity: row.capacity,
    description: row.description,
    rules: row.rules,
    stages: row.stages.map((stage) => ({
      id: stage.id,
      order: stage.order,
      format: stage.format.toLowerCase() as StageFormatName,
      // Écrit par l'API après validation : on le relit tel quel
      settings: stage.settings as StageInput["settings"],
      ...(stage.predictionMode ? { predictionMode: stage.predictionMode } : {}),
    })),
    registration: {
      // Lignes simulées des tests antérieurs à #30 : pas de colonne, donc fermées
      mode: (row.registrationMode ?? "CLOSED").toLowerCase() as TournamentRegistration["mode"],
      opensAt: row.registrationOpensAt ?? null,
      closesAt: row.registrationClosesAt ?? null,
    },
    ...(row.checkInOpensAt && row.checkInClosesAt
      ? {
          checkIn: {
            opensAt: row.checkInOpensAt,
            closesAt: row.checkInClosesAt,
            graceMinutes: row.replacementGraceMinutes,
          },
        }
      : {}),
    createdAt: row.createdAt,
  };
}

/** Relit la configuration d'un modèle avec le même schéma qu'à l'écriture. */
export function toStoredTemplate(row: TemplateRow): StoredTemplate {
  const config = tournamentSettingsSchema.safeParse(row.config);
  if (!config.success) {
    throw new InvalidTemplateConfigError(`Modèle ${row.id} : configuration invalide.`);
  }
  return {
    id: row.id,
    name: row.name,
    game: row.game,
    config: config.data,
    createdAt: row.createdAt,
  };
}

/** Recopie les champs d'inscription actifs d'un tournoi (duplication, #30) ; jamais les réponses. */
async function copyRegistrationFields(
  db: Prisma.TransactionClient,
  fromId: string,
  toId: string,
): Promise<void> {
  const fields = await db.registrationField.findMany({
    where: { tournamentId: fromId, archivedAt: null },
    orderBy: [{ order: "asc" }, { key: "asc" }],
  });
  if (fields.length === 0) return;
  await db.registrationField.createMany({
    data: fields.map((field, index) => ({
      tournamentId: toId,
      key: field.key,
      label: field.label,
      helpText: field.helpText,
      type: field.type,
      required: field.required,
      choices: field.choices ?? Prisma.DbNull,
      min: field.min,
      max: field.max,
      order: index + 1,
    })),
  });
}

@Injectable()
export class PrismaTournamentsRepository extends TournamentsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findById(id: string): Promise<StoredTournament | null> {
    const row = await this.prisma.tournament.findUnique({
      where: { id },
      include: tournamentInclude,
    });
    return row ? toStoredTournament(row) : null;
  }

  async create(
    tournament: NewTournament,
    afterCreate: AfterCreate,
    outer?: Prisma.TransactionClient,
  ): Promise<StoredTournament> {
    const run = <T>(fn: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
      outer ? fn(outer) : this.prisma.$transaction(fn);
    try {
      return await run(async (db) => {
        const row = await db.tournament.create({
          data: {
            name: tournament.name,
            gameId: tournament.gameId,
            startsAt: tournament.startsAt,
            endsAt: tournament.endsAt,
            location: toDbLocation(tournament.location),
            ...(tournament.timezone ? { timezone: tournament.timezone } : {}),
            isPublic: tournament.visibility === "public",
            teamSizeMin: tournament.teamSize.min,
            teamSize: tournament.teamSize.max,
            maxSubs: tournament.maxSubs,
            capacity: tournament.capacity,
            description: tournament.description,
            rules: tournament.rules,
            ...(tournament.registration
              ? {
                  registrationMode: tournament.registration.mode.toUpperCase() as RegistrationMode,
                  registrationOpensAt: tournament.registration.opensAt,
                  registrationClosesAt: tournament.registration.closesAt,
                }
              : {}),
            ...(tournament.checkIn
              ? {
                  checkInOpensAt: tournament.checkIn.opensAt,
                  checkInClosesAt: tournament.checkIn.closesAt,
                  replacementGraceMinutes: tournament.checkIn.graceMinutes,
                }
              : {}),
            stages: {
              create: tournament.stages.map((stage, index) => ({
                order: index + 1,
                format: toDbFormat(stage.format),
                settings: stage.settings,
              })),
            },
          },
          include: tournamentInclude,
        });
        if (tournament.registration) {
          await copyRegistrationFields(db, tournament.registration.copyFieldsFrom, row.id);
        }
        const stored = toStoredTournament(row);
        await afterCreate(stored, db);
        return stored;
      });
    } catch (error) {
      if (isPrismaError(error, "P2003")) throw new TournamentGameNotFoundError();
      throw error;
    }
  }

  async listTemplates(): Promise<StoredTemplate[]> {
    const rows = await this.prisma.tournamentTemplate.findMany({
      include: templateInclude,
      orderBy: { name: "asc" },
    });
    return rows.map(toStoredTemplate);
  }

  async findTemplate(id: string): Promise<StoredTemplate | null> {
    const row = await this.prisma.tournamentTemplate.findUnique({
      where: { id },
      include: templateInclude,
    });
    return row ? toStoredTemplate(row) : null;
  }

  async createTemplate(template: NewTemplate): Promise<StoredTemplate> {
    try {
      const row = await this.prisma.tournamentTemplate.create({
        data: { name: template.name, gameId: template.gameId, config: template.config },
        include: templateInclude,
      });
      return toStoredTemplate(row);
    } catch (error) {
      if (isPrismaError(error, "P2002")) throw new TemplateNameTakenError();
      if (isPrismaError(error, "P2003")) throw new TournamentGameNotFoundError();
      throw error;
    }
  }

  async deleteTemplate(id: string): Promise<void> {
    try {
      await this.prisma.tournamentTemplate.delete({ where: { id } });
    } catch (error) {
      if (isPrismaError(error, "P2025")) throw new TemplateNotFoundError();
      throw error;
    }
  }
}
