/**
 * Application d'un instantané de la source à un tournoi importé (#57), en UNE transaction, par
 * le même chemin que l'import (#56) : mêmes règles de ligne de match et de résultat
 * (`import.mapping.ts`), mêmes tables (`ImportTransaction`), `ResultEvent` en ajout seul, puis
 * `StageRecomputeService.recompute`, l'unique chemin d'écriture de l'état dérivé (statuts,
 * scores, manches, points des pronostics, invalidations tracées comme dans #49).
 *
 * Tout est calculé avant d'écrire : un instantané identique ne produit AUCUNE écriture.
 * Règles (docs/connectors/sync.md) :
 * - un match commencé ou fini ne se rouvre jamais aux pronostics (#54) ; sans heure de début
 *   à la source, l'heure du serveur ; un statut ne recule jamais ;
 * - résultat nouveau ou modifié : `SYNCED` ; résultat retiré par la source : `VOIDED` ;
 * - set supprimé : supprimé s'il n'a ni pronostic ni résultat, sinon gardé, marqué et fermé ;
 * - participant retiré : nom remplacé par une valeur neutre, ligne gardée (pronostics) ;
 *   un participant anonymisé (#56) n'est jamais renommé par la source.
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import {
  getPredictionLock,
  replayResultEvents,
  type ResultPayload,
  type StatDefinitionInput,
} from "@lislestart/engine";
import { Clock } from "../common/clock";
import type {
  ConnectorUpdates,
  ConnectorWarning,
  ImportedTournament,
} from "../connectors/connector.types";
import {
  matchRow,
  resultPayload,
  sameJsonValue,
  stageSettings,
  STARTED,
  type ResultSource,
} from "../connectors/import/import.mapping";
import {
  ImportRepository,
  type ImportTransaction,
  type ImportedMatchPatch,
  type NewImportedMatch,
  type SyncedTournamentState,
} from "../connectors/import/import.repository";
import { ANONYMIZED_PREFIX } from "../connectors/import/imported-tournaments.service";
import { MAX_STAT_CHOICES, STAT_KEYS } from "../connectors/startgg/startgg.mapper";
import type { MatchStatusName, StoredSlot } from "../matches/matches.repository";
import { nextEventDate, StageRecomputeService, toJson } from "../matches/stage-recompute.service";

export const REMOVED_PREFIX = "Participant retiré";

/** Au-delà de cette part d'éléments disparus d'un coup, on suppose une réponse incomplète. */
const SUSPICIOUS_REMOVAL_RATIO = 0.5;

export interface ApplyCounts {
  teamsCreated: number;
  teamsUpdated: number;
  teamsRemoved: number;
  stagesCreated: number;
  matchesCreated: number;
  matchesUpdated: number;
  matchesDeleted: number;
  matchesKept: number;
  results: number;
  voided: number;
  invalidated: number;
}

export interface ApplyOutcome {
  /** false : instantané identique, aucune écriture. */
  changed: boolean;
  counts: ApplyCounts;
  /** Avertissements de la passe, sans pseudo. */
  warnings: ConnectorWarning[];
}

/** La passe légère a vu un set ou un inscrit inconnu : il faut une passe complète. */
export class FullPassNeeded extends Error {
  constructor(readonly reason: "unknown_set" | "unknown_participant") {
    super("Passe complète nécessaire.");
  }
}

const emptyCounts = (): ApplyCounts => ({
  teamsCreated: 0,
  teamsUpdated: 0,
  teamsRemoved: 0,
  stagesCreated: 0,
  matchesCreated: 0,
  matchesUpdated: 0,
  matchesDeleted: 0,
  matchesKept: 0,
  results: 0,
  voided: 0,
  invalidated: 0,
});

const RANK: Record<MatchStatusName, number> = {
  scheduled: 0,
  called: 1,
  live: 2,
  disputed: 2,
  done: 3,
  forfeit: 3,
};

type StateMatch = SyncedTournamentState["matches"][number];
type Op = () => Promise<void>;

/** Ce que la source veut pour un match existant, avant les règles de verrouillage. */
interface DesiredMatch {
  status: MatchStatusName;
  scheduledAt: Date | null;
  startedAt: Date | null;
  bestOf: number;
  slots: StoredSlot[];
  round?: number;
  number?: number;
  payload: ResultPayload | null;
  /** La source a terminé le set (même sans résultat exploitable). */
  sourceFinished: boolean;
}

@Injectable()
export class SyncApplier {
  constructor(
    private readonly repository: ImportRepository,
    private readonly recomputer: StageRecomputeService,
    private readonly clock: Clock,
  ) {}

  /** Passe complète : tout l'événement tel que la source le donne. */
  applySnapshot(
    tournamentId: string,
    data: ImportedTournament,
    options: { allowRemovals: boolean } = { allowRemovals: true },
  ): Promise<ApplyOutcome> {
    return this.repository.transaction(async (tx) => {
      const state = await this.begin(tx, tournamentId);
      const plan = new Plan(state, this.clock.now(), options.allowRemovals);
      plan.warnings.push(...data.warnings);
      await plan.prepare(tx, data.game.characters, data.game.maps);
      plan.tournament(tx, data);
      await plan.teams(tx, data);
      await plan.stages(tx, data);
      plan.matchesFull(tx, data);
      return this.finish(tx, plan);
    });
  }

  /** Passe légère : seulement les sets modifiés. @throws FullPassNeeded */
  applyUpdates(tournamentId: string, updates: ConnectorUpdates): Promise<ApplyOutcome> {
    return this.repository.transaction(async (tx) => {
      const state = await this.begin(tx, tournamentId);
      const plan = new Plan(state, this.clock.now());
      plan.warnings.push(...updates.warnings);
      await plan.prepare(tx, updates.characters, updates.maps);
      plan.matchesLight(tx, updates);
      return this.finish(tx, plan);
    });
  }

  private async begin(tx: ImportTransaction, tournamentId: string) {
    // Verrou exclusif sur le tournoi : une seule écriture de synchronisation à la fois
    const locked = await tx.lockTournament(tournamentId);
    if (!locked || locked.source !== "STARTGG") {
      throw new NotFoundException("Tournoi importé introuvable.");
    }
    return tx.syncState(tournamentId);
  }

  private async finish(tx: ImportTransaction, plan: Plan): Promise<ApplyOutcome> {
    if (plan.ops.length === 0 && plan.events.length === 0) {
      return { changed: false, counts: plan.counts, warnings: dedupe(plan.warnings) };
    }
    for (const op of plan.ops) await op();

    // Événements de résultat (ajout seul), étape par étape, puis le recalcul habituel
    const stageIds = new Set([...plan.touchedStages, ...plan.events.map((e) => e.stageId)]);
    for (const stageId of stageIds) {
      if (!(await tx.matches.lockStage(stageId))) continue;
      const stage = await tx.matches.loadStage(stageId);
      if (!stage) continue;
      let createdAt = nextEventDate(stage.events, plan.now);
      for (const e of plan.events.filter((ev) => ev.stageId === stageId)) {
        await tx.matches.createResultEvent({
          matchId: e.matchId,
          actorId: null,
          type: e.payload ? "SYNCED" : "VOIDED",
          source: "STARTGG",
          createdAt,
          payload: toJson(e.payload ?? { reason: "Résultat retiré par la source." }),
        });
        createdAt = new Date(createdAt.getTime() + 1);
      }
      const out = await this.recomputer.recompute(tx.matches, stageId, stage.format, {
        actorId: null,
        eventId: null,
      });
      plan.counts.invalidated += out.invalidated.length;
    }
    if (plan.counts.invalidated > 0) {
      plan.warnings.push({
        code: "result_invalidated",
        message:
          `${plan.counts.invalidated} résultat(s) en aval remis à zéro après une correction de ` +
          "la source (tracé dans le journal d'audit).",
      });
    }
    return { changed: true, counts: plan.counts, warnings: dedupe(plan.warnings) };
  }
}

/** Plan d'écriture d'une passe : opérations calculées d'abord, exécutées ensuite. */
class Plan {
  readonly ops: Op[] = [];
  readonly events: { stageId: string; matchId: string; payload: ResultPayload | null }[] = [];
  readonly touchedStages = new Set<string>();
  readonly warnings: ConnectorWarning[] = [];
  readonly counts = emptyCounts();
  /** Référence de la source → équipe, après création des nouvelles équipes. */
  private teamIds = new Map<string, string>();
  private statsAllowed = new Set<string>();
  /** Phase de la source → étape (existante ou créée). */
  private stageIds = new Map<string, string>();
  private readonly effective: Map<string, ResultPayload>;

  constructor(
    private readonly state: SyncedTournamentState,
    readonly now: Date,
    /** false : données en partie tirées du cache, aucun retrait appliqué. */
    private readonly allowRemovals = true,
  ) {
    for (const t of state.teams) if (t.externalId) this.teamIds.set(t.externalId, t.id);
    for (const s of state.stages) if (s.externalId) this.stageIds.set(s.externalId, s.id);
    this.effective = new Map();
  }

  private teamOf = (ref: string | null): string | null =>
    ref === null ? null : (this.teamIds.get(ref) ?? null);

  /**
   * Statistiques CHOICE (personnages, cartes) : écrites seulement si un choix manque ; puis
   * résultat en vigueur de chaque match.
   */
  async prepare(tx: ImportTransaction, characters: string[], maps: string[]): Promise<void> {
    const drafts = [
      ...(characters.length > 0
        ? STAT_KEYS.characters.map((key, i) => ({
            key,
            label: `Personnage (emplacement ${i + 1})`,
            choices: characters,
          }))
        : []),
      ...(maps.length > 0 ? [{ key: STAT_KEYS.map, label: "Carte", choices: maps }] : []),
    ];
    const current = await tx.matches.statDefinitions(this.state.tournament.gameId);
    const missing = drafts.filter((d) => !covered(current, d.key, d.choices));
    if (missing.length > 0) {
      const skipped = await tx.ensureChoiceStatistics(
        this.state.tournament.gameId,
        missing,
        MAX_STAT_CHOICES,
      );
      for (const key of skipped) {
        this.warnings.push({
          code: "stat_conflict",
          message: `Statistique « ${key} » déjà définie autrement pour ce jeu : valeurs non importées.`,
        });
      }
    }
    const after =
      missing.length > 0 ? await tx.matches.statDefinitions(this.state.tournament.gameId) : current;
    const statKeys: string[] = [...STAT_KEYS.characters, STAT_KEYS.map];
    this.statsAllowed = new Set(
      after.filter((d) => d.kind === "CHOICE" && statKeys.includes(d.key)).map((d) => d.key),
    );
    await this.loadEffective(tx);
  }

  /** Résultat en vigueur de chaque match (historique rejoué, comme partout). */
  private async loadEffective(tx: ImportTransaction): Promise<void> {
    for (const stage of this.state.stages) {
      const snapshot = await tx.matches.loadStage(stage.id);
      if (!snapshot) continue;
      const { effective } = replayResultEvents(
        snapshot.events.map((e) => ({ ...e, occurredAt: e.createdAt })),
        { matchIds: snapshot.matches.map((m) => m.id) },
      );
      for (const { matchId, event } of effective) this.effective.set(matchId, event.payload);
    }
  }

  tournament(tx: ImportTransaction, data: ImportedTournament): void {
    const t = this.state.tournament;
    const name = `${data.tournamentName} – ${data.eventName}`;
    const startsAt = data.startsAt ?? t.startsAt;
    const endsAt = data.endsAt && data.endsAt >= startsAt ? data.endsAt : t.endsAt;
    const patch: { name?: string; sourceSlug?: string | null; startsAt?: Date; endsAt?: Date } = {};
    if (name !== t.name) patch.name = name;
    if (data.sourceSlug !== null && data.sourceSlug !== t.sourceSlug)
      patch.sourceSlug = data.sourceSlug;
    if (startsAt.getTime() !== t.startsAt.getTime()) patch.startsAt = startsAt;
    if (endsAt.getTime() !== t.endsAt.getTime()) patch.endsAt = endsAt;
    if (Object.keys(patch).length > 0) {
      this.ops.push(() => tx.updateTournament(t.id, patch));
    }
  }

  /** Participants : nouveaux, renommés (pseudo modifié à la source), retirés (C12). */
  async teams(tx: ImportTransaction, data: ImportedTournament): Promise<void> {
    const byExternal = new Map(
      this.state.teams.flatMap((t) => (t.externalId ? [[t.externalId, t] as const] : [])),
    );
    const incoming = new Set(data.participants.map((p) => p.externalId));
    const created = data.participants.filter((p) => !byExternal.has(p.externalId));

    for (const p of data.participants) {
      const team = byExternal.get(p.externalId);
      if (!team) continue;
      const anonymized = team.name.startsWith(ANONYMIZED_PREFIX);
      const patch: { name?: string; seed?: number | null; sourceRemovedAt?: Date | null } = {};
      if (!anonymized && team.name !== p.name) patch.name = p.name;
      if (team.seed !== p.seed) patch.seed = p.seed;
      if (team.sourceRemovedAt !== null) patch.sourceRemovedAt = null;
      if (Object.keys(patch).length > 0) {
        this.counts.teamsUpdated += 1;
        this.ops.push(() => tx.updateTeam(team.id, patch));
      }
    }

    const active = this.state.teams.filter((t) => t.externalId && t.sourceRemovedAt === null);
    const gone = this.allowRemovals ? active.filter((t) => !incoming.has(t.externalId!)) : [];
    if (gone.length > 0 && gone.length > active.length * SUSPICIOUS_REMOVAL_RATIO) {
      this.warnings.push({
        code: "suspicious_removal",
        message:
          `${gone.length} participant(s) absents de la source d'un coup : réponse peut-être ` +
          "incomplète, aucun retrait appliqué.",
      });
    } else {
      for (const team of gone) {
        const index = this.state.teams.findIndex((t) => t.id === team.id) + 1;
        this.counts.teamsRemoved += 1;
        this.ops.push(() =>
          tx.updateTeam(team.id, {
            name: `${REMOVED_PREFIX} ${index}`,
            sourceRemovedAt: this.now,
          }),
        );
      }
      if (gone.length > 0) {
        this.warnings.push({
          code: "participant_removed",
          message: `${gone.length} participant(s) retiré(s) à la source : nom remplacé, pronostics conservés.`,
        });
      }
    }

    if (created.length > 0) {
      this.counts.teamsCreated += created.length;
      // Créées tout de suite (dans la transaction) : les nouveaux matchs y font référence
      this.teamIds = await tx.createTeams(
        this.state.tournament.id,
        created.map((p) => ({ externalId: p.externalId, name: p.name, seed: p.seed })),
      );
      this.ops.push(async () => undefined); // marque la passe comme modifiante
    }
  }

  /** Phases : réglages mis à jour (structure, classement), phases ajoutées par la source. */
  async stages(tx: ImportTransaction, data: ImportedTournament): Promise<void> {
    const lastOrder = Math.max(0, ...data.stages.map((s) => s.order));
    let nextOrder = Math.max(0, ...this.state.stages.map((s) => s.order));
    for (const stage of data.stages) {
      const settings = stageSettings(stage, data, lastOrder, this.teamOf);
      const existing = this.state.stages.find((s) => s.externalId === stage.externalId);
      if (existing) {
        const merged = { ...existing.settings, ...settings };
        if (!sameJsonValue(merged, existing.settings)) {
          this.touchedStages.add(existing.id);
          this.ops.push(() => tx.updateStageSettings(existing.id, toJson(merged)));
        }
        if (existing.format !== stage.format) {
          this.warnings.push({
            code: "phase_format_changed",
            message: `Phase « ${stage.name} » : format changé à la source, structure conservée.`,
          });
        }
        continue;
      }
      nextOrder += 1;
      this.counts.stagesCreated += 1;
      const stageId = await tx.createStage(this.state.tournament.id, {
        order: nextOrder,
        format: stage.format,
        externalId: stage.externalId,
        settings: toJson(settings),
      });
      this.stageIds.set(stage.externalId, stageId);
      this.touchedStages.add(stageId);
      this.ops.push(async () => undefined);
      this.warnings.push({
        code: "phase_added",
        message: `Phase « ${stage.name} » ajoutée par la source.`,
      });
    }
  }

  /** Passe complète : création, mise à jour, renumérotation et retrait des matchs. */
  matchesFull(tx: ImportTransaction, data: ImportedTournament): void {
    const rowWarnings: ConnectorWarning[] = [];
    const seen = new Set<string>();
    const renumber: { match: StateMatch; round: number; number: number }[] = [];

    for (const stage of data.stages) {
      const stageId = this.stageIds.get(stage.externalId);
      if (!stageId) continue;
      const fresh: NewImportedMatch[] = [];
      for (const m of stage.matches) {
        seen.add(`${stageId}|${m.externalId}`);
        const row = matchRow(m, this.teamOf, this.now, rowWarnings);
        const existing = this.state.matches.find(
          (x) => x.stageId === stageId && x.externalId === m.externalId,
        );
        const payload = resultPayload(m, this.teamOf, this.statsAllowed);
        if (!existing) {
          fresh.push(row);
          if (payload) this.pendingNew.push({ stageId, externalId: m.externalId, payload });
          continue;
        }
        if (existing.round !== row.round || existing.number !== row.number) {
          renumber.push({ match: existing, round: row.round, number: row.number });
        }
        this.reconcile(tx, existing, {
          status: row.status,
          scheduledAt: row.scheduledAt,
          startedAt: row.startedAt,
          bestOf: row.bestOf,
          slots: row.slots.map((s, i) => ({ ...s, score: existing.slots[i]?.score ?? null })),
          payload,
          sourceFinished: m.status === "done" || m.status === "forfeit",
        });
      }
      if (fresh.length > 0) {
        this.counts.matchesCreated += fresh.length;
        this.touchedStages.add(stageId);
        this.creations.push({ stageId, rows: fresh });
      }
    }
    if (rowWarnings.length > 0) this.warnings.push(...rowWarnings);

    // Sets disparus de la source (C12)
    const active = this.state.matches.filter(
      (m) => m.externalId !== null && m.sourceRemovedAt === null,
    );
    const gone = this.allowRemovals
      ? active.filter((m) => !seen.has(`${m.stageId}|${m.externalId}`))
      : [];
    const restored = this.state.matches.filter(
      (m) => m.sourceRemovedAt !== null && seen.has(`${m.stageId}|${m.externalId}`),
    );
    for (const m of restored) {
      this.ops.push(() => tx.updateImportedMatch(m.id, { sourceRemovedAt: null }));
      this.warnings.push({ code: "set_restored", message: "Set de nouveau présent à la source." });
    }
    const suspicious = gone.length > 0 && gone.length > active.length * SUSPICIOUS_REMOVAL_RATIO;
    if (suspicious) {
      this.warnings.push({
        code: "suspicious_removal",
        message:
          `${gone.length} set(s) absents de la source d'un coup : réponse peut-être ` +
          "incomplète, aucun retrait appliqué.",
      });
    }
    const removals = suspicious ? [] : gone;

    // Ordre d'écriture (unicité tour + numéro par étape) : numéros temporaires négatifs, retraits,
    // numéros définitifs, puis créations
    let temp = Math.min(0, ...this.state.matches.map((m) => m.number)) - 1;
    for (const r of renumber) {
      const n = temp--;
      this.ops.push(() => tx.updateImportedMatch(r.match.id, { number: n }));
    }
    for (const m of removals) {
      this.touchedStages.add(m.stageId);
      if (m.predictions === 0 && m.events === 0) {
        this.counts.matchesDeleted += 1;
        this.ops.push(() => tx.deleteMatch(m.id));
      } else {
        // Gardé (pronostics ou historique) : marqué, fermé aux pronostics, numéro mis à l'écart ;
        // son résultat est retiré (VOIDED) : les points de ses pronostics repassent à null
        this.counts.matchesKept += 1;
        if (this.effective.has(m.id)) {
          this.counts.voided += 1;
          this.events.push({ stageId: m.stageId, matchId: m.id, payload: null });
        }
        const n = temp--;
        this.ops.push(() =>
          tx.updateImportedMatch(m.id, {
            sourceRemovedAt: this.now,
            startedAt: m.startedAt ?? this.now,
            number: n,
          }),
        );
      }
    }
    if (removals.length > 0) {
      this.warnings.push({
        code: "set_removed",
        message:
          `${removals.length} set(s) supprimé(s) à la source : ` +
          `${this.counts.matchesDeleted} retiré(s), ${this.counts.matchesKept} conservé(s) car ` +
          "ils ont des pronostics ou des résultats (fermés aux pronostics).",
      });
    }
    for (const r of renumber) {
      this.ops.push(() => tx.updateImportedMatch(r.match.id, { round: r.round, number: r.number }));
    }
    for (const c of this.creations) {
      this.ops.push(async () => {
        const ids = await tx.createMatches(c.stageId, c.rows);
        for (const p of this.pendingNew.filter((x) => x.stageId === c.stageId)) {
          const matchId = ids.get(p.externalId);
          if (matchId) this.events.push({ stageId: c.stageId, matchId, payload: p.payload });
        }
      });
    }
    // Les événements des nouveaux matchs sont ajoutés à l'exécution : compter dès maintenant
    this.counts.results += this.pendingNew.length;
  }

  private readonly creations: { stageId: string; rows: NewImportedMatch[] }[] = [];
  private readonly pendingNew: { stageId: string; externalId: string; payload: ResultPayload }[] =
    [];

  /** Passe légère : seulement des matchs connus. @throws FullPassNeeded */
  matchesLight(tx: ImportTransaction, updates: ConnectorUpdates): void {
    for (const u of updates.matches) {
      const existing = this.state.matches.find((m) => m.externalId === u.externalId);
      if (!existing || existing.sourceRemovedAt !== null) throw new FullPassNeeded("unknown_set");
      if (u.unknownEntrant) throw new FullPassNeeded("unknown_participant");
      const participants = u.participantRefs.map(this.teamOf);
      const seedOf = (teamId: string | null) =>
        this.state.teams.find((t) => t.id === teamId)?.seed ?? null;
      const slots = existing.slots.map((slot, i) =>
        slot.participantId === participants[i]
          ? slot
          : {
              ...slot,
              participantId: participants[i] ?? null,
              seed: seedOf(participants[i] ?? null),
            },
      );
      const source: ResultSource = {
        status: u.status,
        winnerRef: u.winnerRef,
        gamesWon: u.gamesWon,
        games: u.games,
        participantRefs: u.participantRefs,
      };
      const payload = resultPayload(source, this.teamOf, this.statsAllowed);
      const finished = u.status === "done" || u.status === "forfeit";
      const status: MatchStatusName = finished && !payload ? "live" : u.status;
      if (finished && !payload) {
        this.warnings.push({
          code: "result_missing",
          message: "Set terminé sans résultat exploitable : gardé « en cours ».",
        });
      }
      this.reconcile(tx, existing, {
        status,
        scheduledAt: u.scheduledAt,
        startedAt: STARTED.includes(status) ? (u.startedAt ?? this.now) : u.startedAt,
        bestOf: u.bestOf,
        slots,
        payload,
        sourceFinished: finished,
      });
    }
  }

  /** Un match existant : champs, verrouillage (#54) et résultat. */
  private reconcile(tx: ImportTransaction, current: StateMatch, desired: DesiredMatch): void {
    const effective = this.effective.get(current.id) ?? null;
    const patch: ImportedMatchPatch = {};

    // Résultat : nouveau ou modifié → SYNCED ; retiré par la source → VOIDED
    let event: ResultPayload | null | undefined;
    if (desired.payload) {
      if (!effective || !sameJsonValue(effective, desired.payload)) event = desired.payload;
    } else if (effective && !desired.sourceFinished) {
      event = null;
    } else if (effective && desired.sourceFinished) {
      // Terminé à la source sans résultat lisible : on garde le résultat connu
      this.warnings.push({
        code: "result_unreadable",
        message: "Résultat illisible à la source : le résultat déjà connu est conservé.",
      });
    }

    // Statut : jamais de recul ; un résultat retiré laisse le match « en cours » (il a commencé)
    let status = desired.status;
    if (event === null) status = RANK[status] >= RANK.live ? status : "live";
    else if (event === undefined && RANK[current.status] > RANK[status]) status = current.status;
    if (
      event === undefined &&
      effective &&
      (current.status === "done" || current.status === "forfeit")
    ) {
      status = current.status;
    }

    // Début : jamais effacé ; commencé sans heure à la source → heure du serveur
    let startedAt = current.startedAt ?? desired.startedAt;
    if (startedAt === null && STARTED.includes(status)) startedAt = this.now;
    const lockOf = (m: {
      status: MatchStatusName;
      startedAt: Date | null;
      scheduledAt: Date | null;
    }) =>
      getPredictionLock({
        scope: "match",
        now: this.now,
        match: {
          status: m.status,
          startedAt: m.startedAt,
          scheduledAt: m.scheduledAt,
          slots: current.slots,
        },
      }).open;
    const wasOpen = lockOf(current);
    if (
      !wasOpen &&
      startedAt === null &&
      lockOf({ status, startedAt, scheduledAt: desired.scheduledAt })
    ) {
      // La source revient en arrière (date repoussée…) : le match reste fermé aux pronostics
      startedAt = this.now;
    }

    if (status !== current.status) patch.status = status;
    if (!sameDate(desired.scheduledAt, current.scheduledAt))
      patch.scheduledAt = desired.scheduledAt;
    if (!sameDate(startedAt, current.startedAt)) patch.startedAt = startedAt;
    if (desired.bestOf !== current.bestOf) patch.bestOf = desired.bestOf;
    if (!sameJsonValue(desired.slots, current.slots)) patch.slots = desired.slots;

    if (Object.keys(patch).length > 0) {
      this.counts.matchesUpdated += 1;
      this.touchedStages.add(current.stageId);
      this.ops.push(() => tx.updateImportedMatch(current.id, patch));
    }
    if (event !== undefined) {
      if (event) this.counts.results += 1;
      else this.counts.voided += 1;
      this.events.push({ stageId: current.stageId, matchId: current.id, payload: event });
    }
    if (event === null) {
      this.warnings.push({
        code: "result_voided_by_source",
        message: "Résultat retiré par la source : points des pronostics remis en attente.",
      });
    } else if (event && effective) {
      this.warnings.push({
        code: "result_corrected_by_source",
        message: "Résultat corrigé par la source : nouvel événement ajouté à l'historique.",
      });
    }
  }
}

function covered(defs: readonly StatDefinitionInput[], key: string, choices: string[]): boolean {
  const def = defs.find((d) => d.key === key);
  if (!def) return false;
  if (def.kind !== "CHOICE") return true; // conflit : rien à écrire (avertissement à l'import)
  return def.choices.length >= MAX_STAT_CHOICES || choices.every((c) => def.choices.includes(c));
}

const sameDate = (a: Date | null, b: Date | null) =>
  (a === null && b === null) || (a !== null && b !== null && a.getTime() === b.getTime());

function dedupe(warnings: ConnectorWarning[]): ConnectorWarning[] {
  const seen = new Set<string>();
  return warnings.filter((w) => {
    const key = `${w.code}|${w.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
