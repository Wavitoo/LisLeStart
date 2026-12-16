/**
 * Règle de composition d'une équipe (#31), partagée par l'API, le web et le mobile : pure, sans
 * dépendance. L'API l'applique à chaque ajout, changement de rôle et acceptation d'invitation ;
 * les fronts s'en servent pour afficher l'état de l'équipe et les places restantes, sans jamais
 * remplacer la vérification du serveur.
 */

/** Rôle d'un membre : titulaire ou remplaçant. */
export type TeamMemberRole = "starter" | "substitute";

/** Tailles fixées par le tournoi (#29). */
export interface RosterSettings {
  /** Titulaires minimum pour que l'équipe soit complète (1 en solo). */
  teamSizeMin: number;
  /** Titulaires maximum (1 = solo). */
  teamSize: number;
  /** Remplaçants maximum (0 = aucun). */
  maxSubs: number;
}

/** Composition : identifiants des membres par rôle. */
export interface RosterInput {
  starters: readonly string[];
  substitutes: readonly string[];
}

export type RosterIssueCode = "too_many_starters" | "too_many_substitutes" | "duplicate_member";

export interface RosterIssue {
  code: RosterIssueCode;
  /** Message en français, prêt à afficher. */
  message: string;
}

export interface RosterValidation {
  /** Aucune règle de taille ni d'unicité n'est enfreinte. */
  valid: boolean;
  /** Valide et au moins `teamSizeMin` titulaires : l'équipe peut jouer. */
  complete: boolean;
  issues: RosterIssue[];
  starters: number;
  substitutes: number;
  /** Titulaires qu'il manque pour être complète (0 si complète). */
  missingStarters: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/**
 * Vérifie une composition : titulaires ≤ teamSize, remplaçants ≤ maxSubs, aucun membre en double
 * (dans une liste ou dans les deux). Une équipe incomplète reste valide : c'est un état (elle
 * peut encore recruter), pas une erreur.
 */
export function validateRoster(roster: RosterInput, settings: RosterSettings): RosterValidation {
  const issues: RosterIssue[] = [];
  const starters = roster.starters.length;
  const substitutes = roster.substitutes.length;

  if (starters > settings.teamSize) {
    issues.push({
      code: "too_many_starters",
      message:
        `Titulaires au maximum : ${plural(settings.teamSize, "titulaire")} autorisé` +
        `${settings.teamSize > 1 ? "s" : ""}, ${starters} dans l'équipe.`,
    });
  }
  if (substitutes > settings.maxSubs) {
    issues.push({
      code: "too_many_substitutes",
      message:
        settings.maxSubs === 0
          ? "Ce tournoi n'accepte aucun remplaçant."
          : `Remplaçants au maximum : ${plural(settings.maxSubs, "remplaçant")} autorisé` +
            `${settings.maxSubs > 1 ? "s" : ""}, ${substitutes} dans l'équipe.`,
    });
  }
  const all = [...roster.starters, ...roster.substitutes];
  if (new Set(all).size !== all.length) {
    issues.push({
      code: "duplicate_member",
      message: "Un même joueur ne peut occuper qu'une place dans l'équipe.",
    });
  }

  const valid = issues.length === 0;
  const missingStarters = Math.max(0, settings.teamSizeMin - starters);
  return {
    valid,
    complete: valid && missingStarters === 0,
    issues,
    starters,
    substitutes,
    missingStarters,
  };
}

/** Places encore libres par rôle (jamais négatif). */
export function rosterSlots(
  roster: RosterInput,
  settings: RosterSettings,
): Record<TeamMemberRole, number> {
  return {
    starter: Math.max(0, settings.teamSize - roster.starters.length),
    substitute: Math.max(0, settings.maxSubs - roster.substitutes.length),
  };
}

/** Composition d'une équipe existante, pour juger un changement de tailles du tournoi. */
export interface TeamRosterSummary {
  id: string;
  name: string;
  starters: number;
  substitutes: number;
}

export interface RosterSettingsChange {
  /** Équipes qui dépasseraient les nouvelles tailles : le changement doit être refusé. */
  blocked: TeamRosterSummary[];
  /** Équipes complètes aujourd'hui qui deviendraient incomplètes (minimum relevé). */
  becameIncomplete: TeamRosterSummary[];
}

const counts = (team: TeamRosterSummary): RosterInput => ({
  starters: Array.from({ length: team.starters }, (_, i) => `s${i}`),
  substitutes: Array.from({ length: team.substitutes }, (_, i) => `r${i}`),
});

/**
 * Effet d'un changement des tailles d'un tournoi sur ses équipes : réduire `teamSize` ou
 * `maxSubs` sous une composition existante est bloquant ; relever `teamSizeMin` au-dessus d'une
 * équipe complète est permis mais la rend incomplète (à signaler).
 */
export function checkRosterSettingsChange(
  teams: readonly TeamRosterSummary[],
  previous: RosterSettings,
  next: RosterSettings,
): RosterSettingsChange {
  const blocked: TeamRosterSummary[] = [];
  const becameIncomplete: TeamRosterSummary[] = [];
  for (const team of teams) {
    const after = validateRoster(counts(team), next);
    if (!after.valid) {
      blocked.push(team);
    } else if (validateRoster(counts(team), previous).complete && !after.complete) {
      becameIncomplete.push(team);
    }
  }
  return { blocked, becameIncomplete };
}

/** Longueur d'un nom d'équipe, en caractères affichés. */
export const TEAM_NAME_LENGTH = { min: 2, max: 40 } as const;

/**
 * Nom d'équipe affiché : texte brut, sans caractère de contrôle ni d'espacement invisible,
 * espaces réduits, forme Unicode canonique (NFKC).
 */
export function cleanTeamName(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Clé d'unicité d'un nom d'équipe dans un tournoi : nom nettoyé, sans accents, en minuscules.
 * « Les Écureuils » et « les  ecureuils » ont la même clé.
 */
export function teamNameKey(name: string): string {
  return cleanTeamName(name).normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr");
}
