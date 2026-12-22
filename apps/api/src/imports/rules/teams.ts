/**
 * Désignation d'une équipe dans un fichier (#47) : son identifiant, sa référence externe ou son
 * nom, dans cet ordre. Le nom se compare par sa clé (#31 : sans casse, sans accents, Unicode
 * normalisé), comme l'unicité des noms d'équipe. Pur.
 */
import { teamNameKey } from "@lislestart/shared";

export interface KnownTeam {
  id: string;
  name: string;
  /** Référence externe d'une équipe importée (`Team.externalId`). */
  externalId: string | null;
}

export type TeamLookup =
  { kind: "found"; team: KnownTeam } | { kind: "unknown" } | { kind: "ambiguous"; count: number };

export class TeamIndex {
  private readonly byId = new Map<string, KnownTeam>();
  private readonly byRef = new Map<string, KnownTeam>();
  private readonly byName = new Map<string, KnownTeam[]>();

  constructor(teams: readonly KnownTeam[]) {
    for (const team of teams) {
      this.byId.set(team.id, team);
      if (team.externalId) this.byRef.set(team.externalId, team);
      const key = teamNameKey(team.name);
      this.byName.set(key, [...(this.byName.get(key) ?? []), team]);
    }
  }

  find(reference: string): TeamLookup {
    const byId = this.byId.get(reference) ?? this.byRef.get(reference);
    if (byId) return { kind: "found", team: byId };
    const named = this.byName.get(teamNameKey(reference)) ?? [];
    if (named.length === 1) return { kind: "found", team: named[0]! };
    if (named.length > 1) return { kind: "ambiguous", count: named.length };
    return { kind: "unknown" };
  }
}
