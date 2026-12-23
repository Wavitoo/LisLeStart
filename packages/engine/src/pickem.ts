/**
 * Pick'em : les 5 modèles de questions (le plus choisi, meilleur sur une statistique, total,
 * classement, oui/non). Fonctions pures : le constructeur n'accepte que les questions
 * résolubles avec les données du tournoi (`buildPickemSpec`), la résolution lit les matchs
 * joués (`resolvePickem`) et annule la question quand une donnée manque. Aucune I/O.
 */

import { sharePercents } from "./predictions.js";

export type PickemTemplateName = "most_picked" | "best_on_stat" | "total" | "ranking" | "yes_no";
export type PickemStatKind = "CHOICE" | "NUMBER" | "PLAYER";

/** Ce qui définit une question, hors présentation. Stocké dans `PickemQuestion.config`. */
export interface PickemSpec {
  template: PickemTemplateName;
  /** Clé de statistique, ou condition (`winner`, `top4`, `upset`, `decider_matches`, …). */
  subject: string;
  /** null : tout le tournoi. */
  stageId: string | null;
  /** Type de la statistique du sujet ; null pour une condition. */
  statKind: PickemStatKind | null;
  /** Largeur d'une tranche pour un total (4 tranches), sinon null. */
  bucketWidth: number | null;
}

export interface PickemOption {
  id: string;
  label: string;
}

export interface PickemMatchData {
  stageId: string;
  round: number;
  number: number;
  bestOf: number;
  /** Terminé : `done` ou `forfeit`. */
  finished: boolean;
  /** Exempt : jamais joué, ignoré. */
  isBye: boolean;
  slots: { participantId: string | null; seed: number | null; score: number | null }[];
  winnerId: string | null;
  /** Statistiques par manche (clé → valeur) et vainqueur de la manche. */
  games: { winnerId: string | null; stats: Record<string, string | number> }[];
}

export interface PickemContext {
  stages: { id: string; order: number; format: string }[];
  matches: PickemMatchData[];
  teams: { id: string; name: string }[];
  players: { id: string; name: string }[];
  /** Statistique du sujet (clé et choix), null pour une condition. */
  stat: { key: string; kind: PickemStatKind; choices: string[] } | null;
}

export type PickemOutcome =
  | { status: "pending" }
  | { status: "resolved"; correctOptionIds: string[] }
  | { status: "cancelled"; reason: string };

export class PickemError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PickemError";
  }
}

const CONDITIONS: Record<PickemTemplateName, string[]> = {
  most_picked: [],
  best_on_stat: [],
  total: ["decider_matches"],
  ranking: ["winner", "top4", "upset"],
  yes_no: ["final_sweep", "top_seed_wins"],
};

/** Modèles dont le sujet est une statistique relevée, et les types acceptés. */
const STAT_KINDS: Partial<Record<PickemTemplateName, PickemStatKind[]>> = {
  most_picked: ["CHOICE"],
  best_on_stat: ["NUMBER", "PLAYER"],
};

/** Type de statistique attendu, ou null pour une condition ; refuse un sujet inconnu. */
function statKindOf(
  template: PickemTemplateName,
  subject: string,
  stat: PickemContext["stat"],
): PickemStatKind | null {
  const kinds = STAT_KINDS[template];
  if (kinds) {
    if (!stat || stat.key !== subject || !kinds.includes(stat.kind)) {
      throw new PickemError(
        "Cette statistique n'est pas relevée pour ce tournoi : la question ne pourrait pas être résolue.",
      );
    }
    return stat.kind;
  }
  if (!CONDITIONS[template].includes(subject)) {
    throw new PickemError("Ce sujet n'existe pas pour ce modèle de question.");
  }
  return null;
}

const inScope = (spec: PickemSpec, ctx: PickemContext) =>
  ctx.matches.filter((m) => !m.isBye && (spec.stageId === null || m.stageId === spec.stageId));

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "fr");

/** Tranches d'un total : « 0 à 2 », « 3 à 5 », « 6 à 8 », « 9 et plus ». */
export function bucketOptions(width: number): PickemOption[] {
  return [0, 1, 2, 3].map((i) => ({
    id: `b${i}`,
    label: i === 3 ? `${i * width} et plus` : `${i * width} à ${(i + 1) * width - 1}`,
  }));
}

function lastStageOf(spec: PickemSpec, ctx: PickemContext) {
  if (spec.stageId) return ctx.stages.find((s) => s.id === spec.stageId) ?? null;
  return [...ctx.stages].sort((a, b) => b.order - a.order)[0] ?? null;
}

const isElimination = (format: string | undefined) =>
  format === "single_elimination" || format === "double_elimination";

/**
 * Valide la question et calcule ses options ; `bucketWidth` est fixé ici pour un total.
 * @throws PickemError si la question ne pourrait pas être résolue avec les données du tournoi.
 */
export function buildPickemSpec(
  input: Pick<PickemSpec, "template" | "subject" | "stageId">,
  ctx: PickemContext,
): { spec: PickemSpec; options: PickemOption[] } {
  const statKind = statKindOf(input.template, input.subject, ctx.stat);
  const base: PickemSpec = { ...input, statKind, bucketWidth: null };
  const scope = inScope(base, ctx);

  switch (input.template) {
    case "most_picked": {
      const choices = ctx.stat!.choices;
      if (choices.length < 2) throw new PickemError("Il faut au moins deux choix pour ce sujet.");
      return { spec: base, options: choices.map((c) => ({ id: c, label: c })) };
    }
    case "best_on_stat": {
      const options =
        statKind === "PLAYER"
          ? [...ctx.players].sort(byName).map((p) => ({ id: p.id, label: p.name }))
          : [...ctx.teams].sort(byName).map((t) => ({ id: t.id, label: t.name }));
      if (options.length < 2) {
        throw new PickemError("Pas assez de participants pour cette question.");
      }
      return { spec: base, options };
    }
    case "total": {
      const decisive = scope.filter((m) => m.bestOf > 1).length;
      if (decisive < 1) {
        throw new PickemError("Aucun match à plusieurs manches : pas de manche décisive possible.");
      }
      const bucketWidth = Math.max(1, Math.ceil((decisive + 1) / 4));
      return { spec: { ...base, bucketWidth }, options: bucketOptions(bucketWidth) };
    }
    case "ranking": {
      if (!isElimination(lastStageOf(base, ctx)?.format)) {
        throw new PickemError(
          "Le classement final n'est défini que pour une phase à élimination : question non résoluble.",
        );
      }
      if (ctx.teams.length < 2) throw new PickemError("Pas assez de participants.");
      return {
        spec: base,
        options: [...ctx.teams].sort(byName).map((t) => ({ id: t.id, label: t.name })),
      };
    }
    case "yes_no": {
      if (!isElimination(lastStageOf(base, ctx)?.format)) {
        throw new PickemError("Cette question demande une finale : phase à élimination requise.");
      }
      return {
        spec: base,
        options: [
          { id: "yes", label: "Oui" },
          { id: "no", label: "Non" },
        ],
      };
    }
  }
}

/** Finale de la dernière phase de la portée : le match du dernier tour. */
function finalOf(spec: PickemSpec, ctx: PickemContext): PickemMatchData | null {
  const stage = lastStageOf(spec, ctx);
  if (!stage) return null;
  const matches = ctx.matches.filter((m) => m.stageId === stage.id && !m.isBye);
  const last = Math.max(0, ...matches.map((m) => m.round));
  return matches.filter((m) => m.round === last).sort((a, b) => a.number - b.number)[0] ?? null;
}

const cancelled = (reason: string): PickemOutcome => ({ status: "cancelled", reason });

/** Plus grandes valeurs d'un décompte : tous les ex æquo sont de bonnes réponses. */
function topKeys(counts: Map<string, number>): string[] {
  const max = Math.max(...counts.values());
  return [...counts].filter(([, n]) => n === max).map(([id]) => id);
}

/**
 * Résultat d'une question : en attente tant que la portée n'est pas jouée en entier, résolue
 * dès qu'elle l'est, annulée si une donnée nécessaire n'a jamais été relevée.
 */
export function resolvePickem(spec: PickemSpec, ctx: PickemContext): PickemOutcome {
  const scope = inScope(spec, ctx);
  if (scope.length === 0 || scope.some((m) => !m.finished)) return { status: "pending" };
  const games = scope.flatMap((m) => m.games);

  switch (spec.template) {
    case "most_picked": {
      const counts = new Map<string, number>();
      for (const g of games) {
        const value = g.stats[spec.subject];
        if (typeof value === "string") counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      if (counts.size === 0) return cancelled("La statistique n'a été relevée sur aucune manche.");
      return { status: "resolved", correctOptionIds: topKeys(counts) };
    }
    case "best_on_stat": {
      const counts = new Map<string, number>();
      for (const g of games) {
        const value = g.stats[spec.subject];
        if (spec.statKind === "PLAYER" && typeof value === "string") {
          counts.set(value, (counts.get(value) ?? 0) + 1);
        } else if (spec.statKind === "NUMBER" && typeof value === "number" && g.winnerId) {
          // Valeur de la manche attribuée à son vainqueur
          counts.set(g.winnerId, (counts.get(g.winnerId) ?? 0) + value);
        }
      }
      if (counts.size === 0) return cancelled("La statistique n'a été relevée sur aucune manche.");
      return { status: "resolved", correctOptionIds: topKeys(counts) };
    }
    case "total": {
      const width = spec.bucketWidth ?? 1;
      // Manches jouées : score en manches (toujours relevé, même quand start.gg ne détaille pas les
      // manches), sinon le détail des manches ; null si ni l'un ni l'autre n'est connu
      const played = (m: PickemMatchData): number | null =>
        m.slots.length === 2 && m.slots.every((x) => x.score !== null)
          ? m.slots.reduce((sum, x) => sum + (x.score ?? 0), 0)
          : m.games.length > 0
            ? m.games.length
            : null;
      const multi = scope.filter((m) => m.bestOf > 1 && !m.isBye);
      if (multi.length > 0 && multi.every((m) => played(m) === null)) {
        return cancelled("Le nombre de manches n'a été relevé sur aucun match.");
      }
      const decisive = multi.filter((m) => (played(m) ?? 0) >= m.bestOf).length;
      const bucket = Math.min(3, Math.floor(decisive / width));
      return { status: "resolved", correctOptionIds: [`b${bucket}`] };
    }
    case "ranking": {
      const final = finalOf(spec, ctx);
      if (!final?.finished || !final.winnerId) return cancelled("La finale n'a pas de vainqueur.");
      if (spec.subject === "winner") {
        return { status: "resolved", correctOptionIds: [final.winnerId] };
      }
      if (spec.subject === "top4") {
        const stage = lastStageOf(spec, ctx);
        const semis = ctx.matches.filter(
          (m) => m.stageId === stage?.id && !m.isBye && m.round === final.round - 1,
        );
        const ids = new Set(
          [...semis.flatMap((m) => m.slots.map((s) => s.participantId)), final.winnerId].filter(
            (id): id is string => id !== null,
          ),
        );
        if (ids.size < 4) return cancelled("Moins de quatre participants dans le dernier carré.");
        return { status: "resolved", correctOptionIds: [...ids] };
      }
      // upset : vainqueur au plus grand écart de tête de série
      let best = 0;
      const winners = new Set<string>();
      for (const m of scope) {
        const winner = m.slots.find(
          (s) => s.participantId !== null && s.participantId === m.winnerId,
        );
        const loser = m.slots.find((s) => s.participantId !== m.winnerId);
        if (!winner?.participantId || winner.seed === null || loser?.seed == null) continue;
        const gap = winner.seed - loser.seed;
        if (gap <= 0 || gap < best) continue;
        if (gap > best) winners.clear();
        best = gap;
        winners.add(winner.participantId);
      }
      if (winners.size === 0) return cancelled("Aucune surprise : les favoris ont tous gagné.");
      return { status: "resolved", correctOptionIds: [...winners] };
    }
    case "yes_no": {
      const final = finalOf(spec, ctx);
      if (!final?.finished || !final.winnerId) return cancelled("La finale n'a pas de vainqueur.");
      if (spec.subject === "top_seed_wins") {
        const winner = final.slots.find((s) => s.participantId === final.winnerId);
        if (winner?.seed == null) return cancelled("Têtes de série inconnues.");
        return { status: "resolved", correctOptionIds: [winner.seed === 1 ? "yes" : "no"] };
      }
      // final_sweep : le perdant n'a gagné aucune manche
      const loser = final.slots.find((s) => s.participantId !== final.winnerId);
      if (loser?.score == null) return cancelled("Score de la finale inconnu.");
      return { status: "resolved", correctOptionIds: [loser.score === 0 ? "yes" : "no"] };
    }
  }
}

/** Points d'une réponse : ceux de la question si elle est juste, sinon 0. */
export const pickemAnswerPoints = (
  optionId: string | null,
  correctOptionIds: readonly string[],
  points: number,
): number => (optionId !== null && correctOptionIds.includes(optionId) ? points : 0);

/** Répartition des réponses en pourcentages entiers (somme 100, voir `sharePercents`). */
export function answerDistribution(
  optionIds: readonly string[],
  answers: readonly string[],
): { optionId: string; percent: number }[] {
  const percents = sharePercents(optionIds.map((id) => answers.filter((a) => a === id).length));
  return optionIds.map((optionId, i) => ({ optionId, percent: percents[i]! }));
}
