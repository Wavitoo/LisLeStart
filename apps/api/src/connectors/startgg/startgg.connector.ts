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
  FetchEventOptions,
  ImportedTournament,
  TournamentConnector,
} from "../connector.types";
import {
  DEFAULT_IMPORT_LIMITS,
  SEARCH_PAGE_SIZE,
  tooLargeMessage,
  type ImportLimits,
} from "../import.limits";
import type { StartggClient } from "./startgg.client";
import {
  buildImportedTournament,
  eventSummary,
  mapEntrants,
  mapGroups,
  mapPhases,
  mapSearch,
  mapSet,
  mapStandings,
  mapTournament,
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
    const ref = parseStartggReference(reference);
    if (ref.eventSlug === null) {
      throw new InvalidReferenceError(
        "Choisis un événement du tournoi : « tournament/<tournoi>/event/<événement> ».",
      );
    }
    const client = this.api();
    const tournament = await this.tournament(ref.tournamentSlug);
    const event = this.findEvent(tournament, ref.eventSlug);
    await options.onIdentified?.(event.id);
    if (event.numEntrants !== null && event.numEntrants > this.limits.maxParticipants) {
      throw new ImportTooLargeError(
        tooLargeMessage("inscrits", event.numEntrants, this.limits.maxParticipants),
      );
    }
    const eventId = numericId(event.id);

    const phasesData = mapPhases(await client.query("EventPhases", { eventId }));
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
      ),
      warnings,
    );
    const sets = (
      await client.paginate("EventSets", { eventId }, "sets", eventConnection("sets"), (total) => {
        if (total > this.limits.maxMatches) {
          throw new ImportTooLargeError(tooLargeMessage("sets", total, this.limits.maxMatches));
        }
      })
    ).map(mapSet);
    const standings = mapStandings(
      await client.paginate(
        "EventStandings",
        { eventId },
        "standings",
        eventConnection("standings"),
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

  private async tournament(slug: string): Promise<RawTournament> {
    const tournament = mapTournament(await this.api().query("TournamentBySlug", { slug }));
    if (!tournament) throw new SourceNotFoundError("Tournoi introuvable sur start.gg.");
    return tournament;
  }

  private findEvent(tournament: RawTournament, eventSlug: string): RawEvent {
    const event = tournament.events.find((e) => e.slug?.toLowerCase() === eventSlug);
    if (!event) throw new SourceNotFoundError("Événement introuvable dans ce tournoi start.gg.");
    return event;
  }
}
