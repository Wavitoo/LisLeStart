/**
 * Postes, tables et terrains (#46) d'un tournoi en présentiel ou hybride. Nom unique par tournoi
 * sans tenir compte de la casse ni des accents ; suppression refusée tant qu'un match non
 * terminé y est rattaché (désactiver le poste suffit alors).
 */
import { Injectable } from "@nestjs/common";
import type { AuthUser } from "@lislestart/shared";
import { AuditService } from "../audit/audit.service";
import { assertStationsAllowed, conflict, isFinished, notFound } from "./schedule.context";
import { SCHEDULE_LIMITS } from "./schedule.limits";
import { StationNameTakenError, type StationRow } from "./schedule.repository";
import {
  stationNameKey,
  type CreateStationInput,
  type UpdateStationInput,
} from "./schedule.schemas";
import { ScheduleWriter } from "./schedule.writer";

export interface StationView {
  id: string;
  tournamentId: string;
  name: string;
  kind: StationRow["kind"];
  note: string | null;
  active: boolean;
  order: number;
  /** Matchs non terminés rattachés au poste. */
  pendingMatches: number;
  createdAt: string;
}

const NAME_TAKEN = () =>
  conflict(
    "station_name_taken",
    "Un poste porte déjà ce nom dans le tournoi (majuscules et accents ne comptent pas).",
  );

/** Identifiants et réglages seulement : jamais le nom ni la note (texte libre) dans l'audit. */
const auditShape = (s: StationRow) => ({
  tournamentId: s.tournamentId,
  stationId: s.id,
  kind: s.kind,
  active: s.active,
  order: s.order,
});

@Injectable()
export class StationsService {
  constructor(
    private readonly writer: ScheduleWriter,
    private readonly audit: AuditService,
  ) {}

  async list(tournamentId: string): Promise<StationView[]> {
    return this.writer.read(tournamentId, async ({ state }) => {
      return state.stations.map((s) => this.view(s, state.matches));
    });
  }

  async create(
    tournamentId: string,
    body: CreateStationInput,
    actor: AuthUser,
  ): Promise<StationView> {
    const { view } = await this.writer.write(tournamentId, async ({ tx, state }) => {
      assertStationsAllowed(state.tournament);
      if (state.stations.length >= SCHEDULE_LIMITS.maxStations) {
        throw conflict(
          "too_many_stations",
          `Un tournoi compte au plus ${SCHEDULE_LIMITS.maxStations} postes.`,
        );
      }
      const nameKey = stationNameKey(body.name);
      if (state.stations.some((s) => s.nameKey === nameKey)) throw NAME_TAKEN();
      const order = body.order ?? Math.max(0, ...state.stations.map((s) => s.order + 1));
      let created: StationRow;
      try {
        created = await tx.createStation({
          tournamentId,
          name: body.name,
          nameKey,
          kind: body.kind,
          note: body.note,
          active: body.active,
          order,
        });
      } catch (error) {
        if (error instanceof StationNameTakenError) throw NAME_TAKEN();
        throw error;
      }
      await this.audit.record(
        {
          actorId: actor.id,
          action: "station.created",
          target: `station:${created.id}`,
          after: auditShape(created),
        },
        tx.db,
      );
      return {
        view: this.view(created, state.matches),
        after: { tournamentId, matchIds: [], notified: 0 },
      };
    });
    return view;
  }

  async update(
    tournamentId: string,
    stationId: string,
    body: UpdateStationInput,
    actor: AuthUser,
  ): Promise<StationView> {
    const { view } = await this.writer.write(tournamentId, async ({ tx, state }) => {
      assertStationsAllowed(state.tournament);
      const station = state.stations.find((s) => s.id === stationId);
      if (!station) throw notFound("Poste");
      const nameKey = body.name !== undefined ? stationNameKey(body.name) : undefined;
      if (nameKey && state.stations.some((s) => s.id !== stationId && s.nameKey === nameKey)) {
        throw NAME_TAKEN();
      }
      let updated: StationRow;
      try {
        updated = await tx.updateStation(stationId, {
          ...(body.name !== undefined ? { name: body.name, nameKey } : {}),
          ...(body.kind !== undefined ? { kind: body.kind } : {}),
          ...(body.note !== undefined ? { note: body.note } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
          ...(body.order !== undefined ? { order: body.order } : {}),
        });
      } catch (error) {
        if (error instanceof StationNameTakenError) throw NAME_TAKEN();
        throw error;
      }
      await this.audit.record(
        {
          actorId: actor.id,
          action: "station.updated",
          target: `station:${stationId}`,
          before: auditShape(station),
          after: {
            ...auditShape(updated),
            renamed: body.name !== undefined && body.name !== station.name,
          },
        },
        tx.db,
      );
      return {
        view: this.view(updated, state.matches),
        after: { tournamentId, matchIds: [], notified: 0 },
      };
    });
    return view;
  }

  async remove(tournamentId: string, stationId: string, actor: AuthUser): Promise<void> {
    await this.writer.write(tournamentId, async ({ tx, state }) => {
      assertStationsAllowed(state.tournament);
      const station = state.stations.find((s) => s.id === stationId);
      if (!station) throw notFound("Poste");
      const pending = state.matches.filter((m) => m.stationId === stationId && !isFinished(m));
      if (pending.length > 0) {
        throw conflict(
          "station_in_use",
          `${pending.length} match(s) non terminé(s) utilisent ce poste : réaffecte-les, ou ` +
            "désactive le poste (active: false) au lieu de le supprimer.",
          { matchIds: pending.map((m) => m.id) },
        );
      }
      await tx.deleteStation(stationId);
      await this.audit.record(
        {
          actorId: actor.id,
          action: "station.deleted",
          target: `station:${stationId}`,
          before: auditShape(station),
        },
        tx.db,
      );
      return { after: { tournamentId, matchIds: [], notified: 0 } };
    });
  }

  private view(
    s: StationRow,
    matches: { stationId: string | null; status: string }[],
  ): StationView {
    return {
      id: s.id,
      tournamentId: s.tournamentId,
      name: s.name,
      kind: s.kind,
      note: s.note,
      active: s.active,
      order: s.order,
      pendingMatches: matches.filter(
        (m) => m.stationId === s.id && m.status !== "done" && m.status !== "forfeit",
      ).length,
      createdAt: s.createdAt.toISOString(),
    };
  }
}
