/**
 * Tournois importés : lecture (avec la mention d'origine), purge et anonymisation (vie privée et
 * conservation, docs/connectors/guide.md). Réservé à l'administrateur (contrôleur).
 *
 * Purge : supprime en UNE transaction le tournoi et toutes ses données (phases, équipes, matchs,
 * manches, événements de résultat, pronostics, Pick'em). Exception assumée à l'ajout seul des
 * `ResultEvent` : l'obligation de supprimer les données importées prime. Le journal d'audit,
 * lui, est conservé (trigger d'ajout seul) et ne contient que des comptes.
 *
 * Anonymisation : un pseudo n'apparaît que dans `Team.name` (les emplacements des matchs et les
 * charges utiles des événements ne contiennent que des identifiants d'équipe) ; il est remplacé
 * par une valeur neutre, sans être recopié nulle part.
 */
import { ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { AuthUser, Source } from "@lislestart/shared";
import { AuditService } from "../../audit/audit.service";
import { toJson } from "../../matches/stage-recompute.service";
import { ConnectorRegistry } from "../connector.registry";
import { sourceAttribution, type AttributionFields } from "../source-attribution";
import { ImportRepository, type PurgeCounts } from "./import.repository";
import { SOURCE_DATA_HOOKS, type SourceDataHooks } from "./source-data-hooks";

export const ANONYMIZED_PREFIX = "Participant anonymisé";

export interface ImportedTournamentView extends AttributionFields {
  id: string;
  name: string;
  externalId: string | null;
  readOnly: boolean;
  isPublic: boolean;
  startsAt: string;
  endsAt: string;
  location: "online" | "onsite" | "mixed";
  teamSize: number;
  capacity: number;
  game: { id: string; name: string };
  stages: (AttributionFields & {
    id: string;
    order: number;
    name: string | null;
    format: string;
    groups: { label: string; teamIds: string[] }[];
  })[];
  participants: { id: string; name: string; seed: number | null }[];
  /** Classement final de l'événement s'il était disponible à la source. */
  standings: (AttributionFields & { teamId: string; name: string; placement: number })[];
}

export interface PurgeView {
  tournamentId: string;
  deleted: PurgeCounts;
}

export interface AnonymizeView {
  teamId: string;
  name: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const notFound = () => new NotFoundException("Tournoi importé introuvable.");

const toSource = (source: "STARTGG" | "FILE_IMPORT"): Source =>
  source === "STARTGG" ? "startgg" : "file_import";

@Injectable()
export class ImportedTournamentsService {
  constructor(
    private readonly repository: ImportRepository,
    private readonly audit: AuditService,
    @Optional()
    @Inject(ConnectorRegistry)
    private readonly registry: ConnectorRegistry | null = null,
    @Optional()
    @Inject(SOURCE_DATA_HOOKS)
    private readonly hooks: SourceDataHooks | null = null,
  ) {}

  /** Après le COMMIT : vide le cache de la source (#57). Une panne du cache n'annule rien. */
  private async forget(externalId: string | null): Promise<void> {
    if (externalId) await this.hooks?.forgetEvent(externalId).catch(() => undefined);
  }

  async get(id: string): Promise<ImportedTournamentView> {
    const t = await this.repository.findImported(id);
    if (!t) throw notFound();
    const attribution = sourceAttribution(toSource(t.source), t.sourceSlug, this.registry);
    const names = new Map(t.teams.map((team) => [team.id, team.name]));
    const last = t.stages.at(-1);
    const rawStandings =
      last && Array.isArray(last.settings.standings) ? last.settings.standings : [];
    return {
      id: t.id,
      name: t.name,
      externalId: t.externalId,
      readOnly: t.readOnly,
      isPublic: t.isPublic,
      startsAt: t.startsAt.toISOString(),
      endsAt: t.endsAt.toISOString(),
      location: t.location.toLowerCase() as ImportedTournamentView["location"],
      teamSize: t.teamSize,
      capacity: t.capacity,
      game: t.game,
      stages: t.stages.map((s) => ({
        id: s.id,
        order: s.order,
        name: typeof s.settings.name === "string" ? s.settings.name : null,
        format: s.format,
        groups: (Array.isArray(s.settings.groups) ? s.settings.groups : []).flatMap((g) =>
          isRecord(g) && typeof g.label === "string" && Array.isArray(g.teamIds)
            ? [
                {
                  label: g.label,
                  teamIds: g.teamIds.filter((x): x is string => typeof x === "string"),
                },
              ]
            : [],
        ),
        ...attribution,
      })),
      participants: t.teams,
      standings: rawStandings.flatMap((s) =>
        isRecord(s) && typeof s.teamId === "string" && typeof s.placement === "number"
          ? [
              {
                teamId: s.teamId,
                name: names.get(s.teamId) ?? "",
                placement: s.placement,
                ...attribution,
              },
            ]
          : [],
      ),
      ...attribution,
    };
  }

  /** Purge complète d'un tournoi importé, en une transaction, avec une trace sans pseudo. */
  async purge(id: string, actor: AuthUser): Promise<PurgeView> {
    let externalId: string | null = null;
    const view = await this.repository.transaction(async (tx) => {
      const t = await tx.lockTournament(id);
      if (!t) throw notFound();
      if (t.source === "INTERNAL") {
        throw new ConflictException(
          "Seuls les tournois importés se purgent ici ; un tournoi interne se gère dans le back-office.",
        );
      }
      const deleted = await tx.purgeCounts(id);
      externalId = t.externalId;
      await tx.deleteTournament(id);
      await this.audit.record(
        {
          actorId: actor.id,
          action: "tournament.purged",
          target: `tournament:${id}`,
          after: toJson({ source: t.source, externalId: t.externalId, deleted }),
        },
        tx.db,
      );
      return { tournamentId: id, deleted };
    });
    await this.forget(externalId);
    // Fichiers rattachés au tournoi supprimé (preuves de litige, #44) : une panne n'annule rien
    await this.hooks?.forgetTournament?.(id).catch(() => undefined);
    return view;
  }

  /** Remplace le pseudo d'un participant importé par une valeur neutre (idempotent). */
  async anonymize(tournamentId: string, teamId: string, actor: AuthUser): Promise<AnonymizeView> {
    let externalId: string | null = null;
    const view = await this.repository.transaction(async (tx) => {
      const t = await tx.lockTournament(tournamentId);
      if (!t) throw notFound();
      if (t.source === "INTERNAL") {
        throw new ConflictException(
          "Seuls les participants d'un tournoi importé s'anonymisent ici.",
        );
      }
      const teams = await tx.teams(tournamentId);
      const index = teams.findIndex((team) => team.id === teamId);
      if (index === -1) throw new NotFoundException("Participant introuvable dans ce tournoi.");
      const team = teams[index]!;
      externalId = t.externalId;
      const name = `${ANONYMIZED_PREFIX} ${index + 1}`;
      if (team.name === name) return { teamId, name };
      await tx.renameTeam(teamId, name);
      await this.audit.record(
        {
          actorId: actor.id,
          action: "participant.anonymized",
          target: `team:${teamId}`,
          // Ni l'ancien ni le nouveau nom : seulement de quoi retrouver l'opération
          after: toJson({ tournamentId, source: t.source }),
        },
        tx.db,
      );
      return { teamId, name };
    });
    await this.forget(externalId);
    return view;
  }
}
