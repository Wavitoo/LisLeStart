import type { PickemTemplate, StatDefinition, StatKind } from "@lislestart/shared";
import { formatLocalDate } from "@/lib/tournament-form/labels";

/*
 * Constructeur de questions Pick'em : pour chaque modèle, les sujets réellement résolubles avec
 * les données du tournoi. Les statistiques reçues sont celles que l'API dit relevées ; les sujets
 * « résultats » (vainqueur, scores) existent pour tout tournoi.
 */

export interface PickemSubject {
  /** Clé de statistique ou condition, envoyée à l'API (`PickemQuestionInput.subject`). */
  value: string;
  label: string;
  /** Question telle que la lira le spectateur. */
  title: string;
}

export interface PickemTemplateInfo {
  template: PickemTemplate;
  label: string;
  example: string;
  icon: string;
  subjects: PickemSubject[];
  /** Données qui manquent pour proposer davantage de sujets (affiché, jamais proposé). */
  missing: string | null;
}

const KIND_LABELS: Record<StatKind, string> = {
  CHOICE: "statistique à choix (carte, personnage…)",
  NUMBER: "statistique chiffrée (kills, buts…)",
  PLAYER: "joueur désigné (MVP…)",
};

const lower = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

function statSubjects(
  stats: StatDefinition[],
  kinds: StatKind[],
  title: (stat: StatDefinition) => string,
) {
  return stats
    .filter((stat) => kinds.includes(stat.kind))
    .map((stat) => ({ value: stat.key, label: stat.label, title: title(stat) }));
}

function missingKinds(stats: StatDefinition[], kinds: StatKind[]): string | null {
  const absent = kinds.filter((kind) => !stats.some((stat) => stat.kind === kind));
  if (absent.length === 0) return null;
  return `${absent.map((kind) => KIND_LABELS[kind]).join(", ")} : non relevé pour ce tournoi, donc non proposé.`;
}

export function pickemTemplates(stats: StatDefinition[]): PickemTemplateInfo[] {
  return [
    {
      template: "most_picked",
      label: "Le plus choisi",
      example: "Carte, personnage le plus joué",
      icon: "crown",
      subjects: statSubjects(
        stats,
        ["CHOICE"],
        (stat) => `${stat.label} : lequel sera le plus joué ?`,
      ),
      missing: missingKinds(stats, ["CHOICE"]),
    },
    {
      template: "best_on_stat",
      label: "Meilleur sur une statistique",
      example: "Le plus de kills, MVP",
      icon: "chart",
      subjects: statSubjects(stats, ["NUMBER", "PLAYER"], (stat) =>
        stat.kind === "PLAYER"
          ? `Qui sera le plus souvent ${lower(stat.label)} ?`
          : `Quel joueur aura le plus de ${lower(stat.label)} ?`,
      ),
      missing: missingKinds(stats, ["NUMBER", "PLAYER"]),
    },
    {
      template: "total",
      label: "Un total ou un nombre",
      example: "Matchs en manche décisive",
      icon: "list",
      subjects: [
        {
          value: "decider_matches",
          label: "Matchs allant à la manche décisive",
          title: "Combien de matchs iront à la manche décisive ?",
        },
        ...statSubjects(stats, ["NUMBER"], (stat) => `Combien de ${lower(stat.label)} au total ?`),
      ],
      missing: missingKinds(stats, ["NUMBER"]),
    },
    {
      template: "ranking",
      label: "Classement",
      example: "Vainqueur, top 4, surprise",
      icon: "trophy",
      subjects: [
        { value: "winner", label: "Vainqueur", title: "Qui va gagner ?" },
        { value: "top4", label: "Top 4", title: "Qui finira dans le top 4 ?" },
        {
          value: "upset",
          label: "Plus grosse surprise",
          title: "Quelle sera la plus grosse surprise (plus grand écart de tête de série) ?",
        },
      ],
      missing: null,
    },
    {
      template: "yes_no",
      label: "Oui / non",
      example: "Un 3-0 en finale ?",
      icon: "check",
      subjects: [
        {
          value: "final_sweep",
          label: "Finale sans manche perdue",
          title: "La finale finira-t-elle sur un score sec ?",
        },
        {
          value: "top_seed_wins",
          label: "La tête de série n°1 gagne",
          title: "La tête de série n°1 va-t-elle gagner ?",
        },
      ],
      missing: null,
    },
  ];
}

/** Clôture lisible pour l'aperçu spectateur ; `closesAt` est la valeur du champ datetime-local. */
export function closingLabel(closesAt: string, scopeName: string | null): string {
  if (!closesAt) return `se ferme au début ${scopeName ? `de « ${scopeName} »` : "du tournoi"}`;
  return `se ferme le ${formatLocalDate(closesAt)}`;
}
