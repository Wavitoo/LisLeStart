import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { AuditService, type AuditAction } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { toZodFieldErrors } from "../common/zod-validation.pipe";
import { CHECK_IN_LIMITS } from "../check-in/check-in.limits";
import { promotionRule } from "../check-in/check-in.rules";
import {
  buildAnswersSchema,
  planFieldsReplacement,
  type Answers,
  type FieldDefinition,
  type FieldsBody,
  type StoredField,
} from "./registration-fields";
import {
  RegistrationExistsError,
  RegistrationsRepository,
  type RegistrationTournament,
  type RegistrationPatch,
  type RegistrationsTransaction,
  type RegistrationWithName,
  type StoredRegistration,
} from "./registrations.repository";
import {
  checkWindow,
  freePlaces,
  registrationState,
  type RegistrationState,
} from "./registrations.rules";
import type {
  AnswersBody,
  ListQuery,
  RegistrationModeName,
  RegistrationSettingsInput,
  RegistrationStatusName,
} from "./registrations.schemas";

// --- Vues renvoyées par l'API ---------------------------------------------------------------

/** Synthèse publique : des nombres, aucun nom. */
export interface RegistrationSummaryView {
  tournamentId: string;
  mode: RegistrationModeName;
  opensAt: Date | null;
  closesAt: Date | null;
  participantMode: "solo" | "team";
  state: RegistrationState;
  capacity: number;
  accepted: number;
  available: number;
  waitlisted: number;
  pending: number;
}

/** Mon inscription : visible de son auteur seulement (et de l'administrateur). */
export interface MyRegistrationView {
  id: string;
  tournamentId: string;
  status: RegistrationStatusName;
  answers: Answers;
  /** Rang dans la liste d'attente (1 = la prochaine place libérée) ; null hors attente. */
  waitlistPosition: number | null;
  reason: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminRegistrationView extends Omit<MyRegistrationView, "waitlistPosition"> {
  userId: string;
  displayName: string;
  teamId: string | null;
  waitlistedAt: Date | null;
  decidedById: string | null;
}

export interface RegistrationPageView {
  items: AdminRegistrationView[];
  /** À passer en `cursor` pour la page suivante ; null à la dernière page. */
  nextCursor: string | null;
}

export interface FieldView extends FieldDefinition {
  order: number;
}

export interface AcceptedListView {
  tournamentId: string;
  participants: Array<{ displayName: string }>;
}

/** Résultat d'une demande d'inscription : `created` false si elle existait déjà (idempotence). */
export interface RegisterResult {
  created: boolean;
  registration: MyRegistrationView;
}

// --- Erreurs --------------------------------------------------------------------------------

export type RegistrationConflictCode =
  | "imported"
  | "team_tournament"
  | "frozen"
  | "closed"
  | "not_yet_open"
  | "ended"
  | "rejected"
  | "cancelled"
  | "not_active"
  | "invite_only"
  | "capacity_below_accepted"
  | "capacity_below_qualifiers"
  | "fields_locked"
  | "no_show"
  | "not_pending"
  | "not_reopenable"
  | "places_available"
  | "full";

const conflict = (code: RegistrationConflictCode, message: string, errors?: FieldError[]) =>
  new ConflictException({ statusCode: 409, code, message, ...(errors ? { errors } : {}) });

export const tournamentNotFound = () => new NotFoundException("Tournoi introuvable.");
const registrationNotFound = () => new NotFoundException("Inscription introuvable.");
const notRegistered = () => new NotFoundException("Tu n'es pas inscrit à ce tournoi.");

export const imported = () =>
  conflict(
    "imported",
    "Ce tournoi est importé d'une source externe (lecture seule) : on ne s'y inscrit pas ici.",
  );

export const frozen = () =>
  conflict(
    "frozen",
    "Les matchs de ce tournoi sont générés : les inscriptions sont figées. Pour te retirer, " +
      "déclare un forfait auprès de l'organisation (issue #45).",
  );

export const windowConflict: Record<"closed" | "not_yet_open" | "ended", () => ConflictException> =
  {
    closed: () => conflict("closed", "Les inscriptions à ce tournoi sont fermées."),
    not_yet_open: () => conflict("not_yet_open", "Les inscriptions ne sont pas encore ouvertes."),
    ended: () => conflict("ended", "Les inscriptions sont terminées."),
  };

const ACTIVE: readonly RegistrationStatusName[] = ["pending", "accepted", "waitlisted"];

/** Absent au check-in (#32) : ni réinscription, ni nouvelle équipe ; l'administrateur peut le remettre. */
export const noShow = () =>
  conflict(
    "no_show",
    "Tu as été déclaré absent au check-in de ce tournoi : ta place est passée à la liste " +
      "d'attente. Seul un administrateur peut te remettre, s'il reste une place.",
  );

export const isImported = (t: RegistrationTournament) => t.source !== "internal" || t.readOnly;
const target = (tournamentId: string) => `tournament:${tournamentId}`;

function toFieldView(field: StoredField): FieldView {
  return {
    key: field.key,
    label: field.label,
    helpText: field.helpText,
    type: field.type,
    required: field.required,
    choices: field.choices,
    min: field.min,
    max: field.max,
    order: field.order,
  };
}

function toAdminView(row: RegistrationWithName): AdminRegistrationView {
  return {
    id: row.id,
    tournamentId: row.tournamentId,
    userId: row.userId,
    displayName: row.displayName,
    teamId: row.teamId,
    status: row.status,
    answers: row.answers,
    waitlistedAt: row.waitlistedAt,
    reason: row.reason,
    decidedAt: row.decidedAt,
    decidedById: row.decidedById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Inscriptions à un tournoi interne en solo (#30). Toute écriture verrouille d'abord le tournoi
 * (SELECT … FOR UPDATE) : deux demandes pour la dernière place passent l'une après l'autre, la
 * seconde voit la place prise. Promotions, équipe solo et journal d'audit sont écrits dans la
 * même transaction que l'action qui les déclenche : tout ou rien.
 */
@Injectable()
export class RegistrationsService {
  constructor(
    private readonly registrations: RegistrationsRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  // --- Lectures -----------------------------------------------------------------------------

  summary(tournamentId: string): Promise<RegistrationSummaryView> {
    return this.registrations.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      return this.summaryOf(tx, t);
    });
  }

  fields(tournamentId: string): Promise<FieldView[]> {
    return this.registrations.transaction(async (tx) => {
      if (!(await tx.findTournament(tournamentId))) throw tournamentNotFound();
      return (await tx.fields(tournamentId, false)).map(toFieldView);
    });
  }

  mine(tournamentId: string, user: AuthUser): Promise<MyRegistrationView> {
    return this.registrations.transaction(async (tx) => {
      if (!(await tx.findTournament(tournamentId))) throw tournamentNotFound();
      const registration = await tx.findByUser(tournamentId, user.id);
      if (!registration) throw notRegistered();
      return this.myView(tx, registration);
    });
  }

  list(tournamentId: string, query: ListQuery): Promise<RegistrationPageView> {
    return this.registrations.transaction(async (tx) => {
      if (!(await tx.findTournament(tournamentId))) throw tournamentNotFound();
      const rows = await tx.list(tournamentId, query);
      const last = rows.at(-1);
      return {
        items: rows.map(toAdminView),
        nextCursor: rows.length === query.limit && last ? last.id : null,
      };
    });
  }

  /** Liste publique : pseudos des acceptés, seulement pour un tournoi public (404 sinon). */
  accepted(tournamentId: string): Promise<AcceptedListView> {
    return this.registrations.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t || !t.isPublic) throw tournamentNotFound();
      const names = await tx.acceptedNames(tournamentId);
      return { tournamentId, participants: names.map((displayName) => ({ displayName })) };
    });
  }

  // --- Administration -----------------------------------------------------------------------

  async updateSettings(
    tournamentId: string,
    input: RegistrationSettingsInput,
    actor: AuthUser,
  ): Promise<RegistrationSummaryView> {
    return this.registrations.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      if (await tx.isGenerated(tournamentId)) throw frozen();

      if (input.closesAt && input.closesAt > t.startsAt) {
        throw new BadRequestException({
          statusCode: 400,
          message: "Certains champs sont invalides.",
          errors: [
            {
              field: "closesAt",
              message: `Les inscriptions ferment au plus tard au début du tournoi (${t.startsAt.toISOString()}).`,
            },
          ],
        });
      }
      if (input.mode === "open" && !t.isPublic) {
        throw conflict(
          "invite_only",
          "Tournoi sur invitation : choisis le mode « validation » pour décider de chaque inscription.",
        );
      }
      const capacity = input.capacity ?? t.capacity;
      const counts = await tx.counts(tournamentId);
      if (capacity < counts.accepted) {
        throw conflict(
          "capacity_below_accepted",
          `${counts.accepted} personnes sont déjà acceptées : le nombre de places ne peut pas ` +
            `descendre en dessous (personne n'est retiré automatiquement).`,
        );
      }
      if (t.firstStageQualifiers !== null && capacity <= t.firstStageQualifiers) {
        throw conflict(
          "capacity_below_qualifiers",
          `La première étape qualifie ${t.firstStageQualifiers} participants : prévois plus de places.`,
        );
      }

      const before = {
        mode: t.mode,
        opensAt: t.opensAt?.toISOString() ?? null,
        closesAt: t.closesAt?.toISOString() ?? null,
        capacity: t.capacity,
      };
      const after = {
        mode: input.mode,
        opensAt: input.opensAt?.toISOString() ?? null,
        closesAt: input.closesAt?.toISOString() ?? null,
        capacity,
      };
      await tx.updateSettings(tournamentId, { ...input, capacity });
      await this.record(tx, null, actor.id, "registration.settings.changed", tournamentId, {
        before,
        after,
      });
      const updated = { ...t, ...input, capacity };
      // Plus de places : les premières personnes en attente sont promues tout de suite
      await this.fillFreePlaces(tx, updated);
      return this.summaryOf(tx, updated);
    });
  }

  async replaceFields(
    tournamentId: string,
    body: FieldsBody,
    actor: AuthUser,
  ): Promise<FieldView[]> {
    return this.registrations.transaction(async (tx) => {
      await this.lockEditable(tx, tournamentId);
      if (await tx.isGenerated(tournamentId)) throw frozen();
      const existing = await tx.fields(tournamentId, true);
      const result = planFieldsReplacement(
        existing,
        body.fields,
        await tx.hasRegistrations(tournamentId),
      );
      if (!result.ok) {
        throw conflict(
          "fields_locked",
          "Des personnes sont déjà inscrites : ce changement rendrait leurs réponses invalides.",
          result.errors,
        );
      }
      const { plan } = result;
      await tx.applyFieldsPlan(tournamentId, plan, this.clock.now());
      const known = new Set(existing.map((f) => f.key));
      await this.record(tx, null, actor.id, "registration.fields.changed", tournamentId, {
        // Clés seulement : ni libellé ni réponse
        after: {
          added: plan.upsert.filter((f) => !known.has(f.key)).map((f) => f.key),
          kept: plan.upsert.filter((f) => known.has(f.key)).map((f) => f.key),
          archived: plan.archive,
          removed: plan.remove,
        },
      });
      return (await tx.fields(tournamentId, false)).map(toFieldView);
    });
  }

  /** Mode « validation » : accepte une demande, ou la met en liste d'attente s'il n'y a plus de place. */
  async accept(tournamentId: string, id: string, actor: AuthUser): Promise<AdminRegistrationView> {
    return this.registrations.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      const registration = await tx.findById(tournamentId, id);
      if (!registration) throw registrationNotFound();
      if (await tx.isGenerated(tournamentId)) throw frozen();

      if (registration.status === "accepted") return this.adminView(tx, registration);
      if (registration.status === "rejected") {
        throw conflict(
          "rejected",
          "Cette inscription a été refusée : elle ne peut plus être acceptée.",
        );
      }
      if (registration.status === "cancelled") {
        throw conflict("cancelled", "Cette inscription a été annulée par son auteur.");
      }
      if (registration.status === "no_show") {
        throw conflict(
          "no_show",
          "Cette inscription est absente au check-in : pour la remettre, utilise POST " +
            `/tournaments/${tournamentId}/teams/{teamId}/check-in (s'il reste une place).`,
        );
      }

      const now = this.clock.now();
      const decision = { decidedAt: now, decidedById: actor.id };
      let placed: StoredRegistration;
      if (registration.status === "waitlisted") {
        // Choix de l'admin : la personne passe devant la file, mais seulement sur une place libre
        const counts = await tx.counts(t.id);
        const standard = promotionRule(t.checkIn, t.startsAt, now).kind === "standard";
        if (!standard || freePlaces(t.capacity, counts.accepted) <= 0) {
          throw conflict(
            "full",
            "Aucune place libre (ou check-in déjà fermé) : l'inscription reste en liste d'attente.",
          );
        }
        placed = await this.place(tx, t, registration, decision);
      } else {
        placed = await this.admit(tx, t, registration, now, decision);
      }
      await this.record(tx, registration, actor.id, "registration.accepted", tournamentId, {
        after: { status: placed.status },
      });
      return this.adminView(tx, placed);
    });
  }

  /**
   * Met une demande PENDING en liste d'attente, en fin de file (#175). Elle sera promue comme les
   * autres quand une place se libère. Idempotent pour une inscription déjà en attente.
   */
  async waitlist(
    tournamentId: string,
    id: string,
    actor: AuthUser,
  ): Promise<AdminRegistrationView> {
    return this.registrations.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      const registration = await tx.findById(tournamentId, id);
      if (!registration) throw registrationNotFound();
      if (registration.status === "waitlisted") return this.adminView(tx, registration);
      if (registration.status !== "pending") {
        throw conflict(
          "not_pending",
          "Seule une demande en attente de validation peut être mise en liste d'attente.",
        );
      }
      if (await tx.isGenerated(tournamentId)) throw frozen();
      const now = this.clock.now();
      // La file n'avance que quand une place se libère : avec des places déjà libres, elle bloquerait
      const counts = await tx.counts(t.id);
      const standard = promotionRule(t.checkIn, t.startsAt, now).kind === "standard";
      if (standard && freePlaces(t.capacity, counts.accepted) > counts.waitlisted) {
        throw conflict(
          "places_available",
          "Il reste des places libres : accepte la demande plutôt que de la mettre en liste d'attente.",
        );
      }
      const updated = await tx.update(registration.id, {
        status: "waitlisted",
        waitlistedAt: now,
        decidedAt: now,
        decidedById: actor.id,
      });
      await this.record(tx, registration, actor.id, "registration.waitlisted", tournamentId, {
        after: { status: "waitlisted" },
      });
      return this.adminView(tx, updated);
    });
  }

  /** Remet une demande refusée ou en liste d'attente à valider (PENDING), sans place réservée. */
  async reopen(tournamentId: string, id: string, actor: AuthUser): Promise<AdminRegistrationView> {
    return this.registrations.transaction(async (tx) => {
      await this.lockEditable(tx, tournamentId);
      const registration = await tx.findById(tournamentId, id);
      if (!registration) throw registrationNotFound();
      if (registration.status === "pending") return this.adminView(tx, registration);
      if (registration.status !== "rejected" && registration.status !== "waitlisted") {
        throw conflict(
          "not_reopenable",
          "Seule une inscription refusée ou en liste d'attente peut être remise à valider.",
        );
      }
      if (await tx.isGenerated(tournamentId)) throw frozen();
      const updated = await tx.update(registration.id, {
        status: "pending",
        waitlistedAt: null,
        decidedAt: null,
        decidedById: null,
        reason: null,
        checkInDeadlineAt: null,
        replacesRegistrationId: null,
      });
      await this.record(tx, registration, actor.id, "registration.reopened", tournamentId, {
        after: { status: "pending" },
      });
      return this.adminView(tx, updated);
    });
  }

  reject(
    tournamentId: string,
    id: string,
    reason: string | null,
    actor: AuthUser,
  ): Promise<AdminRegistrationView> {
    return this.decideAgainst(tournamentId, id, actor, "registration.rejected", reason);
  }

  /** Retrait par un administrateur : statut REJECTED (pas de nouvelle demande), place libérée. */
  async remove(tournamentId: string, id: string, actor: AuthUser): Promise<void> {
    await this.decideAgainst(tournamentId, id, actor, "registration.removed", undefined);
  }

  // --- Utilisateur --------------------------------------------------------------------------

  async register(tournamentId: string, body: AnswersBody, user: AuthUser): Promise<RegisterResult> {
    try {
      return await this.registrations.transaction(async (tx) => {
        const t = await tx.lockTournament(tournamentId);
        if (!t) throw tournamentNotFound();
        if (isImported(t)) throw imported();
        if (t.teamSize > 1) {
          // Code et message inchangés (#30) ; l'alternative est indiquée dans un champ ajouté (#31)
          throw new ConflictException({
            statusCode: 409,
            code: "team_tournament",
            message:
              "Ce tournoi se joue par équipe : l'inscription par équipe (capitaine, invitations) " +
              "arrive avec l'issue #31.",
            alternative: {
              action: "create_team",
              method: "POST",
              path: `/tournaments/${tournamentId}/teams`,
              message:
                "Crée une équipe (tu en deviens capitaine), ou rejoins-en une par un lien d'invitation.",
            },
          });
        }

        const existing = await tx.findByUser(tournamentId, user.id);
        if (existing && ACTIVE.includes(existing.status)) {
          return { created: false, registration: await this.myView(tx, existing) };
        }
        if (existing?.status === "rejected") {
          throw conflict(
            "rejected",
            "Ton inscription à ce tournoi a été refusée : une nouvelle demande n'est pas possible.",
          );
        }
        if (existing?.status === "no_show") throw noShow();
        if (await tx.isGenerated(tournamentId)) throw frozen();
        const now = this.clock.now();
        const window = checkWindow(t, now);
        if (window !== "ok") throw windowConflict[window]();

        const answers = await this.validateAnswers(tx, tournamentId, body.answers);
        // Mode validation : en attente de décision ; mode ouvert : place ou liste d'attente
        let registration: StoredRegistration;
        const pending = { status: "pending" as const, answers, waitlistedAt: null };
        if (existing) {
          // Réinscription après annulation : la même ligne, remise à zéro, en fin de file
          registration = await tx.update(existing.id, {
            ...pending,
            teamId: null,
            decidedAt: null,
            decidedById: null,
            reason: null,
          });
        } else {
          registration = await tx.create({ tournamentId, userId: user.id, ...pending });
        }
        if (t.mode === "open") registration = await this.admit(tx, t, registration, now, {});
        return { created: true, registration: await this.myView(tx, registration) };
      });
    } catch (error) {
      // Deux demandes du même compte en même temps : la seconde renvoie l'état de la première
      if (error instanceof RegistrationExistsError) {
        return { created: false, registration: await this.mine(tournamentId, user) };
      }
      throw error;
    }
  }

  async updateMine(
    tournamentId: string,
    body: AnswersBody,
    user: AuthUser,
  ): Promise<MyRegistrationView> {
    return this.registrations.transaction(async (tx) => {
      const t = await tx.lockTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      if (isImported(t)) throw imported();
      const registration = await tx.findByUser(tournamentId, user.id);
      if (!registration) throw notRegistered();
      if (!ACTIVE.includes(registration.status)) {
        throw conflict(
          "not_active",
          "Ton inscription n'est plus active : ses réponses sont figées.",
        );
      }
      if (await tx.isGenerated(tournamentId)) throw frozen();
      const window = checkWindow(t, this.clock.now());
      if (window !== "ok") {
        throw conflict(
          window,
          "Les inscriptions sont fermées : tes réponses ne peuvent plus changer.",
        );
      }

      const answers = await this.validateAnswers(tx, tournamentId, body.answers);
      // Les réponses aux champs archivés restent telles quelles
      const archived = (await tx.fields(tournamentId, true)).filter((f) => f.archivedAt);
      const kept = Object.fromEntries(
        archived
          .filter((f) => registration.answers[f.key] !== undefined)
          .map((f) => [f.key, registration.answers[f.key]!]),
      );
      const updated = await tx.update(registration.id, { answers: { ...kept, ...answers } });
      return this.myView(tx, updated);
    });
  }

  async cancelMine(tournamentId: string, user: AuthUser): Promise<void> {
    await this.registrations.transaction(async (tx) => {
      const t = await tx.lockTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      const registration = await tx.findByUser(tournamentId, user.id);
      if (!registration) throw notRegistered();
      // Déjà annulée ; absente au check-in (#32) : sa place est déjà libérée, rien à annuler
      if (registration.status === "cancelled" || registration.status === "no_show") return;
      if (registration.status === "rejected") {
        throw conflict("rejected", "Ton inscription a été refusée : il n'y a rien à annuler.");
      }
      if (await tx.isGenerated(tournamentId)) throw frozen();
      // Équipe (#31) : annuler la dissout, donc même verrou que la composition (début du tournoi)
      if (t.teamSize > 1 && registration.teamId && this.clock.now() >= t.startsAt) {
        throw new ConflictException({
          statusCode: 409,
          code: "roster_locked",
          message:
            "Le tournoi a commencé : la composition de l'équipe est verrouillée. Pour te " +
            "retirer, déclare un forfait auprès de l'organisation (issue #45).",
        });
      }

      const wasAccepted = registration.status === "accepted";
      if (registration.teamId) {
        await this.recordDisbanded(tx, t, registration, user.id, "registration.cancelled");
        await tx.deleteTeam(registration.teamId);
      }
      // Minimisation : les réponses partent avec l'annulation
      await tx.update(registration.id, {
        status: "cancelled",
        answers: {},
        teamId: null,
        waitlistedAt: null,
      });
      if (wasAccepted) await this.fillFreePlaces(tx, t);
    });
  }

  // --- Règles internes (admit, fillFreePlaces, validateAnswers, myView : aussi pour #31) -----

  /** Verrouille le tournoi ; 404 s'il n'existe pas, 409 s'il est importé. */
  private async lockEditable(
    tx: RegistrationsTransaction,
    tournamentId: string,
  ): Promise<RegistrationTournament> {
    const t = await tx.lockTournament(tournamentId);
    if (!t) throw tournamentNotFound();
    if (isImported(t)) throw imported();
    return t;
  }

  /**
   * Admet une demande : ACCEPTED (avec son équipe solo) s'il reste une place que personne
   * n'attend déjà, sinon WAITLISTED en fin de file.
   */
  async admit(
    tx: RegistrationsTransaction,
    t: RegistrationTournament,
    registration: StoredRegistration,
    now: Date,
    decision: { decidedAt?: Date; decidedById?: string },
  ): Promise<StoredRegistration> {
    const rule = promotionRule(t.checkIn, t.startsAt, now);
    if (rule.kind !== "standard") {
      // Check-in fermé (#32) : on passe par la file, puis par la promotion des remplaçants
      // (équipe complète, échéance personnelle) ; à partir du début, plus de promotion
      const waiting = await tx.update(registration.id, {
        status: "waitlisted",
        waitlistedAt: now,
        ...decision,
      });
      if (rule.kind === "replacement") await this.promoteReplacements(tx, t, rule.deadline);
      return (await tx.findById(t.id, registration.id)) ?? waiting;
    }
    const counts = await tx.counts(t.id);
    if (freePlaces(t.capacity, counts.accepted) > counts.waitlisted) {
      return this.place(tx, t, registration, decision);
    }
    return tx.update(registration.id, { status: "waitlisted", waitlistedAt: now, ...decision });
  }

  /**
   * ACCEPTED, dans la même transaction. Inscription solo : crée l'équipe d'un joueur (nom =
   * pseudo, seed nul). Inscription d'une équipe (#31) : elle a déjà son équipe, jamais de seconde.
   */
  private async place(
    tx: RegistrationsTransaction,
    t: RegistrationTournament,
    registration: StoredRegistration,
    extra: Pick<
      RegistrationPatch,
      "decidedAt" | "decidedById" | "checkInDeadlineAt" | "replacesRegistrationId"
    >,
  ): Promise<StoredRegistration> {
    if (registration.teamId) {
      return tx.update(registration.id, { status: "accepted", waitlistedAt: null, ...extra });
    }
    const name = (await tx.displayName(registration.userId)) ?? "Joueur";
    const teamId = await tx.createSoloTeam(t.id, registration.userId, name);
    return tx.update(registration.id, {
      status: "accepted",
      teamId,
      waitlistedAt: null,
      ...extra,
    });
  }

  /**
   * Promotion automatique : tant qu'il reste des places, la première personne en attente
   * (ordre d'arrivée : waitlistedAt, puis identifiant) devient ACCEPTED. Même transaction que
   * l'action qui a libéré la place ; chaque promotion est tracée (acteur null : automatique).
   */
  async fillFreePlaces(tx: RegistrationsTransaction, t: RegistrationTournament): Promise<number> {
    // Check-in (#32) : après la fermeture, la place va à un remplaçant ; dès le début, à personne
    const rule = promotionRule(t.checkIn, t.startsAt, this.clock.now());
    if (rule.kind === "none") return 0;
    if (rule.kind === "replacement") {
      return (await this.promoteReplacements(tx, t, rule.deadline)).promoted;
    }
    const counts = await tx.counts(t.id);
    const free = freePlaces(t.capacity, counts.accepted);
    if (free === 0) return 0;
    const next = await tx.firstWaitlisted(t.id, free);
    for (const registration of next) {
      await this.place(tx, t, registration, {});
      await this.record(tx, registration, null, "registration.promoted", t.id, {
        after: { status: "accepted" },
      });
    }
    return next.length;
  }

  /**
   * Remplacement des absents (#32), par le même `place` que la promotion de #30 : places libres
   * = capacité moins les ACCEPTED ; la file est parcourue dans l'ordre d'arrivée (waitlistedAt,
   * puis identifiant) ; une équipe incomplète est sautée et garde son rang. Chaque promue reçoit
   * l'échéance `deadline` et le lien vers la plus ancienne absence pas encore remplacée.
   */
  async promoteReplacements(
    tx: RegistrationsTransaction,
    t: RegistrationTournament,
    deadline: Date,
  ): Promise<{ promoted: number; skippedIncomplete: number }> {
    const counts = await tx.counts(t.id);
    let free = freePlaces(t.capacity, counts.accepted);
    let promoted = 0;
    let skippedIncomplete = 0;
    if (free === 0) return { promoted, skippedIncomplete };
    const queue = await tx.firstWaitlisted(t.id, CHECK_IN_LIMITS.waitlistScanLimit);
    const absences = await tx.unreplacedNoShows(t.id);
    for (const registration of queue) {
      if (free === 0) break;
      if (registration.teamId && !(await tx.isTeamComplete(registration.teamId))) {
        skippedIncomplete += 1;
        continue;
      }
      const replaces = absences.shift()?.id ?? null;
      await this.place(tx, t, registration, {
        checkInDeadlineAt: deadline,
        replacesRegistrationId: replaces,
      });
      await this.record(tx, registration, null, "registration.replaced", t.id, {
        after: {
          status: "accepted",
          replacesRegistrationId: replaces,
          checkInDeadlineAt: deadline.toISOString(),
        },
      });
      free -= 1;
      promoted += 1;
    }
    return { promoted, skippedIncomplete };
  }

  private async decideAgainst(
    tournamentId: string,
    id: string,
    actor: AuthUser,
    action: "registration.rejected" | "registration.removed",
    reason: string | null | undefined,
  ): Promise<AdminRegistrationView> {
    return this.registrations.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      const registration = await tx.findById(tournamentId, id);
      if (!registration) throw registrationNotFound();
      if (registration.status === "rejected") return this.adminView(tx, registration);
      if (registration.status === "cancelled") {
        throw conflict("cancelled", "Cette inscription a été annulée par son auteur.");
      }
      if (await tx.isGenerated(tournamentId)) throw frozen();

      const wasAccepted = registration.status === "accepted";
      if (registration.teamId) {
        await this.recordDisbanded(tx, t, registration, actor.id, action);
        await tx.deleteTeam(registration.teamId);
      }
      const updated = await tx.update(registration.id, {
        status: "rejected",
        teamId: null,
        waitlistedAt: null,
        decidedAt: this.clock.now(),
        decidedById: actor.id,
        ...(reason !== undefined ? { reason } : {}),
      });
      // Le motif reste hors du journal : texte libre, possiblement personnel
      await this.record(tx, registration, actor.id, action, tournamentId, {
        after: { status: "rejected" },
      });
      if (wasAccepted) await this.fillFreePlaces(tx, t);
      return this.adminView(tx, updated);
    });
  }

  async validateAnswers(
    tx: RegistrationsTransaction,
    tournamentId: string,
    raw: unknown,
  ): Promise<Answers> {
    const fields = await tx.fields(tournamentId, false);
    const result = buildAnswersSchema(fields).safeParse(raw ?? {});
    if (result.success) return result.data;
    throw new BadRequestException({
      statusCode: 400,
      message: "Certaines réponses sont invalides.",
      errors: toZodFieldErrors(result.error).map((e) => ({
        ...e,
        field: e.field ? `answers.${e.field}` : "answers",
      })),
    });
  }

  /**
   * Équipe d'un tournoi par équipes (#31) supprimée avec son inscription (annulation, refus,
   * retrait) : tracée comme une dissolution. Rien pour l'équipe d'un joueur d'un tournoi solo.
   */
  private async recordDisbanded(
    tx: RegistrationsTransaction,
    t: RegistrationTournament,
    registration: StoredRegistration,
    actorId: string,
    cause: string,
  ): Promise<void> {
    if (t.teamSize <= 1 || !registration.teamId) return;
    await this.audit.record(
      {
        actorId,
        action: "team.disbanded",
        target: `team:${registration.teamId}`,
        after: {
          teamId: registration.teamId,
          tournamentId: t.id,
          registrationId: registration.id,
          cause,
        },
      },
      tx.db,
    );
  }

  /** Entrée d'audit : identifiants et statuts seulement (ni pseudo, ni réponse, ni motif). */
  record(
    tx: RegistrationsTransaction,
    registration: StoredRegistration | null,
    actorId: string | null,
    action: AuditAction,
    tournamentId: string,
    payload: { before?: Record<string, unknown>; after?: Record<string, unknown> },
  ) {
    const ids = registration
      ? {
          registrationId: registration.id,
          userId: registration.userId,
          from: registration.status,
        }
      : {};
    return this.audit.record(
      {
        actorId,
        action,
        target: target(tournamentId),
        ...(payload.before ? { before: payload.before as never } : {}),
        after: { ...ids, ...payload.after } as never,
      },
      tx.db,
    );
  }

  private async summaryOf(
    tx: RegistrationsTransaction,
    t: RegistrationTournament,
  ): Promise<RegistrationSummaryView> {
    const [counts, generated] = await Promise.all([tx.counts(t.id), tx.isGenerated(t.id)]);
    return {
      tournamentId: t.id,
      mode: t.mode,
      opensAt: t.opensAt,
      closesAt: t.closesAt,
      participantMode: t.teamSize > 1 ? "team" : "solo",
      state: registrationState(
        { ...t, imported: isImported(t), generated, accepted: counts.accepted },
        this.clock.now(),
      ),
      capacity: t.capacity,
      accepted: counts.accepted,
      available: freePlaces(t.capacity, counts.accepted),
      waitlisted: counts.waitlisted,
      pending: counts.pending,
    };
  }

  async myView(
    tx: RegistrationsTransaction,
    registration: StoredRegistration,
  ): Promise<MyRegistrationView> {
    return {
      id: registration.id,
      tournamentId: registration.tournamentId,
      status: registration.status,
      answers: registration.answers,
      waitlistPosition:
        registration.status === "waitlisted" ? await tx.waitlistPosition(registration) : null,
      reason: registration.reason,
      decidedAt: registration.decidedAt,
      createdAt: registration.createdAt,
      updatedAt: registration.updatedAt,
    };
  }

  private async adminView(
    tx: RegistrationsTransaction,
    registration: StoredRegistration,
  ): Promise<AdminRegistrationView> {
    const displayName = (await tx.displayName(registration.userId)) ?? "";
    return toAdminView({ ...registration, displayName });
  }
}
