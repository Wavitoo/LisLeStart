import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CurrentUser, Roles, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DISPUTES_CONFIG, type DisputesConfig } from "./disputes.config";
import {
  DisputeDto,
  DisputeQueueItemDto,
  EvidenceLinkInputDto,
  EvidenceUploadDto,
  PendingConfirmationDto,
  ResolveDisputeDto,
  StatementDto,
} from "./dto/disputes.dto";
import {
  disputeListQuerySchema,
  linkSchema,
  resolveSchema,
  statementSchema,
  type DisputeListQuery,
  type LinkInput,
  type ResolveInput,
  type StatementInput,
} from "./disputes.schemas";
import {
  DisputesService,
  type DisputeQueueItem,
  type DisputeView,
  type PendingConfirmation,
} from "./disputes.service";
import { EvidenceService, type IncomingFile } from "./evidence.service";
import { ApiErrors } from "./openapi";

const ADD_THROTTLE = { default: { limit: 10, ttl: 60_000 } };
const RESOLVE_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const DISPUTE_EXAMPLE = {
  id: "clxdispute1",
  matchId: "clxmatch1",
  stageId: "clxstage1",
  tournamentId: "clxtournament1",
  status: "open",
  trigger: "conflict",
  openedAt: "2026-12-17T18:45:00.000Z",
  differences: [{ field: "games.1.scores", values: { clxteam1: "13-11", clxteam2: "11-13" } }],
  teamIds: ["clxteam1", "clxteam2"],
  myTeamId: "clxteam1",
  declarations: [],
  statements: [
    {
      id: "clxstatement1",
      teamId: "clxteam1",
      text: "Score de fin visible sur la capture.",
      createdAt: "2026-12-17T18:46:00.000Z",
    },
  ],
  evidence: [
    {
      id: "clxevidence1",
      teamId: "clxteam1",
      kind: "file",
      mime: "image/png",
      size: 48213,
      sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      width: 1280,
      height: 720,
      url: null,
      createdAt: "2026-12-17T18:47:00.000Z",
      expiresAt: null,
    },
  ],
  decision: null,
  decidedTeamId: null,
  resolvedAt: null,
  resolutionNote: null,
  resultEventId: null,
};

/** Litiges : déclarations écrites, preuves, lecture et décision de l'administrateur (#44). */
@ApiTags("litiges")
@ApiCookieAuth(SESSION_COOKIE)
@Controller("disputes")
export class DisputesController {
  constructor(
    private readonly disputes: DisputesService,
    private readonly evidence: EvidenceService,
    @Inject(DISPUTES_CONFIG) private readonly config: DisputesConfig,
  ) {}

  @Get(":id")
  @ApiOperation({
    summary: "Détail d'un litige (camps du litige et administrateurs)",
    description:
      "Déclarations, différences, déclarations écrites, preuves (métadonnées ; le fichier se lit " +
      "sur GET /disputes/{id}/evidence/{evidenceId}). Jamais public : 404 pour un étranger.",
  })
  @ApiResponse({ status: 200, type: DisputeDto, example: DISPUTE_EXAMPLE })
  @ApiErrors(401, 404, 409)
  get(@Param("id") id: string, @CurrentUser() user: AuthUser): Promise<DisputeView> {
    return this.disputes.get(id, user);
  }

  @Post(":id/statements")
  @HttpCode(201)
  @Throttle(ADD_THROTTLE)
  @ApiOperation({
    summary: "Ajoute la déclaration écrite de mon camp",
    description:
      "Capitaine d'un camp, litige ouvert, une seule par camp (409 statement_exists). Texte brut, " +
      "2 000 caractères, caractères de contrôle et invisibles retirés.",
  })
  @ApiBody({ type: StatementDto })
  @ApiResponse({ status: 201, type: DisputeDto, example: DISPUTE_EXAMPLE })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  addStatement(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(statementSchema)) body: StatementInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DisputeView> {
    return this.disputes.addStatement(id, body, user);
  }

  @Post(":id/evidence")
  @HttpCode(201)
  @Throttle(ADD_THROTTLE)
  @ApiConsumes("multipart/form-data")
  @ApiOperation({
    summary: "Envoie une image de preuve (multipart, champ « file »)",
    description:
      "Capitaine d'un camp, litige ouvert. Un seul fichier par requête (2 parties multipart au " +
      "plus) ; PNG, JPEG ou WebP déterminé par les octets (415 sinon : SVG, HTML, PDF, exécutable, " +
      "archive…) ; 5 Mo maximum, coupé pendant la lecture (413) ; 8 192 pixels de côté ; 5 " +
      "fichiers par camp (409 too_many_files). Le nom du fichier n'est jamais utilisé ni gardé : " +
      "clé de stockage UUID aléatoire, empreinte SHA-256 enregistrée, métadonnées EXIF (position " +
      "GPS, appareil), XMP et commentaires retirés avant le stockage. 10 envois par minute.",
  })
  @ApiBody({ type: EvidenceUploadDto })
  @ApiResponse({ status: 201, type: DisputeDto, example: DISPUTE_EXAMPLE })
  @ApiErrors(400, 401, 403, 404, 409, 413, 415, 429)
  async upload(
    @Param("id") id: string,
    @Req() request: FastifyRequest,
    @CurrentUser() user: AuthUser,
  ): Promise<DisputeView> {
    if (!request.isMultipart()) {
      throw new UnsupportedMediaTypeException({
        statusCode: 415,
        code: "multipart_required",
        message: "Envoie le fichier en multipart/form-data, dans le champ « file ».",
      });
    }
    let file: IncomingFile | null = null;
    try {
      const part = await request.file({
        limits: {
          fileSize: this.config.maxBytes,
          files: 1,
          parts: 2,
          fields: 1,
          fieldSize: 256,
          fieldNameSize: 32,
          headerPairs: 20,
        },
      });
      if (part && part.fieldname !== "file") {
        part.file.resume();
        throw new HttpException(
          { statusCode: 400, message: "Le fichier se met dans le champ « file »." },
          400,
        );
      }
      // Seuls le flux et la troncature sont gardés : ni nom, ni type annoncé, ni encodage
      if (part) file = { stream: part.file, truncated: () => part.file.truncated };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        { statusCode: 413, code: "multipart_limit", message: "Envoi refusé : un seul fichier." },
        413,
      );
    }
    return this.evidence.upload(id, file, user);
  }

  @Post(":id/evidence-links")
  @HttpCode(201)
  @Throttle(ADD_THROTTLE)
  @ApiOperation({
    summary: "Ajoute un lien de preuve (https)",
    description:
      "Capitaine d'un camp, litige ouvert, 3 liens par camp. Le serveur ne suit ni ne récupère " +
      "jamais le lien : il est stocké et affiché comme texte. http, identifiants dans l'adresse " +
      "et caractères de contrôle refusés.",
  })
  @ApiBody({ type: EvidenceLinkInputDto })
  @ApiResponse({ status: 201, type: DisputeDto, example: DISPUTE_EXAMPLE })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  addLink(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(linkSchema)) body: LinkInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DisputeView> {
    return this.disputes.addLink(id, body, user);
  }

  @Get(":id/evidence/:evidenceId")
  @ApiProduces("image/png", "image/jpeg", "image/webp")
  @ApiOperation({
    summary: "Télécharge une image de preuve (camps du litige et administrateurs)",
    description:
      "Flux du fichier stocké, jamais d'URL directe vers le stockage. En-têtes : Content-Type " +
      "détecté par les octets, X-Content-Type-Options: nosniff, Content-Disposition: attachment, " +
      "Cache-Control: private, no-store, Content-Security-Policy: default-src 'none'; sandbox. " +
      "404 pour un utilisateur étranger au litige.",
  })
  @ApiResponse({
    status: 200,
    description: "Image (PNG, JPEG ou WebP).",
    content: { "image/png": { schema: { type: "string", format: "binary" } } },
  })
  @ApiErrors(401, 404, 409)
  async read(
    @Param("id") id: string,
    @Param("evidenceId") evidenceId: string,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const file = await this.evidence.read(id, evidenceId, user);
    reply.header("Content-Type", file.mime);
    reply.header("Content-Length", String(file.size));
    reply.header(
      "Content-Disposition",
      `attachment; filename="preuve-${evidenceId.replace(/[^A-Za-z0-9_-]/g, "")}.${EXTENSIONS[file.mime]}"`,
    );
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "private, no-store");
    reply.header("Content-Security-Policy", "default-src 'none'; sandbox");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
    return new StreamableFile(file.stream);
  }

  @Delete(":id/evidence/:evidenceId")
  @HttpCode(200)
  @Throttle(ADD_THROTTLE)
  @ApiOperation({
    summary: "Retire une preuve de mon camp",
    description: "Litige encore ouvert ; fichier et ligne supprimés.",
  })
  @ApiResponse({ status: 200, type: DisputeDto, example: DISPUTE_EXAMPLE })
  @ApiErrors(401, 403, 404, 409, 429)
  remove(
    @Param("id") id: string,
    @Param("evidenceId") evidenceId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DisputeView> {
    return this.evidence.remove(id, evidenceId, user);
  }

  @Post(":id/resolve")
  @HttpCode(200)
  @Roles("admin")
  @Throttle(RESOLVE_THROTTLE)
  @ApiOperation({
    summary: "Tranche un litige (administrateur)",
    description:
      "Note obligatoire. ACCEPT_DECLARATION et SET_RESULT : résultat enregistré par le chemin de " +
      "POST /matches/{id}/result (ResultEvent ENTERED avec la référence du litige) ; FORFEIT : " +
      "chemin de POST /matches/{id}/forfeit ; REPLAY : déclarations archivées, le match se " +
      "redéclare. Une seule transaction avec la clôture du litige, le recalcul de l'étape et des " +
      "points, et l'entrée « dispute.resolved » du journal (sans la note). Litige déjà clos : " +
      "409, sauf la même décision rejouée (alreadyApplied).",
  })
  @ApiBody({
    type: ResolveDisputeDto,
    examples: {
      accepter: {
        summary: "Retenir la déclaration d'un camp",
        value: { decision: "ACCEPT_DECLARATION", teamId: "clxteam1", note: "Capture vérifiée." },
      },
      saisir: {
        summary: "Saisir le résultat",
        value: {
          decision: "SET_RESULT",
          games: [{ scores: [13, 11], stats: {} }],
          note: "Résultat lu sur la rediffusion.",
        },
      },
      forfait: {
        summary: "Forfait d'un camp",
        value: { decision: "FORFEIT", forfeitingTeamId: "clxteam2", note: "Absent au rappel." },
      },
      rejouer: {
        summary: "Faire rejouer",
        value: { decision: "REPLAY", note: "Coupure du serveur de jeu." },
      },
    },
  })
  @ApiResponse({
    status: 200,
    type: DisputeDto,
    example: {
      ...DISPUTE_EXAMPLE,
      status: "resolved",
      decision: "ACCEPT_DECLARATION",
      decidedTeamId: "clxteam1",
      resolvedAt: "2026-12-17T19:00:00.000Z",
      resolutionNote: "Capture vérifiée.",
      resultEventId: "clxevent12",
    },
  })
  @ApiErrors(400, 401, 403, 404, 409, 429)
  resolve(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(resolveSchema)) body: ResolveInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DisputeView> {
    return this.disputes.resolve(id, body, user);
  }
}

/** Files de l'administrateur : litiges et matchs en attente de confirmation (#44). */
@ApiTags("litiges")
@ApiCookieAuth(SESSION_COOKIE)
@Roles("admin")
@Controller("tournaments")
export class TournamentDisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Get(":id/disputes")
  @ApiOperation({
    summary: "File des litiges d'un tournoi (administrateur)",
    description:
      "Du plus ancien au plus récent ; filtre facultatif status=open|resolved|superseded.",
  })
  @ApiQuery({ name: "status", required: false, enum: ["open", "resolved", "superseded"] })
  @ApiResponse({
    status: 200,
    type: [DisputeQueueItemDto],
    example: [
      {
        id: "clxdispute1",
        matchId: "clxmatch1",
        stageId: "clxstage1",
        status: "open",
        trigger: "conflict",
        openedAt: "2026-12-17T18:45:00.000Z",
        ageSeconds: 900,
        differenceCount: 1,
        decision: null,
        resolvedAt: null,
      },
    ],
  })
  @ApiErrors(400, 401, 403, 404)
  queue(
    @Param("id") id: string,
    @Query(new ZodValidationPipe(disputeListQuerySchema)) query: DisputeListQuery,
  ): Promise<DisputeQueueItem[]> {
    return this.disputes.queue(id, query.status ?? null);
  }

  @Get(":id/result-declarations/pending")
  @ApiOperation({
    summary: "Matchs en attente de confirmation (administrateur)",
    description:
      "Matchs où au moins un camp a déclaré sans que l'autre ait confirmé, ni litige ouvert, avec " +
      "l'attente en secondes. Aucune confirmation tacite : l'administrateur relance les camps ou " +
      "saisit le résultat lui-même (POST /matches/{id}/result, qui clôt les déclarations).",
  })
  @ApiResponse({
    status: 200,
    type: [PendingConfirmationDto],
    example: [
      {
        matchId: "clxmatch2",
        stageId: "clxstage1",
        declaredTeamIds: ["clxteam3"],
        waitingTeamIds: ["clxteam4"],
        since: "2026-12-17T18:50:00.000Z",
        waitingSeconds: 420,
      },
    ],
  })
  @ApiErrors(401, 403, 404)
  pending(@Param("id") id: string): Promise<PendingConfirmation[]> {
    return this.disputes.pending(id);
  }
}
