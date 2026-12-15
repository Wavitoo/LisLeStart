import type { BracketMatch, BracketSlot, BracketStage } from "@lislestart/shared";

/*
 * Lectures des étapes sans arbre à élimination (poules, ronde suisse, FFA) à partir des tours et
 * matchs renvoyés par l'API, comme pour un arbre. Logique pure, testée dans formats.test.ts.
 */

export interface Entrant {
  id: string;
  name: string;
}

export interface Pool {
  entrants: Entrant[];
  /** Match entre deux participants, dans un sens ou dans l'autre. */
  between(a: string, b: string): BracketMatch | undefined;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Poules d'une étape round robin : les participants qui se rencontrent sont dans la même poule
 * (composantes connexes), dans l'ordre de leur première apparition.
 */
export function roundRobinPools(stage: BracketStage): Pool[] {
  const parent = new Map<string, string>();
  const names = new Map<string, string>();
  const find = (id: string): string => {
    const up = parent.get(id) ?? id;
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  const byPair = new Map<string, BracketMatch>();
  for (const match of stage.rounds.flatMap((round) => round.matches)) {
    const ids = match.slots.flatMap((s) => (s.participantId ? [s.participantId] : []));
    match.slots.forEach((s) => {
      if (s.participantId && !names.has(s.participantId)) {
        names.set(s.participantId, s.name ?? s.participantId);
        parent.set(s.participantId, s.participantId);
      }
    });
    const [a, b] = ids;
    if (a && b) {
      byPair.set(pairKey(a, b), match);
      parent.set(find(a), find(b));
    }
  }
  const pools = new Map<string, Entrant[]>();
  for (const [id, name] of names) {
    const root = find(id);
    pools.set(root, [...(pools.get(root) ?? []), { id, name }]);
  }
  return [...pools.values()].map((entrants) => ({
    entrants,
    between: (a, b) => byPair.get(pairKey(a, b)),
  }));
}

/** Résultat d'un match du point de vue d'un participant : victoire, défaite, nul ou à jouer. */
export function resultFor(
  match: BracketMatch,
  participantId: string,
): { outcome: "win" | "loss" | "draw" | "pending"; score: string | null } {
  const mine = match.slots.find((s) => s.participantId === participantId);
  const other = match.slots.find((s) => s.participantId !== participantId);
  if (match.status !== "done" || mine?.score == null || other?.score == null) {
    return { outcome: "pending", score: null };
  }
  const score = `${mine.score}-${other.score}`;
  if (match.winnerId === participantId) return { outcome: "win", score };
  if (match.winnerId) return { outcome: "loss", score };
  return { outcome: "draw", score };
}

export interface PathCell {
  match: BracketMatch;
  outcome: "win" | "loss" | "draw" | "pending";
  score: string | null;
  /** Adversaire(s) du match, noms séparés par « , » (FFA). */
  opponents: string;
}

export interface ParticipantPath {
  entrant: Entrant;
  /** Une case par tour ; null quand le participant n'y joue pas. */
  cells: (PathCell | null)[];
  wins: number;
  losses: number;
}

/**
 * Parcours de chaque participant tour après tour (résultat, score, adversaire), classé par
 * victoires puis défaites, ordre d'apparition en cas d'égalité.
 */
export function participantPaths(stage: BracketStage): ParticipantPath[] {
  const paths = new Map<string, ParticipantPath>();
  stage.rounds.forEach((round, index) => {
    for (const match of round.matches) {
      for (const slot of match.slots) {
        if (!slot.participantId) continue;
        const id = slot.participantId;
        const path = paths.get(id) ?? {
          entrant: { id, name: slot.name ?? id },
          cells: Array<PathCell | null>(stage.rounds.length).fill(null),
          wins: 0,
          losses: 0,
        };
        paths.set(id, path);
        const { outcome, score } = resultFor(match, id);
        if (outcome === "win") path.wins += 1;
        if (outcome === "loss") path.losses += 1;
        const opponents = match.slots
          .filter((other) => other.participantId && other.participantId !== id)
          .map((other) => other.name ?? other.participantId)
          .join(", ");
        path.cells[index] = { match, outcome, score, opponents };
      }
    }
  });
  return [...paths.values()]
    .map((path, order) => ({ path, order }))
    .sort((x, y) => y.path.wins - x.path.wins || x.path.losses - y.path.losses || x.order - y.order)
    .map(({ path }) => path);
}

/**
 * Manche FFA classée : points décroissants, places ex æquo partagées (1, 2, 2, 4). Sans résultat,
 * l'ordre d'inscription est gardé et `rank` vaut null.
 */
export function ffaRanking(match: BracketMatch): { slot: BracketSlot; rank: number | null }[] {
  const slots = match.slots.filter((s) => s.participantId);
  if (slots.some((s) => s.score === null)) return slots.map((slot) => ({ slot, rank: null }));
  const sorted = [...slots].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return sorted.map((slot) => ({
    slot,
    rank: sorted.findIndex((other) => other.score === slot.score) + 1,
  }));
}
