import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import type { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { toZodFieldErrors } from "../common/zod-validation.pipe";
import { GamesService } from "../games/games.service";
import {
  InvalidTemplateConfigError,
  TemplateNameTakenError,
  TemplateNotFoundError,
  TournamentGameNotFoundError,
  TournamentsRepository,
  type NewTemplate,
  type RegistrationCopy,
  type TournamentCheckIn,
  type StoredTemplate,
  type StoredTournament,
} from "./tournaments.repository";
import {
  tournamentSettingsSchema,
  type CreateTemplateInput,
  type CreateTournamentInput,
  type NewEditionInput,
  type SaveAsTemplateInput,
  type TournamentSettings,
} from "./tournaments.schemas";
import { withoutQualificationSettings } from "../qualification/stage-settings";

const tournamentNotFound = () => new NotFoundException("Tournoi introuvable.");
const templateNotFound = () => new NotFoundException("Modèle introuvable.");
const gameNotFound = () => new NotFoundException("Jeu introuvable.");

/** D'où vient un tournoi créé : noté dans le journal d'audit. */
type Origin =
  | { from: "scratch" }
  | { from: "duplicate"; tournamentId: string }
  | { from: "template"; templateId: string }
  | { from: "import"; importBatchId: string };

/**
 * Réglages réutilisables d'un tournoi existant (tout sauf le nom, le jeu et les dates),
 * revalidés avec les règles d'un tournoi interne : un tournoi importé est repris comme un
 * tournoi natif, à condition que ses réglages les respectent.
 */
function settingsOf(tournament: StoredTournament): TournamentSettings {
  const result = tournamentSettingsSchema.safeParse({
    location: tournament.location,
    ...(tournament.timezone ? { timezone: tournament.timezone } : {}),
    visibility: tournament.visibility,
    participantMode: tournament.participantMode,
    teamSize: tournament.teamSize,
    maxSubs: tournament.maxSubs,
    capacity: tournament.capacity,
    description: tournament.description,
    rules: tournament.rules,
    // Les réglages de qualification et de seeding (#43) visent les phases et les équipes du
    // tournoi d'origine : ils ne sont jamais recopiés.
    stages: tournament.stages.map(({ format, settings }) => ({
      format,
      settings: withoutQualificationSettings(settings),
    })),
  });
  if (result.success) return result.data;
  throw new ConflictException({
    statusCode: 409,
    message:
      "Les réglages de ce tournoi ne respectent pas les règles d'un tournoi interne : " +
      "crée le tournoi de zéro ou corrige les champs indiqués.",
    errors: toZodFieldErrors(result.error),
  });
}

/**
 * Inscriptions d'une nouvelle édition (#30) : même mode, fenêtre décalée d'autant que le début du
 * tournoi, mêmes champs actifs ; jamais les inscriptions ni les réponses. Un tournoi importé est
 * toujours fermé aux inscriptions : sa copie l'est aussi.
 */
function registrationCopyOf(source: StoredTournament, startsAt: Date): RegistrationCopy | null {
  if (!source.registration) return null;
  const shift = startsAt.getTime() - source.startsAt.getTime();
  const moved = (date: Date | null) => (date ? new Date(date.getTime() + shift) : null);
  const internal = source.source === "internal" && !source.readOnly;
  return {
    mode: internal ? source.registration.mode : "closed",
    opensAt: moved(source.registration.opensAt),
    closesAt: moved(source.registration.closesAt),
    copyFieldsFrom: source.id,
  };
}

/** Plage de check-in d'une nouvelle édition (#32) : décalée d'autant que le début du tournoi. */
function checkInCopyOf(source: StoredTournament, startsAt: Date): TournamentCheckIn | null {
  if (!source.checkIn || source.source !== "internal" || source.readOnly) return null;
  const shift = startsAt.getTime() - source.startsAt.getTime();
  return {
    opensAt: new Date(source.checkIn.opensAt.getTime() + shift),
    closesAt: new Date(source.checkIn.closesAt.getTime() + shift),
    graceMinutes: source.checkIn.graceMinutes,
  };
}

/** Création de tournois : à partir de zéro, d'un tournoi existant (interne ou importé) ou d'un modèle. */
@Injectable()
export class TournamentsService {
  constructor(
    private readonly tournaments: TournamentsRepository,
    private readonly games: GamesService,
    private readonly audit: AuditService,
  ) {}

  async create(input: CreateTournamentInput, actor: AuthUser): Promise<StoredTournament> {
    await this.games.get(input.gameId); // 404 si le jeu n'existe pas
    return this.insert(input, actor, { from: "scratch" });
  }

  /** Nouvelle édition : mêmes réglages et étapes, sans inscrits ni matchs ; toujours interne. */
  async duplicate(
    id: string,
    edition: NewEditionInput,
    actor: AuthUser,
  ): Promise<StoredTournament> {
    const source = await this.findTournament(id);
    const registration = registrationCopyOf(source, edition.startsAt);
    const checkIn = checkInCopyOf(source, edition.startsAt);
    return this.insert(
      {
        ...settingsOf(source),
        ...edition,
        gameId: source.game.id,
        ...(registration ? { registration } : {}),
        ...(checkIn ? { checkIn } : {}),
      },
      actor,
      { from: "duplicate", tournamentId: id },
    );
  }

  async saveAsTemplate(id: string, { name }: SaveAsTemplateInput): Promise<StoredTemplate> {
    const source = await this.findTournament(id);
    return this.insertTemplate({ name, gameId: source.game.id, config: settingsOf(source) });
  }

  listTemplates(): Promise<StoredTemplate[]> {
    return this.readTemplate(() => this.tournaments.listTemplates());
  }

  async getTemplate(id: string): Promise<StoredTemplate> {
    const template = await this.readTemplate(() => this.tournaments.findTemplate(id));
    if (!template) throw templateNotFound();
    return template;
  }

  async createTemplate({ name, gameId, ...config }: CreateTemplateInput): Promise<StoredTemplate> {
    await this.games.get(gameId);
    return this.insertTemplate({ name, gameId, config });
  }

  async deleteTemplate(id: string): Promise<void> {
    try {
      await this.tournaments.deleteTemplate(id);
    } catch (error) {
      if (error instanceof TemplateNotFoundError) throw templateNotFound();
      throw error;
    }
  }

  async createFromTemplate(
    id: string,
    edition: NewEditionInput,
    actor: AuthUser,
  ): Promise<StoredTournament> {
    const template = await this.getTemplate(id);
    return this.insert({ ...template.config, ...edition, gameId: template.game.id }, actor, {
      from: "template",
      templateId: id,
    });
  }

  private async findTournament(id: string): Promise<StoredTournament> {
    const tournament = await this.tournaments.findById(id);
    if (!tournament) throw tournamentNotFound();
    return tournament;
  }

  /**
   * Création depuis un fichier importé (#47), dans la transaction de l'import (`db`) : mêmes
   * règles et même entrée d'audit qu'une création, origine « import » et identifiant du lot.
   */
  async createFromImport(
    db: Prisma.TransactionClient,
    input: CreateTournamentInput,
    actor: Pick<AuthUser, "id">,
    importBatchId: string,
  ): Promise<StoredTournament> {
    await this.games.get(input.gameId); // 404 si le jeu n'existe pas
    return this.insert(input, actor, { from: "import", importBatchId }, db);
  }

  /** Crée le tournoi et son entrée d'audit dans la même transaction. */
  private async insert(
    input: CreateTournamentInput & { registration?: RegistrationCopy; checkIn?: TournamentCheckIn },
    actor: Pick<AuthUser, "id">,
    origin: Origin,
    db?: Prisma.TransactionClient,
  ): Promise<StoredTournament> {
    try {
      return await this.tournaments.create(
        input,
        (tournament, tx) =>
          this.audit.record(
            {
              actorId: actor.id,
              action: "tournament.created",
              target: `tournament:${tournament.id}`,
              after: {
                ...origin,
                name: tournament.name,
                gameId: tournament.game.id,
                startsAt: tournament.startsAt.toISOString(),
                endsAt: tournament.endsAt.toISOString(),
                stages: tournament.stages.map((stage) => stage.format),
              },
            },
            tx,
          ),
        db,
      );
    } catch (error) {
      if (error instanceof TournamentGameNotFoundError) throw gameNotFound();
      throw error;
    }
  }

  private async insertTemplate(template: NewTemplate): Promise<StoredTemplate> {
    try {
      return await this.tournaments.createTemplate(template);
    } catch (error) {
      if (error instanceof TemplateNameTakenError) {
        throw new ConflictException(`Un modèle s'appelle déjà « ${template.name} ».`);
      }
      if (error instanceof TournamentGameNotFoundError) throw gameNotFound();
      throw error;
    }
  }

  private async readTemplate<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof InvalidTemplateConfigError) {
        // Ne devrait pas arriver : l'API valide avant d'écrire. Message neutre, détail dans les logs.
        throw new InternalServerErrorException("Un modèle enregistré est illisible.", {
          cause: error,
        });
      }
      throw error;
    }
  }
}
