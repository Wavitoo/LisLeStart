import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { validateRoster, type AuthUser, type RosterIssue } from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import type {
  CheckInSettings,
  RegistrationTournament,
  StoredRegistration,
} from "../registrations/registrations.repository";
import { freePlaces } from "../registrations/registrations.rules";
import type { RegistrationStatusName } from "../registrations/registrations.schemas";
import {
  frozen,
  imported,
  isImported,
  RegistrationsService,
  tournamentNotFound,
} from "../registrations/registrations.service";
import { RedisConnections } from "../sync/redis.adapters";
import type { SyncScheduler } from "../sync/sync.ports";
import { isSolo, rosterOf } from "../teams/teams.service";
import type { StoredTeam, TeamTournament } from "../teams/teams.repository";
import {
  closesInPast,
  deadlinePassed,
  invalidSettings,
  noFreePlace,
  notAccepted,
  notCaptain,
  notConfigured,
  notImportedTeam,
  notOpenYet,
  notRegistered,
  pendingCheckIns,
  rosterIncomplete,
  settingsLocked,
  statusMessage,
  teamNotFound,
  type PendingCheckIn,
} from "./check-in.errors";
import { CHECK_IN_LIMITS } from "./check-in.limits";
import {
  CheckInRepository,
  type CheckInTransaction,
  type ImportedTeamCheckIn,
} from "./check-in.repository";
import {
  checkInState,
  checkInWindow,
  deadlineOf,
  isAbsent,
  isReplacement,
  promotionRule,
  validateCheckInSettings,
  type CheckInState,
} from "./check-in.rules";

/** Planificateur du check-in : le port de #57 (BullMQ ou mémoire), sur sa propre file. */
export const CHECK_IN_SCHEDULER = "CHECK_IN_SCHEDULER";

// --- Vues renvoyées par l'API ---------------------------------------------------------------

export interface CheckInWindowView {
  opensAt: Date;
  closesAt: Date;
  graceMinutes: number;
}

/** État public : des nombres, aucun nom. */
export interface CheckInPublicView {
  tournamentId: string;
  state: CheckInState;
  window: CheckInWindowView | null;
  startsAt: Date;
  /** Inscriptions acceptées (équipes attendues). */
  expected: number;
  /** Acceptées qui ont fait leur check-in. */
  checkedIn: number;
  /** Remplaçants promus dont l'échéance personnelle court encore. */
  pendingReplacements: number;
  /** Absents (NO_SHOW). */
  noShow: number;
}

export type CheckInBlockerCode =
  | "not_configured"
  | "frozen"
  | "not_captain"
  | "not_accepted"
  | "no_show"
  | "not_yet_open"
  | "deadline_passed"
  | "roster_incomplete";

export interface CheckInBlocker {
  code: CheckInBlockerCode;
  message: string;
  /** roster_incomplete : titulaires manquants et problèmes de composition. */
  missingStarters?: number;
  issues?: RosterIssue[];
}

/** Mon check-in (ou celui de mon équipe) : de quoi l'afficher faute de notifications. */
export interface MyCheckInView {
  tournamentId: string;
  state: CheckInState;
  window: CheckInWindowView | null;
  registrationId: string;
  teamId: string | null;
  status: RegistrationStatusName;
  checkedIn: boolean;
  checkedInAt: Date | null;
  /** Mon échéance : fermeture de la plage, ou échéance personnelle d'un remplaçant promu. */
  deadline: Date | null;
  isReplacement: boolean;
  /** Je peux agir (solo, ou capitaine de l'équipe). */
  isCaptain: boolean;
  canCheckIn: boolean;
  canCancel: boolean;
  /** Ce qui empêche le check-in, dans l'ordre où l'API le vérifie. */
  blockers: CheckInBlocker[];
}

export type ReportState =
  "confirmed" | "awaiting" | "pending_replacement" | "absent" | "no_show" | "replaced";

export interface CheckInReportRow {
  /** null : équipe importée par fichier (#47), sans inscription (`origin: "import"`). */
  registrationId: string | null;
  teamId: string | null;
  teamName: string | null;
  members: string[];
  status: RegistrationStatusName;
  /**
   * confirmed : check-in fait ; awaiting : pas encore, échéance à venir ; pending_replacement :
   * remplaçant promu, échéance personnelle à venir ; absent : échéance passée, pas encore traité ;
   * no_show : absent, pas (encore) remplacé ; replaced : absent, sa place est passée à replacedBy.
   */
  state: ReportState;
  checkedInAt: Date | null;
  deadline: Date | null;
  isReplacement: boolean;
  complete: boolean;
  noShowAt: Date | null;
  replaces: string | null;
  replacedBy: string | null;
  /** Présent seulement pour une équipe importée par fichier (#47). */
  origin?: "import";
}

export interface CheckInReportView {
  tournamentId: string;
  state: CheckInState;
  window: CheckInWindowView | null;
  startsAt: Date;
  capacity: number;
  freePlaces: number;
  waitlisted: number;
  rows: CheckInReportRow[];
}

/** Comptes d'un traitement (aucun nom). */
export interface CheckInProcessView {
  tournamentId: string;
  processedAt: Date;
  /** false : pas de check-in, tournoi importé ou déjà généré. */
  applicable: boolean;
  noShow: number;
  promoted: number;
  skippedIncomplete: number;
  freePlaces: number;
  pendingReplacements: number;
  /** Prochaine échéance à traiter ; null : plus rien à attendre. */
  nextDeadline: Date | null;
}

export interface CheckInSettingsInput {
  opensAt: Date;
  closesAt: Date;
  graceMinutes: number;
}

// --- Contexte -------------------------------------------------------------------------------

interface Subject {
  t: RegistrationTournament & { checkIn: CheckInSettings };
  info: TeamTournament;
  registration: StoredRegistration;
  team: StoredTeam | null;
  isCaptain: boolean;
}

const before = (a: Date, b: Date) => a.getTime() < b.getTime();

function windowView(checkIn: CheckInSettings | null | undefined): CheckInWindowView | null {
  return checkIn
    ? { opensAt: checkIn.opensAt, closesAt: checkIn.closesAt, graceMinutes: checkIn.graceMinutes }
    : null;
}

/**
 * Check-in et remplacement automatique des absents (#32).
 *
 * Toute écriture prend le verrou du tournoi (SELECT … FOR UPDATE, le même que les inscriptions
 * de #30 et les équipes de #31) puis lit l'heure du serveur : deux traitements, ou un check-in et
 * un traitement, passent l'un après l'autre. Le traitement est UNIQUE (`processIn`) et
 * idempotent ; les promotions passent par `RegistrationsService.promoteReplacements`, le même
 * `place` que la promotion de #30. Aucune notification : l'état se lit dans GET …/check-in/me.
 */
@Injectable()
export class CheckInService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("CheckIn");

  constructor(
    private readonly repo: CheckInRepository,
    private readonly registrations: RegistrationsService,
    private readonly clock: Clock,
    @Inject(CHECK_IN_SCHEDULER) private readonly scheduler: SyncScheduler,
    private readonly redis: RedisConnections,
    /** Journal du check-in des équipes importées (#47) ; absent des tests construits à la main. */
    @Optional() @Inject(AuditService) private readonly audit: AuditService | null = null,
  ) {}

  // --- Réglage (administrateur) -------------------------------------------------------------

  async updateSettings(
    tournamentId: string,
    input: CheckInSettingsInput | null,
    actor: AuthUser,
  ): Promise<CheckInPublicView> {
    const view = await this.repo.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      if (await tx.isGenerated(t.id)) throw frozen();
      const now = this.clock.now();
      // Une plage close a pu être traitée (absents, remplaçants) : on ne la rouvre jamais
      if (t.checkIn && !before(now, t.checkIn.closesAt)) throw settingsLocked();
      if (input) {
        const issues = validateCheckInSettings(input, t.startsAt);
        if (issues.length > 0) throw invalidSettings(issues);
        if (!before(now, input.closesAt)) throw closesInPast();
      }
      if (!input && !t.checkIn) return this.publicView(tx, t, now); // déjà sans check-in

      await tx.setCheckInSettings(t.id, input);
      await this.registrations.record(
        tx,
        null,
        actor.id,
        "tournament.checkin.settings.changed",
        t.id,
        {
          before: { checkIn: t.checkIn ? this.settingsJson(t.checkIn) : null },
          after: { checkIn: input ? this.settingsJson(input) : null },
        },
      );
      // Sans plage : plus de check-in, les heures déjà enregistrées restent dans l'historique
      return this.publicView(tx, { ...t, checkIn: input }, now);
    });
    await this.plan(tournamentId, view.window?.closesAt ?? null);
    return view;
  }

  // --- Lectures -----------------------------------------------------------------------------

  publicState(tournamentId: string): Promise<CheckInPublicView> {
    return this.repo.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      return this.publicView(tx, t, this.clock.now());
    });
  }

  mine(tournamentId: string, user: AuthUser): Promise<MyCheckInView> {
    return this.repo.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      const found = await this.findSubject(tx, t, user);
      return this.myView(tx, found, this.clock.now());
    });
  }

  report(tournamentId: string): Promise<CheckInReportView> {
    return this.repo.transaction(async (tx) => {
      const t = await tx.findTournament(tournamentId);
      if (!t) throw tournamentNotFound();
      return this.reportView(tx, t, this.clock.now());
    });
  }

  // --- Check-in d'un joueur ou d'un capitaine -----------------------------------------------

  /** Confirme ma présence (solo) ou celle de mon équipe (capitaine). Idempotent. */
  checkIn(tournamentId: string, user: AuthUser): Promise<MyCheckInView> {
    return this.repo.transaction(async (tx) => {
      const subject = await this.lockSubject(tx, tournamentId, user);
      const now = this.clock.now();
      const { registration, t } = subject;
      if (registration.status === "accepted" && registration.checkedInAt) {
        return this.myView(tx, subject, now); // déjà fait
      }
      await this.assertCanAct(tx, subject, now);
      const updated = await tx.setCheckIn(registration, now);
      await this.registrations.record(tx, registration, user.id, "registration.checkedIn", t.id, {
        after: { teamId: registration.teamId, checkedInAt: now.toISOString() },
      });
      return this.myView(tx, { ...subject, registration: updated }, now);
    });
  }

  /** Annule mon check-in tant que mon échéance n'est pas atteinte. Idempotent. */
  async cancel(tournamentId: string, user: AuthUser): Promise<void> {
    await this.repo.transaction(async (tx) => {
      const subject = await this.lockSubject(tx, tournamentId, user);
      const { registration, t } = subject;
      if (registration.status !== "accepted") throw notAccepted(registration.status);
      if (!registration.checkedInAt) return; // rien à annuler
      if (await tx.isGenerated(t.id)) throw frozen();
      const now = this.clock.now();
      if (checkInWindow(registration, t.checkIn, now) === "deadline_passed") {
        throw deadlinePassed(deadlineOf(registration, t.checkIn));
      }
      await tx.setCheckIn(registration, null);
      await this.registrations.record(
        tx,
        registration,
        user.id,
        "registration.checkInCancelled",
        t.id,
        { after: { teamId: registration.teamId, cause: "self" } },
      );
    });
  }

  // --- Administrateur -----------------------------------------------------------------------

  /**
   * Check-in au nom d'une équipe, avant la génération, même échéance passée. Une équipe
   * NO_SHOW est remise en ACCEPTED (et confirmée) seulement s'il reste une place.
   */
  adminCheckIn(tournamentId: string, teamId: string, actor: AuthUser): Promise<CheckInReportRow> {
    return this.repo.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      if (!t.checkIn) throw notConfigured();
      if (await tx.isGenerated(t.id)) throw frozen();
      const team = await tx.findTeam(teamId);
      if (!team || team.tournamentId !== t.id) throw teamNotFound();
      const registration = await tx.registrationOfTeam(team.id);
      if (!registration) {
        // Équipe importée par fichier (#47) : sans inscription ni composition (#31), check-in
        // confirmé par l'administrateur, sans échéance ni remplacement automatique
        const importedTeam = (await tx.importedTeams(t.id)).find((x) => x.id === team.id);
        if (!importedTeam) throw teamNotFound();
        if (!importedTeam.checkedIn) {
          await tx.setImportedCheckIn(team.id, true);
          await this.recordImported(tx, t.id, team.id, actor.id, true);
        }
        return importedRow({ ...importedTeam, checkedIn: true });
      }
      const info = await this.info(tx, t.id);
      await this.assertComplete(tx, team.id, info);
      const now = this.clock.now();

      let current = registration;
      if (registration.status === "no_show") {
        const counts = await tx.counts(t.id);
        if (freePlaces(t.capacity, counts.accepted) < 1) throw noFreePlace();
        current = await tx.update(registration.id, {
          status: "accepted",
          checkInDeadlineAt: null,
        });
        await this.registrations.record(
          tx,
          registration,
          actor.id,
          "registration.reinstated",
          t.id,
          {
            after: { status: "accepted", teamId: team.id },
          },
        );
      } else if (registration.status !== "accepted") {
        throw notAccepted(registration.status);
      }
      if (!current.checkedInAt) {
        current = await tx.setCheckIn(current, now);
        await this.registrations.record(tx, current, actor.id, "registration.checkedIn", t.id, {
          after: { teamId: team.id, checkedInAt: now.toISOString(), onBehalf: true },
        });
      }
      const report = await this.reportView(tx, t, now);
      const row = report.rows.find((r) => r.registrationId === current.id);
      if (!row) throw teamNotFound();
      return row;
    });
  }

  /**
   * Annulation par l'administrateur du check-in d'une équipe importée par fichier (#47), avant la
   * génération. Une équipe inscrite annule le sien elle-même : 409 not_imported_team.
   */
  adminCancelImportedCheckIn(
    tournamentId: string,
    teamId: string,
    actor: AuthUser,
  ): Promise<CheckInReportRow> {
    return this.repo.transaction(async (tx) => {
      const t = await this.lockEditable(tx, tournamentId);
      if (!t.checkIn) throw notConfigured();
      if (await tx.isGenerated(t.id)) throw frozen();
      const team = await tx.findTeam(teamId);
      if (!team || team.tournamentId !== t.id) throw teamNotFound();
      const importedTeam = (await tx.importedTeams(t.id)).find((x) => x.id === team.id);
      if (!importedTeam) throw notImportedTeam();
      if (importedTeam.checkedIn) {
        await tx.setImportedCheckIn(team.id, false);
        await this.recordImported(tx, t.id, team.id, actor.id, false);
      }
      return importedRow({ ...importedTeam, checkedIn: false });
    });
  }

  private async recordImported(
    tx: CheckInTransaction,
    tournamentId: string,
    teamId: string,
    actorId: string,
    checkedIn: boolean,
  ): Promise<void> {
    await this.audit?.record(
      {
        actorId,
        action: checkedIn ? "team.checkedIn" : "team.checkInCancelled",
        target: `team:${teamId}`,
        after: { tournamentId, teamId, origin: "import", onBehalf: true },
      },
      tx.db,
    );
  }

  /** Traitement immédiat (déclencheur administrateur), idempotent. */
  async process(tournamentId: string, actorId: string | null = null): Promise<CheckInProcessView> {
    const result = await this.repo.transaction((tx) => this.processIn(tx, tournamentId, actorId));
    await this.plan(tournamentId, result.nextDeadline);
    return result;
  }

  // --- Génération (#35, #43) ----------------------------------------------------------------

  /**
   * Avant de générer la première phase d'un tournoi avec check-in : traitement opportuniste
   * (cohérent même sans Redis), puis refus (409) tant qu'une inscription acceptée sans check-in
   * a une échéance à venir, sauf confirmation explicite : elles passent alors en NO_SHOW, sans
   * promotion. Deux transactions courtes, chacune sous le verrou du tournoi, avant celle de la
   * génération (qui ne verrouille que l'étape : pas d'interblocage).
   */
  async beforeGeneration(
    tournamentId: string,
    options: { confirmExcludeUnchecked: boolean; actorId: string | null },
  ): Promise<void> {
    await this.process(tournamentId, null);
    const excluded = await this.repo.transaction(async (tx) => {
      const t = await tx.lockTournament(tournamentId);
      if (!t?.checkIn || isImported(t) || (await tx.isGenerated(t.id))) return 0;
      const now = this.clock.now();
      const pending = (await tx.registrationsWithStatus(t.id, ["accepted"])).filter(
        (r) => !r.checkedInAt && before(now, deadlineOf(r, t.checkIn!)),
      );
      // Équipes importées (#47) sans check-in : signalées, jamais écartées sans confirmation
      const importedPending = (await tx.importedTeams(t.id)).filter((x) => !x.checkedIn);
      if (pending.length === 0 && importedPending.length === 0) return 0;
      if (!options.confirmExcludeUnchecked) {
        throw pendingCheckIns([
          ...pending.map((r) => this.pendingOf(r, t.checkIn!)),
          ...importedPending.map((x) => ({
            registrationId: null,
            teamId: x.id,
            deadline: null,
            isReplacement: false,
          })),
        ]);
      }
      for (const registration of pending) {
        await this.markNoShow(
          tx,
          t,
          registration,
          now,
          options.actorId,
          "excluded_before_generation",
        );
      }
      return pending.length;
    });
    if (excluded > 0) await this.plan(tournamentId, null);
  }

  // --- Job (#57) ----------------------------------------------------------------------------

  async onApplicationBootstrap(): Promise<void> {
    await this.scheduler.start((id) => this.runJob(id));
    this.redis.readyListeners.push(() => void this.resumeAll());
    // Redis déjà prêt (la synchronisation l'a connecté avant) : l'événement est passé
    if (!this.redis.enabled || this.redis.isReady()) await this.resumeAll();
    else this.redis.get();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.scheduler.stop();
  }

  /**
   * Reprise après un redémarrage : chaque tournoi qui peut encore demander un traitement reçoit
   * une passe immédiate (étalée), qui replanifie ensuite à sa prochaine échéance. Idempotent.
   */
  async resumeAll(): Promise<number> {
    let ids: string[];
    try {
      ids = await this.repo.resumable(this.clock.now());
    } catch {
      this.logger.warn("Reprise du check-in impossible (base indisponible).");
      return 0;
    }
    if (!this.scheduler.available()) {
      if (ids.length > 0)
        this.logger.warn("Planificateur indisponible : reprise du check-in différée.");
      return 0;
    }
    const now = this.clock.now().getTime();
    let resumed = 0;
    for (const [i, id] of ids.entries()) {
      await this.scheduler
        .schedule(id, CHECK_IN_LIMITS.fallbackIntervalMs, new Date(now + i * 1_000))
        .then(() => (resumed += 1))
        .catch(() => this.logger.warn(`Reprise du check-in impossible pour le tournoi ${id}.`));
    }
    if (resumed > 0) this.logger.log({ event: "checkin.resumed_all", count: resumed });
    return resumed;
  }

  /** Passe planifiée : ne porte que l'identifiant du tournoi. */
  async runJob(tournamentId: string): Promise<void> {
    try {
      await this.process(tournamentId, null);
    } catch (error) {
      if (error instanceof NotFoundException) {
        await this.unplan(tournamentId);
        return;
      }
      this.logger.warn({ event: "checkin.job_failed", tournamentId });
      throw error;
    }
  }

  // --- Traitement unique --------------------------------------------------------------------

  /**
   * LE traitement des absents, dans la transaction donnée, sous le verrou du tournoi :
   * (a) chaque ACCEPTED sans check-in dont l'échéance est atteinte passe en NO_SHOW (ligne,
   * équipe et historique gardés) ; (b) places libres = capacité − ACCEPTED ; (c) entre la
   * fermeture et le début, promotion des équipes complètes de la file, dans l'ordre d'arrivée,
   * (d) chacune avec l'échéance min(maintenant + grâce, début) ; (e-f) à partir du début, plus
   * de promotion, et les remplaçants non confirmés deviennent NO_SHOW à leur échéance (≤ début).
   * Rejouer à la même heure ne change rien : seules les lignes encore dans l'état de départ
   * sont touchées, et une absence n'est remplacée qu'une fois (index unique).
   */
  private async processIn(
    tx: CheckInTransaction,
    tournamentId: string,
    actorId: string | null,
  ): Promise<CheckInProcessView> {
    const t = await tx.lockTournament(tournamentId);
    if (!t) throw tournamentNotFound();
    const now = this.clock.now();
    const empty: CheckInProcessView = {
      tournamentId,
      processedAt: now,
      applicable: false,
      noShow: 0,
      promoted: 0,
      skippedIncomplete: 0,
      freePlaces: 0,
      pendingReplacements: 0,
      nextDeadline: null,
    };
    if (!t.checkIn || isImported(t) || (await tx.isGenerated(t.id))) return empty;
    const checkIn = t.checkIn;

    let noShow = 0;
    for (const registration of await tx.registrationsWithStatus(t.id, ["accepted"])) {
      if (!isAbsent(registration, checkIn, now)) continue;
      await this.markNoShow(tx, t, registration, now, actorId, "deadline");
      noShow += 1;
    }

    let promoted = 0;
    let skippedIncomplete = 0;
    const rule = promotionRule(checkIn, t.startsAt, now);
    if (rule.kind === "replacement") {
      ({ promoted, skippedIncomplete } = await this.registrations.promoteReplacements(
        tx,
        t,
        rule.deadline,
      ));
    }

    const accepted = await tx.registrationsWithStatus(t.id, ["accepted"]);
    const waiting = accepted.filter((r) => !r.checkedInAt);
    const deadlines = waiting
      .map((r) => deadlineOf(r, checkIn))
      .filter((d) => before(now, d))
      .map((d) => d.getTime());
    const result: CheckInProcessView = {
      tournamentId,
      processedAt: now,
      applicable: true,
      noShow,
      promoted,
      skippedIncomplete,
      freePlaces: freePlaces(t.capacity, accepted.length),
      pendingReplacements: waiting.filter(
        (r) => isReplacement(r) && before(now, deadlineOf(r, checkIn)),
      ).length,
      nextDeadline: deadlines.length > 0 ? new Date(Math.min(...deadlines)) : null,
    };
    // Le journal ne garde que les passes qui ont changé quelque chose (pas chaque tâche)
    if (noShow > 0 || promoted > 0) {
      await this.registrations.record(tx, null, actorId, "tournament.checkin.processed", t.id, {
        after: {
          noShow,
          promoted,
          skippedIncomplete,
          freePlaces: result.freePlaces,
          nextDeadline: result.nextDeadline?.toISOString() ?? null,
        },
      });
    }
    return result;
  }

  private async markNoShow(
    tx: CheckInTransaction,
    t: RegistrationTournament,
    registration: StoredRegistration,
    now: Date,
    actorId: string | null,
    cause: "deadline" | "excluded_before_generation",
  ): Promise<void> {
    await tx.update(registration.id, { status: "no_show", noShowAt: now });
    await this.registrations.record(tx, registration, actorId, "registration.noShow", t.id, {
      after: {
        status: "no_show",
        teamId: registration.teamId,
        deadline: t.checkIn ? deadlineOf(registration, t.checkIn).toISOString() : null,
        isReplacement: isReplacement(registration),
        cause,
      },
    });
  }

  // --- Planification ------------------------------------------------------------------------

  /** Tâche à la prochaine échéance (puis toutes les minutes), ou plus de tâche. */
  private async plan(tournamentId: string, nextDeadline: Date | null): Promise<void> {
    if (!nextDeadline) return this.unplan(tournamentId);
    if (!this.scheduler.available()) return; // traitement avant génération ou administrateur
    try {
      await this.scheduler.schedule(tournamentId, CHECK_IN_LIMITS.fallbackIntervalMs, nextDeadline);
    } catch {
      this.logger.warn({ event: "checkin.schedule_failed", tournamentId });
    }
  }

  private async unplan(tournamentId: string): Promise<void> {
    try {
      await this.scheduler.unschedule(tournamentId);
    } catch {
      this.logger.warn({ event: "checkin.unschedule_failed", tournamentId });
    }
  }

  // --- Contrôles ----------------------------------------------------------------------------

  private async lockEditable(
    tx: CheckInTransaction,
    tournamentId: string,
  ): Promise<RegistrationTournament> {
    const t = await tx.lockTournament(tournamentId);
    if (!t) throw tournamentNotFound();
    if (isImported(t)) throw imported();
    return t;
  }

  private async info(tx: CheckInTransaction, tournamentId: string): Promise<TeamTournament> {
    const info = await tx.teamTournament(tournamentId);
    if (!info) throw tournamentNotFound();
    return info;
  }

  /** Mon inscription : la mienne en solo, celle de mon équipe sinon. 404 si je n'en ai pas. */
  private async findSubject(
    tx: CheckInTransaction,
    t: RegistrationTournament,
    user: AuthUser,
  ): Promise<Omit<Subject, "t"> & { t: RegistrationTournament }> {
    const info = await this.info(tx, t.id);
    let team: StoredTeam | null = null;
    let registration: StoredRegistration | null;
    if (isSolo(info)) {
      registration = await tx.findByUser(t.id, user.id);
      if (registration?.teamId) team = await tx.findTeam(registration.teamId);
    } else {
      team = await tx.teamOfUser(t.id, user.id);
      registration = team
        ? await tx.registrationOfTeam(team.id)
        : await tx.findByUser(t.id, user.id);
    }
    if (!registration) throw notRegistered();
    // Solo : c'est mon inscription. Équipe : le capitaine agit pour elle (l'inscription le suit)
    const isCaptain =
      isSolo(info) || (team ? team.captainId === user.id : registration.userId === user.id);
    return { t, info, registration, team, isCaptain };
  }

  private async lockSubject(
    tx: CheckInTransaction,
    tournamentId: string,
    user: AuthUser,
  ): Promise<Subject> {
    const t = await this.lockEditable(tx, tournamentId);
    if (!t.checkIn) throw notConfigured();
    const found = await this.findSubject(tx, t, user);
    if (!found.isCaptain) throw notCaptain();
    return { ...found, t: { ...t, checkIn: t.checkIn } };
  }

  /** Toutes les conditions d'un check-in, dans l'ordre ; lève la première qui manque. */
  private async assertCanAct(tx: CheckInTransaction, s: Subject, now: Date): Promise<void> {
    const { registration, t } = s;
    if (registration.status !== "accepted") throw notAccepted(registration.status);
    if (await tx.isGenerated(t.id)) throw frozen();
    const window = checkInWindow(registration, t.checkIn, now);
    if (window === "not_yet_open") throw notOpenYet(t.checkIn.opensAt);
    if (window === "deadline_passed") throw deadlinePassed(deadlineOf(registration, t.checkIn));
    if (registration.teamId) await this.assertComplete(tx, registration.teamId, s.info);
  }

  private async assertComplete(
    tx: CheckInTransaction,
    teamId: string,
    info: TeamTournament,
  ): Promise<void> {
    const roster = validateRoster(rosterOf(await tx.members(teamId)), info);
    if (!roster.complete) throw rosterIncomplete(roster.missingStarters, roster.issues);
  }

  private pendingOf(registration: StoredRegistration, checkIn: CheckInSettings): PendingCheckIn {
    return {
      registrationId: registration.id,
      teamId: registration.teamId,
      deadline: deadlineOf(registration, checkIn),
      isReplacement: isReplacement(registration),
    };
  }

  // --- Vues ---------------------------------------------------------------------------------

  private async publicView(
    tx: CheckInTransaction,
    t: RegistrationTournament,
    now: Date,
  ): Promise<CheckInPublicView> {
    const rows = await tx.registrationsWithStatus(t.id, ["accepted", "no_show"]);
    const accepted = rows.filter((r) => r.status === "accepted");
    return {
      tournamentId: t.id,
      state: checkInState(t.checkIn, now),
      window: windowView(t.checkIn),
      startsAt: t.startsAt,
      expected: accepted.length,
      checkedIn: accepted.filter((r) => r.checkedInAt).length,
      pendingReplacements: t.checkIn
        ? accepted.filter(
            (r) => !r.checkedInAt && isReplacement(r) && before(now, deadlineOf(r, t.checkIn!)),
          ).length
        : 0,
      noShow: rows.length - accepted.length,
    };
  }

  private async myView(
    tx: CheckInTransaction,
    s: Omit<Subject, "t"> & { t: RegistrationTournament },
    now: Date,
  ): Promise<MyCheckInView> {
    const { t, registration } = s;
    const blockers = await this.blockers(tx, s, now);
    const accepted = registration.status === "accepted";
    const checkedIn = accepted && Boolean(registration.checkedInAt);
    const canCancel =
      checkedIn &&
      s.isCaptain &&
      t.checkIn !== null &&
      t.checkIn !== undefined &&
      checkInWindow(registration, t.checkIn, now) === "ok" &&
      !(await tx.isGenerated(t.id));
    return {
      tournamentId: t.id,
      state: checkInState(t.checkIn, now),
      window: windowView(t.checkIn),
      registrationId: registration.id,
      teamId: registration.teamId,
      status: registration.status,
      checkedIn,
      checkedInAt: checkedIn ? (registration.checkedInAt ?? null) : null,
      deadline: accepted && t.checkIn ? deadlineOf(registration, t.checkIn) : null,
      isReplacement: accepted && isReplacement(registration),
      isCaptain: s.isCaptain,
      canCheckIn: !checkedIn && blockers.length === 0,
      canCancel,
      blockers: checkedIn ? [] : blockers,
    };
  }

  private async blockers(
    tx: CheckInTransaction,
    s: Omit<Subject, "t"> & { t: RegistrationTournament },
    now: Date,
  ): Promise<CheckInBlocker[]> {
    const { t, registration } = s;
    const list: CheckInBlocker[] = [];
    if (!t.checkIn) {
      return [{ code: "not_configured", message: "Ce tournoi n'a pas de check-in." }];
    }
    if (await tx.isGenerated(t.id)) {
      list.push({ code: "frozen", message: "Les matchs sont générés : le check-in est terminé." });
    }
    if (!s.isCaptain) {
      list.push({
        code: "not_captain",
        message: "Seul le capitaine fait (ou annule) le check-in de l'équipe.",
      });
    }
    if (registration.status !== "accepted") {
      list.push({
        code: registration.status === "no_show" ? "no_show" : "not_accepted",
        message: statusMessage(registration.status),
      });
      return list;
    }
    const window = checkInWindow(registration, t.checkIn, now);
    if (window === "not_yet_open") {
      list.push({
        code: "not_yet_open",
        message: `Le check-in ouvre le ${t.checkIn.opensAt.toISOString()}.`,
      });
    } else if (window === "deadline_passed") {
      list.push({
        code: "deadline_passed",
        message: `Échéance atteinte le ${deadlineOf(registration, t.checkIn).toISOString()}.`,
      });
    }
    if (registration.teamId) {
      const roster = validateRoster(rosterOf(await tx.members(registration.teamId)), s.info);
      if (!roster.complete) {
        list.push({
          code: "roster_incomplete",
          message:
            roster.missingStarters > 0
              ? `Il manque ${roster.missingStarters} titulaire${roster.missingStarters > 1 ? "s" : ""} pour faire le check-in.`
              : "La composition de l'équipe n'est pas valide.",
          missingStarters: roster.missingStarters,
          issues: roster.issues,
        });
      }
    }
    return list;
  }

  private async reportView(
    tx: CheckInTransaction,
    t: RegistrationTournament,
    now: Date,
  ): Promise<CheckInReportView> {
    const info = await this.info(tx, t.id);
    const rows = await tx.registrationsWithStatus(t.id, ["accepted", "no_show"]);
    const counts = await tx.counts(t.id);
    const replacedBy = new Map<string, string>();
    for (const r of await tx.registrationsWithStatus(t.id, ["accepted", "no_show", "waitlisted"])) {
      if (r.replacesRegistrationId) replacedBy.set(r.replacesRegistrationId, r.id);
    }
    const teams = await tx.teamsWithMembers(rows.flatMap((r) => (r.teamId ? [r.teamId] : [])));
    const out: CheckInReportRow[] = [];
    for (const r of rows) {
      const loaded = r.teamId ? teams.get(r.teamId) : undefined;
      const team = loaded?.team ?? null;
      const members = loaded?.members ?? [];
      const deadline = t.checkIn ? deadlineOf(r, t.checkIn) : null;
      out.push({
        registrationId: r.id,
        teamId: r.teamId,
        teamName: team?.name ?? null,
        members: members.map((m) => m.displayName),
        status: r.status,
        state: this.reportState(r, deadline, replacedBy.has(r.id), now),
        checkedInAt: r.checkedInAt ?? null,
        deadline: r.status === "accepted" ? deadline : null,
        isReplacement: isReplacement(r),
        complete: r.teamId ? validateRoster(rosterOf(members), info).complete : true,
        noShowAt: r.noShowAt ?? null,
        replaces: r.replacesRegistrationId ?? null,
        replacedBy: replacedBy.get(r.id) ?? null,
      });
    }
    // Équipes importées par fichier (#47) : lignes présentes seulement s'il y en a
    for (const team of await tx.importedTeams(t.id)) out.push(importedRow(team));
    return {
      tournamentId: t.id,
      state: checkInState(t.checkIn, now),
      window: windowView(t.checkIn),
      startsAt: t.startsAt,
      capacity: t.capacity,
      freePlaces: freePlaces(t.capacity, counts.accepted),
      waitlisted: counts.waitlisted,
      rows: out,
    };
  }

  private reportState(
    r: StoredRegistration,
    deadline: Date | null,
    replaced: boolean,
    now: Date,
  ): ReportState {
    if (r.status === "no_show") return replaced ? "replaced" : "no_show";
    if (r.checkedInAt) return "confirmed";
    if (deadline && !before(now, deadline)) return "absent";
    return isReplacement(r) ? "pending_replacement" : "awaiting";
  }

  private settingsJson(settings: CheckInSettingsInput) {
    return {
      opensAt: settings.opensAt.toISOString(),
      closesAt: settings.closesAt.toISOString(),
      graceMinutes: settings.graceMinutes,
    };
  }
}

/** Ligne du rapport pour une équipe importée par fichier (#47) : sans inscription ni échéance. */
function importedRow(team: ImportedTeamCheckIn): CheckInReportRow {
  return {
    registrationId: null,
    teamId: team.id,
    teamName: team.name,
    members: [],
    status: "accepted",
    state: team.checkedIn ? "confirmed" : "awaiting",
    checkedInAt: null,
    deadline: null,
    isReplacement: false,
    complete: true,
    noShowAt: null,
    replaces: null,
    replacedBy: null,
    origin: "import",
  };
}
