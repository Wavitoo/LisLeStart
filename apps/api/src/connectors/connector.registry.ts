import { Injectable, NotFoundException } from "@nestjs/common";
import type { TournamentConnector } from "./connector.types";

/**
 * Registre des connecteurs par identifiant. Un connecteur s'y enregistre au démarrage de son
 * module (`onModuleInit`) : brancher une nouvelle source n'oblige pas à modifier le cœur.
 */
@Injectable()
export class ConnectorRegistry {
  private readonly connectors = new Map<string, TournamentConnector>();

  register(connector: TournamentConnector): void {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(connector.id)) {
      throw new Error(`Identifiant de connecteur invalide : « ${connector.id} ».`);
    }
    if (this.connectors.has(connector.id)) {
      throw new Error(`Connecteur déjà enregistré : « ${connector.id} ».`);
    }
    this.connectors.set(connector.id, connector);
  }

  /** @throws NotFoundException si l'identifiant est inconnu. */
  get(id: string): TournamentConnector {
    const connector = this.connectors.get(id);
    if (!connector) throw new NotFoundException(`Connecteur inconnu : « ${id.slice(0, 40)} ».`);
    return connector;
  }

  /** Connecteur d'une source enregistrée en base, ou null. */
  bySource(source: string): TournamentConnector | null {
    for (const connector of this.connectors.values()) {
      if (connector.source === source) return connector;
    }
    return null;
  }

  list(): TournamentConnector[] {
    return [...this.connectors.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }
}
