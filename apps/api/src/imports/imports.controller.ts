/**
 * Routes de l'import de fichiers CSV/JSON (#47), réservées aux administrateurs. Le fichier est lu
 * en flux avec une taille maximale imposée PENDANT la lecture (413 sans tout charger), puis
 * analysé par des fonctions pures : rien n'est exécuté ni suivi, aucun appel réseau.
 */
import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser, ImportBatchView } from "@lislestart/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Readable } from "node:stream";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { readLimited, TooLargeError } from "../disputes/evidence/limited-read";
import {
  IMPORT_ERRORS,
  ImportBatchDto,
  ImportDecisionDto,
  ImportErrorDto,
  ImportUploadDto,
  PREVIEW_EXAMPLE,
} from "./dto/imports.dto";
import { IMPORTS_CONFIG, type ImportsConfig } from "./imports.config";
import {
  importDecisionSchema,
  importQuerySchema,
  type ImportDecision,
  type ImportQuery,
} from "./imports.schemas";
import { ImportsService } from "./imports.service";
import { TEMPLATE_FILES, TEMPLATES } from "./templates";

/** 10 envois ou validations par minute et par adresse. */
const WRITE_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

const ApiErrors = (...codes: number[]) =>
  applyDecorators(
    ...codes.map((status) =>
      ApiResponse({ status, type: ImportErrorDto, ...IMPORT_ERRORS[status]! }),
    ),
  );

const LIMITS =
  "Limites (configurables, docs/import.md) : 1 Mo, 2 000 lignes, 16 colonnes, 200 caractères " +
  "par valeur, JSON de profondeur 6 et 20 000 clés au plus ; 100 problèmes renvoyés (total donné).";

const UPLOAD = applyDecorators(
  HttpCode(201),
  Throttle(WRITE_THROTTLE),
  ApiConsumes("multipart/form-data", "text/csv"),
  ApiBody({ type: ImportUploadDto }),
  ApiResponse({
    status: 201,
    type: ImportBatchDto,
    description:
      "Aperçu créé (aucune donnée du tournoi écrite) : lignes valides et en erreur, " +
      "avertissements, effets. Valide-le avec POST /imports/{id}/commit avant expiresAt.",
    example: PREVIEW_EXAMPLE,
  }),
  ApiErrors(400, 401, 403, 404, 409, 413, 415, 429),
);

const fileTooLarge = (maxBytes: number) =>
  new HttpException(
    {
      statusCode: 413,
      code: "file_too_large",
      message: `Fichier trop volumineux (maximum ${Math.max(1, Math.floor(maxBytes / 1024 / 1024))} Mo).`,
    },
    413,
  );

@ApiTags("imports")
@ApiCookieAuth(SESSION_COOKIE)
@Controller()
export class ImportsController {
  constructor(
    private readonly imports: ImportsService,
    @Inject(IMPORTS_CONFIG) private readonly config: ImportsConfig,
  ) {}

  @Post("tournaments/:id/imports")
  @Roles("admin")
  @UPLOAD
  @ApiParam({ name: "id", description: "Tournoi interne (un tournoi start.gg → 409 imported)." })
  @ApiQuery({ name: "kind", enum: ["participants", "seeding", "results"] })
  @ApiQuery({
    name: "stageId",
    required: false,
    description: "Obligatoire pour seeding et results.",
  })
  @ApiQuery({
    name: "allowCorrections",
    required: false,
    enum: ["true", "false"],
    description: "results : une ligne sur un match déjà joué devient une correction (#49).",
  })
  @ApiOperation({
    summary: "Envoie un fichier et crée l'aperçu de l'import (participants, seeding, résultats)",
    description:
      "Multipart (champ « file ») ou corps brut text/csv. Le JSON s'envoie en multipart. " +
      "Analyse stricte, règles du tournoi et SIMULATION complète sans rien écrire ; un aperçu " +
      "précédent du même type pour ce tournoi est remplacé. " +
      LIMITS,
  })
  async preview(
    @Param("id") id: string,
    @Query(new ZodValidationPipe(importQuerySchema)) query: ImportQuery,
    @Req() request: FastifyRequest,
    @CurrentUser() user: AuthUser,
  ): Promise<ImportBatchView> {
    const file = await this.readUpload(request);
    return this.imports.preview(
      {
        tournamentId: id,
        kind: query.kind,
        stageId: query.stageId ?? null,
        allowCorrections: query.allowCorrections,
        file,
      },
      user,
    );
  }

  @Post("imports")
  @Roles("admin")
  @UPLOAD
  @ApiQuery({ name: "kind", enum: ["tournament"] })
  @ApiOperation({
    summary: "Envoie un fichier JSON qui crée un tournoi interne et ses participants (aperçu)",
    description:
      "JSON seulement, en multipart. Le tournoi est validé par les règles de création " +
      "(POST /tournaments) ; à la validation, il est créé interne et modifiable, avec ses " +
      "participants, dans une seule transaction. " +
      LIMITS,
  })
  async previewTournament(
    @Query(new ZodValidationPipe(importQuerySchema)) query: ImportQuery,
    @Req() request: FastifyRequest,
    @CurrentUser() user: AuthUser,
  ): Promise<ImportBatchView> {
    const file = await this.readUpload(request);
    return this.imports.preview(
      { tournamentId: null, kind: query.kind, stageId: null, allowCorrections: false, file },
      user,
    );
  }

  @Get("imports/:id")
  @Roles("admin")
  @ApiOperation({ summary: "Aperçu et état d'un import" })
  @ApiResponse({ status: 200, type: ImportBatchDto, example: PREVIEW_EXAMPLE })
  @ApiErrors(401, 403, 404, 429)
  get(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<ImportBatchView> {
    return this.imports.get(id, user);
  }

  @Post("imports/:id/commit")
  @HttpCode(200)
  @Roles("admin")
  @Throttle(WRITE_THROTTLE)
  @ApiBody({ type: ImportDecisionDto, required: false })
  @ApiOperation({
    summary: "Valide l'import : tout ou rien, une seule fois",
    description:
      "Une transaction : l'état du tournoi est revérifié (409 preview_stale s'il a changé depuis " +
      "l'aperçu), puis chaque ligne passe par le service de la saisie (#35), de la correction " +
      "(#49), du forfait (#45), du seeding (#43) ou de la création de tournoi. Une erreur à " +
      "mi-parcours n'écrit rien. Un second appel reçoit 409 already_committed.",
  })
  @ApiResponse({ status: 200, type: ImportBatchDto })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  commit(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(importDecisionSchema)) body: ImportDecision,
    @CurrentUser() user: AuthUser,
  ): Promise<ImportBatchView> {
    return this.imports.commit(id, body.confirmInvalidation, user);
  }

  @Delete("imports/:id")
  @HttpCode(204)
  @Roles("admin")
  @ApiOperation({
    summary: "Annule un aperçu avant validation (lignes effacées)",
  })
  @ApiResponse({ status: 204, description: "Aperçu annulé." })
  @ApiErrors(401, 403, 404, 409, 429)
  async cancel(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<void> {
    await this.imports.cancel(id, user);
  }

  @Post("imports/:id/revert")
  @HttpCode(200)
  @Roles("admin")
  @Throttle(WRITE_THROTTLE)
  @ApiBody({ type: ImportDecisionDto, required: false })
  @ApiOperation({
    summary: "Annule un import validé, quand c'est sûr",
    description:
      "participants : équipes importées supprimées tant qu'aucune phase n'est générée. " +
      "tournament : tournoi supprimé tant qu'il n'a ni phase générée, ni inscription, ni " +
      "pronostic. seeding : ordre précédent restauré tant que la phase n'est pas générée. " +
      "results : un événement de compensation par match (historique conservé), seulement si " +
      "aucun événement n'a suivi sur ces matchs ; confirmInvalidation si des résultats en aval " +
      "sont invalidés. Sinon 409 revert_unsafe avec la raison.",
  })
  @ApiResponse({ status: 200, type: ImportBatchDto })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  revert(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(importDecisionSchema)) body: ImportDecision,
    @CurrentUser() user: AuthUser,
  ): Promise<ImportBatchView> {
    return this.imports.revert(id, body.confirmInvalidation, user);
  }

  @Get("import-templates/:file")
  @Roles("admin")
  @ApiParam({ name: "file", enum: TEMPLATE_FILES })
  @ApiProduces("text/csv", "application/json")
  @ApiOperation({
    summary: "Fichier modèle d'un import (en-tête et lignes d'exemple fictives)",
  })
  @ApiResponse({ status: 200, description: "Le fichier modèle." })
  @ApiErrors(401, 403, 404, 429)
  template(@Param("file") file: string, @Res({ passthrough: true }) reply: FastifyReply): string {
    const template = Object.hasOwn(TEMPLATES, file) ? TEMPLATES[file] : undefined;
    if (!template) throw new NotFoundException("Modèle introuvable.");
    void reply.header("Content-Type", template.mime);
    void reply.header("Content-Disposition", `attachment; filename="${file}"`);
    void reply.header("X-Content-Type-Options", "nosniff");
    return template.body;
  }

  /**
   * Lit le fichier envoyé : multipart (champ « file », un seul fichier) ou corps brut text/csv.
   * Taille vérifiée AVANT (Content-Length) et PENDANT la lecture. Le nom, l'extension et le type
   * annoncés ne sont ni utilisés ni gardés.
   */
  private async readUpload(request: FastifyRequest): Promise<Buffer> {
    const max = this.config.limits.maxBytes;
    const declared = Number(request.headers["content-length"] ?? Number.NaN);
    try {
      if (request.isMultipart()) {
        // Marge pour l'enveloppe multipart (en-têtes de la partie, délimiteurs)
        if (Number.isFinite(declared) && declared > max + 16 * 1024) throw new TooLargeError(max);
        const part = await request.file({
          limits: {
            fileSize: max,
            files: 1,
            parts: 1,
            fields: 0,
            fieldNameSize: 32,
            headerPairs: 20,
          },
        });
        if (!part) {
          throw new HttpException(
            { statusCode: 400, code: "required", message: "Ajoute le fichier (champ « file »)." },
            400,
          );
        }
        if (part.fieldname !== "file") {
          part.file.resume();
          throw new HttpException(
            {
              statusCode: 400,
              code: "required",
              message: "Le fichier se met dans le champ « file ».",
            },
            400,
          );
        }
        return await readLimited(part.file, max, () => part.file.truncated);
      }
      const type = String(request.headers["content-type"] ?? "")
        .split(";")[0]!
        .trim()
        .toLowerCase();
      if (type === "text/csv") {
        if (Number.isFinite(declared) && declared > max) throw new TooLargeError(max);
        return await readLimited(request.body as Readable, max);
      }
    } catch (e) {
      if (e instanceof TooLargeError) throw fileTooLarge(max);
      if (e instanceof HttpException) throw e;
      throw new HttpException(
        {
          statusCode: 400,
          code: "invalid_value",
          message: "Envoi multipart illisible : un seul fichier, dans le champ « file ».",
        },
        400,
      );
    }
    throw new UnsupportedMediaTypeException({
      statusCode: 415,
      code: "unsupported_type",
      message: "Envoie le fichier en multipart/form-data (champ « file ») ou en text/csv.",
    });
  }
}
