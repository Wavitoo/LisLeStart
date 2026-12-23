/**
 * Connecteur start.gg : implémente `TournamentConnector` avec le client (limites de l'API), la
 * liste blanche des requêtes et le mapping pur. Il ne touche jamais à la base.
 *
 * Conditions d'utilisation (docs/connectors/guide.md) : import à la demande d'un administrateur,
 * un événement à la fois, requêtes minimales, aucun moissonnage, résultats de recherche jamais
 * stockés.
 */
import {
  ImportTooLargeError,
  InvalidReferenceError,
  NotConfiguredError,
  SourceNotFoundError,
} from "../connector.errors";
import type {
  ConnectorPreview,
  ConnectorSearchPage,
  ConnectorUpdates,
  FetchEventOptions,
  ImportedTournament,
  TournamentConnector,
} from "../connector.types";
import type { RequestContext } from "../request-context";
import {
  DEFAULT_IMPORT_LIMITS,
  SEARCH_PAGE_SIZE,
  tooLargeMessage,
  type ImportLimits,
} from "../import.limits";
import type { QuotaUsage } from "../rate-limiter";
import type { StartggClient } from "./startgg.client";
import {
  buildImportedTournament,
  eventSummary,
  mapEntrants,
  mapGroups,
  mapPhases,
  mapSearch,
  mapSet,
  mapSetUpdate,
  mapStandings,
  mapTournament,
  MAX_STAT_CHOICES,
  Warnings,
  type RawEvent,
  type RawGroup,
  type RawTournament,
} from "./startgg.mapper";
import { parseStartggReference, parseStartggUrl, startggPublicUrl } from "./startgg.url";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Identifiant numérique pour les variables `ID!` (les identifiants start.gg sont des entiers). */
const numericId = (id: string): number | string => (/^\d+$/.test(id) ? Number(id) : id);

export class StartggConnector implements TournamentConnector {
  readonly id = "startgg";
  readonly label = "start.gg";
  readonly source = "STARTGG" as const;
  readonly homepage = "https://www.start.gg";

  constructor(
    /** null : jeton absent (503 sur les routes du connecteur). */
    private readonly client: StartggClient | null,
    private readonly limits: ImportLimits = DEFAULT_IMPORT_LIMITS,
  ) {}

  isConfigured(): boolean {
    return this.client !== null;
  }

  /** Quota restant de la fenêtre partagée, null sans jeton. */
  quota(): Promise<QuotaUsage | null> {
    return this.client?.quota() ?? Promise.resolve(null);
  }

  sourceUrl(sourceSlug: string | null): string | null {
    return startggPublicUrl(sourceSlug);
  }

  async search(name: string, page: number): Promise<ConnectorSearchPage> {
    const data = await this.api().query("SearchTournaments", {
      name,
      page,
      perPage: SEARCH_PAGE_SIZE,
    });
    return mapSearch(data, page, SEARCH_PAGE_SIZE);
  }

  async resolve(input: { url: string } | { reference: string }): Promise<ConnectorPreview> {
    const ref =
      "url" in input ? parseStartggUrl(input.url) : parseStartggReference(input.reference);
    const client = this.api();
    const tournament = await this.tournament(ref.tournamentSlug);
    const warnings = new Warnings();
    const events = tournament.events.filter((e) => e.slug !== null);
    const selectedEvent = ref.eventSlug
      ? this.findEvent(tournament, ref.eventSlug)
      : events.length === 1
        ? events[0]!
        : null;

    let selected: ConnectorPreview["selected"] = null;
    if (selectedEvent) {
      const phasesData = mapPhases(
        await client.query("EventPhases", { eventId: numericId(selectedEvent.id) }),
      );
      if (!phasesData) throw new SourceNotFoundError("Événement introuvable sur start.gg.");
      const supported = phasesData.phases.filter((p) => p.format !== null);
      const unsupported = phasesData.phases.filter((p) => p.format === null);
      for (const p of unsupported) {
        warnings.add(
          "phase_unsupported",
          `Phase « ${p.name ?? "sans nom"} » (${p.bracketType ?? "format inconnu"}) : ` +
            "non prise en charge, elle sera ignorée.",
        );
      }
      if (supported.length === 0) {
        warnings.add("no_supported_phase", "Aucune phase importable dans cet événement.");
      }
      if (
        selectedEvent.numEntrants !== null &&
        selectedEvent.numEntrants > this.limits.maxParticipants
      ) {
        warnings.add(
          "too_large",
          tooLargeMessage("inscrits", selectedEvent.numEntrants, this.limits.maxParticipants),
        );
      }
      if (phasesData.setCount !== null && phasesData.setCount > this.limits.maxMatches) {
        warnings.add(
          "too_large",
          tooLargeMessage("sets", phasesData.setCount, this.limits.maxMatches),
        );
      }
      selected = {
        event: eventSummary(selectedEvent),
        phases: phasesData.phases.length,
        supportedPhases: supported.map((p) => ({
          name: p.name ?? "Phase",
          format: p.format!,
        })),
        unsupportedPhases: unsupported.map((p) => ({
          name: p.name ?? "Phase",
          type: p.bracketType ?? "inconnu",
        })),
        participants: selectedEvent.numEntrants,
        sets: phasesData.setCount,
        alreadyImportedTournamentId: null,
      };
    } else if (events.length > 1) {
      warnings.add("choose_event", "Ce tournoi a plusieurs événements : choisis celui à importer.");
    } else if (events.length === 0) {
      warnings.add("no_event", "Ce tournoi n'a aucun événement public.");
    }

    return {
      tournament: {
        reference: tournament.slug ?? ref.tournamentSlug,
        name: tournament.name ?? "(sans nom)",
        startsAt: tournament.startAt?.toISOString() ?? null,
        endsAt: tournament.endAt?.toISOString() ?? null,
        url: startggPublicUrl(tournament.slug ?? ref.tournamentSlug),
      },
      events: events.map(eventSummary),
      selected,
      warnings: warnings.all(),
    };
  }

  async fetchEvent(
    reference: string,
    options: FetchEventOptions = {},
  ): Promise<ImportedTournament> {
    const context = options.context;
    const ref = parseStartggReference(reference);
    if (ref.eventSlug === null) {
      throw new InvalidReferenceError(
        "Choisis un événement du tournoi : « tournament/<tournoi>/event/<événement> ».",
      );
    }
    const client = this.api();
    const tournament = await this.tournament(ref.tournamentSlug, context);
    const event = this.findEvent(tournament, ref.eventSlug);
    await options.onIdentified?.(event.id);
    if (event.numEntrants !== null && event.numEntrants > this.limits.maxParticipants) {
      throw new ImportTooLargeError(
        tooLargeMessage("inscrits", event.numEntrants, this.limits.maxParticipants),
      );
    }
    const eventId = numericId(event.id);

    const phasesData = mapPhases(await client.query("EventPhases", { eventId }, context));
    if (!phasesData) throw new SourceNotFoundError("Événement introuvable sur start.gg.");
    if (phasesData.setCount !== null && phasesData.setCount > this.limits.maxMatches) {
      throw new ImportTooLargeError(
        tooLargeMessage("sets", phasesData.setCount, this.limits.maxMatches),
      );
    }

    // Groupes des seules phases importables : aucune requête inutile
    const groupsByPhase = new Map<string, RawGroup[]>();
    for (const phase of phasesData.phases) {
      if (phase.format === null) continue;
      const nodes = await client.paginate(
        "PhaseGroups",
        { phaseId: numericId(phase.id) },
        "phaseGroups",
        (data) => (isRecord(data.phase) ? data.phase.phaseGroups : null),
        undefined,
        context,
      );
      groupsByPhase.set(phase.id, mapGroups(nodes));
    }

    const eventConnection = (field: string) => (data: Json) =>
      isRecord(data.event) ? data.event[field] : null;
    const warnings = new Warnings();
    const entrants = mapEntrants(
      await client.paginate(
        "EventEntrants",
        { eventId },
        "entrants",
        eventConnection("entrants"),
        (total) => {
          if (total > this.limits.maxParticipants) {
            throw new ImportTooLargeError(
              tooLargeMessage("inscrits", total, this.limits.maxParticipants),
            );
          }
        },
        context,
      ),
      warnings,
    );
    const sets = (
      await client.paginate(
        "EventSets",
        { eventId },
        "sets",
        eventConnection("sets"),
        (total) => {
          if (total > this.limits.maxMatches) {
            throw new ImportTooLargeError(tooLargeMessage("sets", total, this.limits.maxMatches));
          }
        },
        context,
      )
    ).map(mapSet);
    const standings = mapStandings(
      await client.paginate(
        "EventStandings",
        { eventId },
        "standings",
        eventConnection("standings"),
        undefined,
        context,
      ),
    );

    return buildImportedTournament({
      tournament,
      event,
      phases: phasesData.phases,
      groupsByPhase,
      entrants,
      sets,
      standings,
      warnings,
    });
  }

  private api(): StartggClient {
    if (this.client === null) throw new NotConfiguredError(this.label);
    return this.client;
  }

  /**
   * Passe légère de la synchronisation (#57) : sets créés ou modifiés depuis `since` (filtre
   * public `updatedAfter`, en secondes), lus avec le même mapping que l'import.
   */
  async fetchUpdates(
    eventExternalId: string,
    since: Date,
    knownParticipants: ReadonlySet<string>,
    context: RequestContext,
  ): Promise<ConnectorUpdates> {
    const client = this.api();
    const warnings = new Warnings();
    const characters = new Set<string>();
    const maps = new Set<string>();
    const keep = (set: Set<string>) => (value: string | null) => {
      if (value === null) return null;
      if (!set.has(value) && set.size >= MAX_STAT_CHOICES) return null;
      set.add(value);
      return value;
    };
    const nodes = await client.paginate(
      "EventSetsUpdatedSince",
      { eventId: numericId(eventExternalId), updatedAfter: [Math.floor(since.getTime() / 1000)] },
      "sets",
      (data) => (isRecord(data.event) ? data.event.sets : null),
      (total) => {
        if (total > this.limits.maxMatches) {
          throw new ImportTooLargeError(tooLargeMessage("sets", total, this.limits.maxMatches));
        }
      },
      context,
    );
    const matches = nodes
      .map(mapSet)
      .map((set) => mapSetUpdate(set, knownParticipants, warnings, keep(characters), keep(maps)));
    return {
      matches,
      characters: [...characters].sort(),
      maps: [...maps].sort(),
      warnings: warnings.all(),
    };
  }

  private async tournament(slug: string, context?: RequestContext): Promise<RawTournament> {
    const tournament = mapTournament(await this.api().query("TournamentBySlug", { slug }, context));
    if (!tournament) throw new SourceNotFoundError("Tournoi introuvable sur start.gg.");
    return tournament;
  }

  private findEvent(tournament: RawTournament, eventSlug: string): RawEvent {
    const event = tournament.events.find((e) => e.slug?.toLowerCase() === eventSlug);
    if (!event) throw new SourceNotFoundError("Événement introuvable dans ce tournoi start.gg.");
    return event;
  }
}
