/**
 * Fichiers de preuve d'un litige (#44). Contrôles, dans l'ordre :
 * 1. droits (capitaine d'un camp, litige ouvert) et nombre de fichiers du camp, AVANT de lire ;
 * 2. lecture en flux bornée (413 dès que la taille maximale est dépassée, sans tout charger) ;
 * 3. type déterminé par les octets (PNG, JPEG, WebP ; 415 pour tout le reste, quel que soit le
 *    nom ou le Content-Type annoncé), structure et dimensions vérifiées ;
 * 4. réécriture sans métadonnées (EXIF, GPS, XMP, commentaires), empreinte SHA-256 ;
 * 5. stockage sous une clé UUID aléatoire (le nom du client n'est ni utilisé ni conservé) ;
 * 6. ligne en base et journal d'audit dans une transaction ; en cas d'échec, le fichier stocké
 *    est supprimé (et sinon rattrapé par le nettoyage des orphelins).
 */
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { ForfeitsRepository } from "../forfeits/forfeits.repository";
import { DISPUTES_CONFIG, type DisputesConfig } from "./disputes.config";
import { conflict } from "./disputes.common";
import { DisputesService, type DisputeView } from "./disputes.service";
import { DisputesStore } from "./disputes.store";
import { EvidenceStorage, newStorageKey } from "./evidence/evidence-storage";
import { ImageRejectedError, sanitizeImage, type EvidenceMime } from "./evidence/image-format";
import { readLimited, TooLargeError } from "./evidence/limited-read";

/** Fichier reçu : flux et signal de troncature du lecteur multipart. */
export interface IncomingFile {
  stream: Readable;
  truncated: () => boolean;
}

export interface EvidenceFile {
  mime: EvidenceMime;
  size: number;
  sha256: string;
  stream: Readable;
}

const evidenceNotFound = () => new NotFoundException("Preuve introuvable.");

/** Vide le flux sans le garder : la réponse d'erreur part sans attendre un envoi abandonné. */
const discard = (file: IncomingFile | null) => {
  file?.stream.resume();
};

@Injectable()
export class EvidenceService {
  private readonly logger = new Logger("Evidence");

  constructor(
    private readonly repo: ForfeitsRepository,
    private readonly store: DisputesStore,
    private readonly disputes: DisputesService,
    private readonly storage: EvidenceStorage,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(DISPUTES_CONFIG) private readonly config: DisputesConfig,
  ) {}

  /** POST /disputes/:id/evidence (multipart, un seul fichier). */
  async upload(disputeId: string, file: IncomingFile | null, user: AuthUser): Promise<DisputeView> {
    // 1. Droits et quota, avant de lire quoi que ce soit
    try {
      await this.repo.transaction(async (tx) => {
        const ctx = await this.disputes.lockDispute(tx, disputeId);
        const teamId = await this.disputes.writerSide(ctx, user);
        this.assertQuota(await ctx.scope.evidence(disputeId), teamId);
      });
    } catch (error) {
      discard(file);
      throw error;
    }
    if (!file) {
      throw new HttpException(
        { statusCode: 400, message: "Ajoute un fichier (champ « file », envoi multipart)." },
        HttpStatus.BAD_REQUEST,
      );
    }

    // 2-4. Lecture bornée, type par les octets, nettoyage, empreinte
    let image;
    try {
      const raw = await readLimited(file.stream, this.config.maxBytes, file.truncated);
      image = sanitizeImage(raw, {
        maxDimension: this.config.maxDimension,
        maxPixels: this.config.maxPixels,
      });
    } catch (error) {
      discard(file);
      throw this.toHttp(error);
    }
    const sha256 = createHash("sha256").update(image.data).digest("hex");

    // 5. Stockage sous une clé aléatoire
    const key = newStorageKey();
    await this.storage.put(key, image.data);

    // 6. Ligne et audit ; le litige a pu se clore ou le quota se remplir pendant l'envoi
    try {
      return await this.repo.transaction(async (tx) => {
        const ctx = await this.disputes.lockDispute(tx, disputeId);
        const teamId = await this.disputes.writerSide(ctx, user);
        this.assertQuota(await ctx.scope.evidence(disputeId), teamId);
        const evidence = await ctx.scope.createEvidence({
          kind: "file",
          disputeId,
          teamId,
          uploadedById: user.id,
          storageKey: key,
          mime: image.mime,
          size: image.data.length,
          sha256,
          width: image.width,
          height: image.height,
          createdAt: this.clock.now(),
        });
        await this.audit.record(
          {
            actorId: user.id,
            action: "dispute.evidence.added",
            target: `dispute:${disputeId}`,
            after: {
              matchId: ctx.match.id,
              teamId,
              evidenceId: evidence.id,
              kind: "file",
              mime: image.mime,
              size: image.data.length,
              sha256,
            },
          },
          tx.db,
        );
        return this.disputes.view(ctx, teamId);
      });
    } catch (error) {
      await this.storage.delete(key).catch(() => this.logger.warn("Fichier de preuve orphelin."));
      throw error;
    }
  }

  /** DELETE /disputes/:id/evidence/:evidenceId : ma propre preuve, litige encore ouvert. */
  async remove(disputeId: string, evidenceId: string, user: AuthUser): Promise<DisputeView> {
    let storageKey: string | null = null;
    const view = await this.repo.transaction(async (tx) => {
      const ctx = await this.disputes.lockDispute(tx, disputeId);
      const teamId = await this.disputes.writerSide(ctx, user);
      const evidence = (await ctx.scope.evidence(disputeId)).find((e) => e.id === evidenceId);
      if (!evidence) throw evidenceNotFound();
      if (evidence.teamId !== teamId) {
        throw new HttpException(
          {
            statusCode: 403,
            code: "not_owner",
            message: "Seul le camp qui a ajouté cette preuve peut la retirer.",
          },
          HttpStatus.FORBIDDEN,
        );
      }
      await ctx.scope.deleteEvidence(evidenceId);
      storageKey = evidence.storageKey;
      await this.audit.record(
        {
          actorId: user.id,
          action: "dispute.evidence.removed",
          target: `dispute:${disputeId}`,
          after: {
            matchId: ctx.match.id,
            teamId,
            evidenceId,
            kind: evidence.kind,
            ...(evidence.sha256 ? { sha256: evidence.sha256 } : {}),
          },
        },
        tx.db,
      );
      return this.disputes.view(ctx, teamId);
    });
    // Après le COMMIT : un échec laisse un orphelin, supprimé par la tâche de nettoyage
    if (storageKey) {
      await this.storage.delete(storageKey).catch(() => this.logger.warn("Suppression différée."));
    }
    return view;
  }

  /** GET /disputes/:id/evidence/:evidenceId : flux, camps du litige et administrateurs. */
  async read(disputeId: string, evidenceId: string, user: AuthUser): Promise<EvidenceFile> {
    const evidence = await this.repo.transaction(async (tx) => {
      const ctx = await this.disputes.lockDispute(tx, disputeId);
      await this.disputes.readerSide(ctx, user);
      return (await ctx.scope.evidence(disputeId)).find((e) => e.id === evidenceId) ?? null;
    });
    if (!evidence || evidence.kind !== "file" || !evidence.storageKey) throw evidenceNotFound();
    const stream = await this.storage.get(evidence.storageKey);
    if (!stream) throw evidenceNotFound();
    return {
      mime: evidence.mime as EvidenceMime,
      size: evidence.size ?? 0,
      sha256: evidence.sha256 ?? "",
      stream,
    };
  }

  private assertQuota(existing: { teamId: string; kind: string }[], teamId: string): void {
    const files = existing.filter((e) => e.teamId === teamId && e.kind === "file").length;
    if (files >= this.config.maxFilesPerTeam) {
      throw conflict(
        "too_many_files",
        `Ton équipe a déjà ${this.config.maxFilesPerTeam} fichier(s) dans ce litige (maximum). ` +
          "Retire une preuve pour en ajouter une autre.",
      );
    }
  }

  private toHttp(error: unknown): unknown {
    if (error instanceof TooLargeError) {
      return new PayloadTooLargeException({
        statusCode: 413,
        code: "file_too_large",
        message: error.message,
      });
    }
    if (error instanceof ImageRejectedError) {
      if (error.code === "unsupported_type") {
        return new UnsupportedMediaTypeException({
          statusCode: 415,
          code: "unsupported_type",
          message: error.message,
        });
      }
      if (error.code === "dimensions") {
        return new PayloadTooLargeException({
          statusCode: 413,
          code: "image_too_large",
          message: error.message,
        });
      }
      return new HttpException(
        { statusCode: 400, code: "malformed_image", message: error.message },
        HttpStatus.BAD_REQUEST,
      );
    }
    return error;
  }
}
