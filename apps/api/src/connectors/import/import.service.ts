/**
 * Service d'import, INDÉPENDANT de la source : modèle normalisé (`ImportedTournament`) → base,
 * dans UNE transaction. Il ne connaît que l'interface `TournamentConnector` : un nouveau
 * connecteur passe par ici sans rien y changer.
 *
 * Règles :
 * - un événement à la fois, à la demande d'un administrateur ; tournoi en lecture seule ;
 * - aucun utilisateur ni membre d'équipe créé : une équipe porte le nom public reçu, rien d'autre ;
 * - un `ResultEvent` IMPORTED par match terminé, charge utile NORMALISÉE (identifiants d'équipes,
 *   scores, manches) et jamais la réponse brute ; puis le recalcul habituel
 *   (`StageRecomputeService.recompute`), l'unique chemin d'écriture de l'état dérivé ;
 * - un match commencé ou terminé à la source n'est jamais ouvert aux pronostics : sans date de
 *   début à la source, il prend l'heure du serveur (horloge injectée) ;
 * - audit « tournament.imported » avec des comptes, sans aucun pseudo.
 */
import { Injectable } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { AuditService } from "../../audit/audit.service";
import { Clock } from "../../common/clock";
import { StageRecomputeService, toJson } from "../../matches/stage-recompute.service";
import {
  AlreadyImportedError,
  ImportTooLargeError,
  NotConfiguredError,
  toHttpError,
} from "../connector.errors";
import { ConnectorRegistry } from "../connector.registry";
import type {
  ConnectorPreview,
  ConnectorSearchPage,
  ConnectorWarning,
  ImportedTournament,
  TournamentConnector,
} from "../connector.types";
import {
  DEFAULT_IMPORT_LIMITS,
  normalizePage,
  normalizeSearchName,
  tooLargeMessage,
} from "../import.limits";
import { sourceAttribution } from "../source-attribution";
import { MAX_STAT_CHOICES, STAT_KEYS } from "../startgg/startgg.mapper";
import { matchRow, resultPayload, stageSettings } from "./import.mapping";
import {
  DuplicateImportError,
  ImportRepository,
  type ImportTransaction,
} from "./import.repository";

export interface ImportCounts {
  stages: number;
  participants: number;
  matches: number;
  games: number;
  results: number;
}

export interface ImportResultView {
  tournamentId: string;
  source: string;
  sourceUrl: string | null;
  attribution: string;
  counts: ImportCounts;
  warnings: ConnectorWarning[];
}

export interface ConnectorInfo {
  id: string;
  label: string;
  homepage: string;
  configured: boolean;
}

const UNKNOWN_GAME = "Jeu non précisé";

/** Exceptions de connecteur → réponses HTTP (400, 404, 409, 413, 502, 503). */
async function http<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toHttpError(error);
  }
}

@Injectable()
export class ImportService {
  constructor(
    private readonly registry: ConnectorRegistry,
    private readonly repository: ImportRepository,
    private readonly recomputer: StageRecomputeService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** Connecteurs disponibles ; `configured` dit seulement si un jeton est présent. */
  list(): ConnectorInfo[] {
    return this.registry.list().map((c) => ({
      id: c.id,
      label: c.label,
      homepage: c.homepage,
      configured: c.isConfigured(),
    }));
  }

  /** Recherche par nom. Le résultat n'est ni stocké ni journalisé (conditions d'utilisation). */
  search(connectorId: string, rawName: unknown, rawPage: unknown): Promise<ConnectorSearchPage> {
    return http(async () => {
      const connector = this.configured(connectorId);
      return connector.search(normalizeSearchName(rawName), normalizePage(rawPage));
    });
  }

  /** Aperçu d'une URL ou d'une référence, sans rien écrire. */
  resolve(
    connectorId: string,
    input: { url: string } | { reference: string },
  ): Promise<ConnectorPreview> {
    return http(async () => {
      const connector = this.configured(connectorId);
      const preview = await connector.resolve(input);
      if (preview.selected) {
        preview.selected.alreadyImportedTournamentId = await this.repository.findBySource(
          connector.source,
          preview.selected.event.externalId,
        );
      }
      return preview;
    });
  }

  /** Importe UN événement. @throws 409 s'il est déjà importé (re-synchronisation : #57). */
  import(connectorId: string, reference: string, actor: AuthUser): Promise<ImportResultView> {
    return http(async () => {
      const connector = this.configured(connectorId);
      const data = await connector.fetchEvent(reference, {
        onIdentified: async (externalId) => {
          const existing = await this.repository.findBySource(connector.source, externalId);
          if (existing) throw new AlreadyImportedError(existing);
        },
      });
      this.checkLimits(data);
      try {
        return await this.repository.transaction((tx) => this.write(tx, connector, data, actor));
      } catch (error) {
        if (error instanceof DuplicateImportError) {
          // Deux imports simultanés : la contrainte d'unicité n'en laisse passer qu'un
          const existing = await this.repository.findBySource(connector.source, data.externalId);
          throw new AlreadyImportedError(existing ?? "");
        }
        throw error;
      }
    });
  }

  private configured(connectorId: string): TournamentConnector {
    const connector = this.registry.get(connectorId);
    if (!connector.isConfigured()) throw new NotConfiguredError(connector.label);
    return connector;
  }

  /** Plafonds vérifiés aussi ici : un connecteur tiers pourrait ne pas les appliquer. */
  private checkLimits(data: ImportedTournament): void {
    const limits = DEFAULT_IMPORT_LIMITS;
    if (data.participants.length > limits.maxParticipants) {
      throw new ImportTooLargeError(
        tooLargeMessage("inscrits", data.participants.length, limits.maxParticipants),
      );
    }
    const matches = data.stages.reduce((n, s) => n + s.matches.length, 0);
    if (matches > limits.maxMatches) {
      throw new ImportTooLargeError(tooLargeMessage("sets", matches, limits.maxMatches));
    }
  }

  private async write(
    tx: ImportTransaction,
    connector: TournamentConnector,
    data: ImportedTournament,
    actor: AuthUser,
  ): Promise<ImportResultView> {
    const now = this.clock.now();
    const warnings = [...data.warnings];

    // Jeu : même nom (casse ignorée) ou nouveau ; statistiques CHOICE utiles aux Pick'em
    const game = await tx.findOrCreateGame(data.game.name ?? UNKNOWN_GAME);
    const drafts = [
      ...(data.game.characters.length > 0
        ? STAT_KEYS.characters.map((key, i) => ({
            key,
            label: `Personnage (emplacement ${i + 1})`,
            choices: data.game.characters,
          }))
        : []),
      ...(data.game.maps.length > 0
        ? [{ key: STAT_KEYS.map, label: "Carte", choices: data.game.maps }]
        : []),
    ];
    const skipped = await tx.ensureChoiceStatistics(game.id, drafts, MAX_STAT_CHOICES);
    for (const key of skipped) {
      warnings.push({
        code: "stat_conflict",
        message: `Statistique « ${key} » déjà définie autrement pour ce jeu : valeurs non importées.`,
      });
    }
    const statsAllowed = new Set(drafts.map((d) => d.key).filter((k) => !skipped.includes(k)));

    const startsAt = data.startsAt ?? now;
    const endsAt = data.endsAt && data.endsAt >= startsAt ? data.endsAt : startsAt;
    const sourceUrl = connector.sourceUrl(data.sourceSlug);
    const tournamentId = await tx.createTournament({
      // Noms conservés tels que reçus (tournoi et événement)
      name: `${data.tournamentName} – ${data.eventName}`,
      gameId: game.id,
      source: data.source,
      externalId: data.externalId,
      sourceSlug: data.sourceSlug,
      startsAt,
      endsAt,
      location: data.location ?? "ONLINE",
      teamSize: data.teamSize ?? 1,
      capacity: Math.max(1, data.participants.length),
      description:
        `Données provenant de ${connector.label}` + (sourceUrl ? ` : ${sourceUrl}` : "."),
    });
    if (data.location === null) {
      warnings.push({
        code: "location_default",
        message: "Lieu inconnu : « en ligne » par défaut.",
      });
    }

    const teams = await tx.createTeams(
      tournamentId,
      data.participants.map((p) => ({ externalId: p.externalId, name: p.name, seed: p.seed })),
    );
    const teamOf = (ref: string | null) => (ref === null ? null : (teams.get(ref) ?? null));

    const counts: ImportCounts = {
      stages: 0,
      participants: teams.size,
      matches: 0,
      games: 0,
      results: 0,
    };
    const lastOrder = Math.max(0, ...data.stages.map((s) => s.order));
    for (const stage of data.stages) {
      const settings = stageSettings(stage, data, lastOrder, teamOf);
      const stageId = await tx.createStage(tournamentId, {
        order: stage.order,
        format: stage.format,
        externalId: stage.externalId,
        settings: toJson(settings),
      });
      if (!(await tx.matches.lockStage(stageId))) throw new Error("Étape importée introuvable.");
      counts.stages += 1;

      const rows = stage.matches.map((m) => matchRow(m, teamOf, now, warnings));
      const ids = await tx.createMatches(stageId, rows);
      counts.matches += rows.length;

      for (const m of stage.matches) {
        const payload = resultPayload(m, teamOf, statsAllowed);
        const matchId = ids.get(m.externalId);
        if (!payload || !matchId) continue;
        await tx.matches.createResultEvent({
          matchId,
          actorId: actor.id,
          type: "IMPORTED",
          source: data.source,
          createdAt: now,
          payload: toJson(payload),
        });
        counts.results += 1;
        counts.games += payload.games.length;
      }

      // État dérivé (statuts, scores, manches, points) : le même recalcul que partout ailleurs
      await this.recomputer.recompute(tx.matches, stageId, stage.format, {
        actorId: actor.id,
        eventId: null,
      });
    }

    const result: ImportResultView = {
      tournamentId,
      ...(sourceAttribution(
        data.source === "STARTGG" ? "startgg" : "file_import",
        data.sourceSlug,
        this.registry,
      ) as { source: string; sourceUrl: string | null; attribution: string }),
      counts,
      warnings: dedupe(warnings),
    };
    await this.audit.record(
      {
        actorId: actor.id,
        action: "tournament.imported",
        target: `tournament:${tournamentId}`,
        // Comptes et identifiants techniques seulement : aucun pseudo, aucun nom
        after: toJson({
          source: data.source,
          connector: connector.id,
          externalId: data.externalId,
          counts,
          warnings: result.warnings.length,
        }),
      },
      tx.db,
    );
    return result;
  }
}

function dedupe(warnings: ConnectorWarning[]): ConnectorWarning[] {
  const seen = new Set<string>();
  return warnings.filter((w) => {
    const key = `${w.code}|${w.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
