import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/** Actions sensibles journalisées (cahier des charges : scores, litiges, Pick'em ; tournois). */
export const AUDIT_ACTIONS = [
  "tournament.created",
  "score.entered",
  /** Match lancé par un administrateur : les pronostics sont fermés à partir de ce début. */
  "match.started",
  "score.corrected",
  /** Résultat remis à zéro par le recalcul (correction en amont) ; son événement est conservé. */
  "result.invalidated",
  "dispute.decided",
  "pickem.created",
  "pickem.resolved",
  "pickem.cancelled",
  /** Import d'un événement depuis une source externe (#56) : comptes seulement, aucun pseudo. */
  "tournament.imported",
  /** Purge d'un tournoi importé (#56, conservation des données) : comptes seulement. */
  "tournament.purged",
  /** Pseudo d'un participant importé remplacé sur demande (#56) ; l'ancien nom n'est pas gardé. */
  "participant.anonymized",
  /** Synchronisation d'un tournoi importé (#57) : changements d'état seulement, pas chaque passe. */
  "sync.enabled",
  "sync.disabled",
  "sync.paused",
  "sync.resumed",
  "sync.token_rejected",
  "sync.finished",
  /** Mode de pronostic d'une phase changé par un administrateur (#53) : ancien et nouveau mode. */
  "stage.predictionMode.changed",
  /** Barème des pronostics d'une phase changé par un administrateur (#175) : ancien et nouveau. */
  "stage.predictionScoring.changed",
  /**
   * Inscriptions (#30) : décisions d'un administrateur et promotions automatiques (acteur null).
   * Identifiants et statuts seulement : jamais de pseudo, de réponse ni de motif.
   */
  "registration.accepted",
  "registration.rejected",
  /** Demande mise en liste d'attente par un administrateur (#175). */
  "registration.waitlisted",
  /** Demande refusée ou en liste d'attente remise à valider par un administrateur. */
  "registration.reopened",
  "registration.removed",
  "registration.promoted",
  "registration.settings.changed",
  "registration.fields.changed",
  /** Règle de qualification d'une phase enregistrée (#43) : places et comptes, aucun nom. */
  "stage.qualification.changed",
  /** Mode de seeding d'une phase changé (#43) : mode et nombre d'équipes, aucun nom. */
  "stage.seeding.changed",
  /** Matchs d'une phase générés ou regénérés depuis les qualifiés (#43) : comptes seulement. */
  "stage.generated",
  /**
   * Équipes (#31) : identifiants (équipe, tournoi, membre, invitation), rôle et statut seulement.
   * Jamais de jeton d'invitation ni son hachage, de pseudo, de nom d'équipe ni de réponse.
   */
  "team.created",
  "team.disbanded",
  "team.member.joined",
  "team.member.left",
  "team.member.removed",
  "team.member.roleChanged",
  "team.captain.transferred",
  "team.invitation.created",
  "team.invitation.revoked",
  /**
   * Check-in (#32) : identifiants, statuts, dates et comptes seulement, jamais de pseudo.
   * Acteur null pour le traitement automatique (absents, remplaçants promus).
   */
  "tournament.checkin.settings.changed",
  "tournament.checkin.processed",
  "registration.checkedIn",
  "registration.checkInCancelled",
  "registration.noShow",
  "registration.replaced",
  "registration.reinstated",
  /** Check-in d'une équipe importée par fichier (#47), par l'administrateur : identifiants. */
  "team.checkedIn",
  "team.checkInCancelled",
  /**
   * Forfaits, disqualifications et retards (#45) : identifiants (acteur, tournoi, phase, équipe,
   * match, événement), portée et politique seulement. Jamais de pseudo, de motif ni de note.
   */
  "match.forfeit",
  "team.disqualified",
  "team.reinstated",
  "match.late",
  /** Échange titulaire / remplaçant en cours de tournoi (#45) : identifiants et rôles seulement. */
  "team.members.swapped",
  /**
   * Déclarations de résultat et litiges (#44) : identifiants (acteur, tournoi, match, équipe,
   * déclaration, litige, preuve, événement), décision, type et empreinte d'un fichier. Jamais de
   * pseudo, de texte libre (déclaration écrite, note), de lien ni de nom de fichier.
   */
  "result.declared",
  "result.declaration.withdrawn",
  "result.declaration.superseded",
  "result.confirmed",
  "result.contested",
  "dispute.opened",
  "dispute.statement.added",
  "dispute.evidence.added",
  "dispute.evidence.removed",
  "dispute.resolved",
  "dispute.superseded",
  "dispute.evidence.expired",
  /**
   * Planification (#46) : identifiants (acteur, tournoi, phase, match, poste), horaires, durées,
   * décalage et comptes seulement. Jamais de pseudo, de nom d'équipe, de note ni de jeton.
   */
  "schedule.round.changed",
  "schedule.match.changed",
  "schedule.shifted",
  "station.created",
  "station.updated",
  "station.deleted",
  "match.called",
  "match.call.cancelled",
  /**
   * Import de fichiers (#47) : identifiants (acteur, tournoi, phase, lot), type, format, comptes,
   * taille et empreinte SHA-256 du fichier. Jamais de contenu du fichier, de nom ni de pseudo.
   */
  "import.previewed",
  "import.committed",
  "import.cancelled",
  "import.expired",
  "import.reverted",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntryInput {
  /** null : action automatique (résolution de Pick'em, synchronisation start.gg). */
  actorId: string | null;
  action: AuditAction;
  /** Ressource visée, sous la forme « type:id » (ex. « match:clx… »). */
  target: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
}

export interface AuditEntry {
  id: string;
  /** Null pour une action automatique (résolution de Pick'em, synchro start.gg). */
  actorId: string | null;
  action: string;
  target: string;
  before: Prisma.JsonValue;
  after: Prisma.JsonValue;
  createdAt: Date;
}

export interface AuditQuery {
  target?: string;
  action?: AuditAction;
  /** Identifiant de la dernière entrée de la page précédente. */
  cursor?: string;
  limit: number;
}

/**
 * Journal en ajout seul : ce service n'expose ni modification ni suppression.
 * Passer `db` (le client d'une transaction) pour écrire l'entrée avec l'action qu'elle décrit :
 * pas d'action sans trace, pas de trace sans action.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    entry: AuditEntryInput,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<AuditEntry> {
    return db.auditLog.create({
      data: {
        actorId: entry.actorId,
        action: entry.action,
        target: entry.target,
        before: entry.before ?? Prisma.DbNull,
        after: entry.after ?? Prisma.DbNull,
      },
    });
  }

  /** Entrées les plus récentes d'abord, paginées par curseur. */
  async list({ target, action, cursor, limit }: AuditQuery): Promise<AuditEntry[]> {
    return this.prisma.auditLog.findMany({
      where: { target, action },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
  }
}
