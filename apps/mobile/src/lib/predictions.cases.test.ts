import type { PredictionMatch } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  applyMatchUpdate,
  draftFrom,
  featuredMatches,
  formatCount,
  isLocked,
  isPredictable,
  missedScore,
  myPredictions,
  predictionLabel,
  predictionOutcome,
  predictionState,
  scoreOptions,
  slotName,
  submitButton,
  toPredictionInput,
  winnerOf,
} from "./predictions";

const NOW = new Date("2027-01-23T12:00:00Z");
const slot = (id: string | null, score: number | null = null) =>
  ({
    participantId: id,
    name: id ? `Équipe ${id}` : null,
    score,
  }) as never;

function match(over: Partial<PredictionMatch> = {}): PredictionMatch {
  return {
    id: "m",
    tournamentId: "t",
    tournamentName: "Coupe",
    roundLabel: "Finale",
    bestOf: 3,
    status: "scheduled",
    locksAt: "2027-01-23T13:00:00Z",
    slots: [slot("a"), slot("b")],
    myPrediction: null,
    distribution: null,
    predictionCount: 0,
    ...over,
  } as PredictionMatch;
}

const done = (a: number | null, b: number | null, mine: PredictionMatch["myPrediction"]) =>
  match({ status: "done", slots: [slot("a", a), slot("b", b)], myPrediction: mine });

describe("verrouillage et jouabilité", () => {
  it("verrouillé si le match n'est plus programmé ou si l'heure est passée", () => {
    expect(isLocked(match(), NOW)).toBe(false);
    expect(isLocked(match({ status: "live" }), NOW)).toBe(true);
    expect(isLocked(match({ status: "called" }), NOW)).toBe(false);
    expect(isLocked(match({ locksAt: "2027-01-23T11:00:00Z" }), NOW)).toBe(true);
    expect(isLocked(match({ locksAt: null }), NOW)).toBe(false);
  });

  it("jouable seulement avec deux participants connus", () => {
    expect(isPredictable(match())).toBe(true);
    expect(isPredictable(match({ slots: [slot("a"), slot(null)] }))).toBe(false);
    expect(isPredictable(match({ slots: [slot("a")] }))).toBe(false);
  });
});

describe("matchs à la une", () => {
  it("en direct sinon dernier terminé ; prochain match jouable le plus proche", () => {
    const live = match({ id: "live", status: "live" });
    const old = done(2, 0, null);
    const recent = { ...done(2, 1, null), id: "recent", locksAt: "2027-01-23T14:00:00Z" };
    const soon = match({ id: "soon", locksAt: "2027-01-23T12:30:00Z" });
    const later = match({ id: "later", locksAt: null });
    expect(featuredMatches([old, recent, live, later, soon], NOW)).toMatchObject({
      current: { id: "live" },
      next: { id: "soon" },
    });
    expect(featuredMatches([old, recent], NOW).current?.id).toBe("recent");
    expect(featuredMatches([], NOW)).toEqual({ current: null, next: null });
  });
});

describe("résultat d'un prono", () => {
  it("vainqueur : seulement après la fin, jamais à égalité ou sans score", () => {
    expect(winnerOf(match())).toBeNull();
    expect(winnerOf(done(2, 1, null))).toBe("a");
    expect(winnerOf(done(0, 2, null))).toBe("b");
    expect(winnerOf(done(1, 1, null))).toBeNull();
    expect(winnerOf(done(null, 1, null))).toBeNull();
    expect(winnerOf(match({ status: "done", slots: [slot("a", 1)] }))).toBeNull();
  });

  it("exact, juste, faux, ou rien", () => {
    expect(predictionOutcome(done(2, 1, null))).toBeNull();
    expect(predictionOutcome(match({ myPrediction: { winnerId: "a", score: null } }))).toBeNull();
    expect(predictionOutcome(done(2, 1, { winnerId: "b", score: null }))).toBe("wrong");
    expect(predictionOutcome(done(2, 1, { winnerId: "a", score: [2, 1] }))).toBe("exact");
    expect(predictionOutcome(done(2, 0, { winnerId: "a", score: [2, 1] }))).toBe("right");
    expect(predictionOutcome(done(2, 0, { winnerId: "a", score: null }))).toBe("right");
  });

  it("score exact manqué : seulement pour un vainqueur juste avec un score", () => {
    expect(missedScore(done(2, 0, { winnerId: "a", score: [2, 1] }))).toBe("2 – 0");
    expect(missedScore(done(2, 0, { winnerId: "a", score: null }))).toBeNull();
    expect(missedScore(done(2, 1, { winnerId: "a", score: [2, 1] }))).toBeNull();
  });

  it("état d'un prono : ouvert, verrouillé ou résultat", () => {
    expect(predictionState(match(), NOW)).toBeNull();
    const mine = { winnerId: "a", score: null };
    expect(predictionState(match({ myPrediction: mine }), NOW)).toBe("open");
    expect(predictionState(match({ myPrediction: mine, status: "live" }), NOW)).toBe("locked");
    expect(predictionState(done(2, 1, mine), NOW)).toBe("right");
  });
});

describe("libellés et formats", () => {
  it("noms, étiquettes, séparateur de milliers", () => {
    expect(slotName(match(), "a")).toBe("Équipe a");
    expect(slotName(match(), "zz")).toBe("À déterminer");
    expect(predictionLabel(match())).toBeNull();
    expect(predictionLabel(match({ myPrediction: { winnerId: "a", score: null } }))).toBe(
      "Équipe a",
    );
    expect(predictionLabel(match({ myPrediction: { winnerId: "b", score: [1, 2] } }))).toBe(
      "Équipe b, 2 – 1",
    );
    expect(formatCount(1234567.4)).toMatch(/^1\s234\s567$/);
    expect(scoreOptions(1)).toEqual([]);
    expect(scoreOptions(5)).toEqual([
      [3, 0],
      [3, 1],
      [3, 2],
    ]);
  });
});

describe("mes pronos et brouillon", () => {
  it("tri : ouverts, verrouillés, puis terminés ; sans prono exclus", () => {
    const mine = { winnerId: "a", score: null };
    const open = match({ id: "open", myPrediction: mine });
    const locked = match({ id: "locked", status: "live", myPrediction: mine });
    const over = { ...done(2, 1, mine), id: "over" };
    const none = match({ id: "none" });
    const otherOpen = match({ id: "open2", myPrediction: mine, locksAt: null });
    expect(myPredictions([over, locked, none, otherOpen, open], NOW).map((m) => m.id)).toEqual([
      "open",
      "open2",
      "locked",
      "over",
    ]);
  });

  it("brouillon à partir d'un prono enregistré, avec ou sans score", () => {
    expect(draftFrom(match())).toEqual({ winnerId: null, score: null });
    expect(draftFrom(match({ myPrediction: { winnerId: "b", score: [1, 2] } }))).toEqual({
      winnerId: "b",
      score: [2, 1],
    });
    expect(draftFrom(match({ myPrediction: { winnerId: "a", score: null } })).score).toBeNull();
  });

  it("entrée du serveur : vainqueur inconnu refusé, score orienté, pas de score en BO1", () => {
    expect(toPredictionInput(match(), { winnerId: null, score: null })).toBeNull();
    expect(toPredictionInput(match(), { winnerId: "zz", score: null })).toBeNull();
    expect(toPredictionInput(match(), { winnerId: "b", score: [2, 1] })).toEqual({
      winnerId: "b",
      score: [1, 2],
    });
    expect(toPredictionInput(match({ bestOf: 1 }), { winnerId: "a", score: [2, 1] })).toEqual({
      winnerId: "a",
      score: null,
    });
  });
});

describe("bouton de validation", () => {
  const ok = { locked: false, saving: false, signedIn: true };
  it("tous les états", () => {
    const draft = { winnerId: "a", score: null };
    expect(submitButton(match(), draft, { ...ok, locked: true }).label).toBe("Prono fermé");
    expect(submitButton(match(), draft, { ...ok, signedIn: false }).action).toBe("signIn");
    expect(submitButton(match(), draft, { ...ok, saving: true }).label).toBe("Enregistrement…");
    expect(submitButton(match(), { winnerId: null, score: null }, ok).label).toBe(
      "Choisis un vainqueur",
    );
    expect(submitButton(match(), draft, ok).label).toBe("Valider mon prono");
    const saved = match({ myPrediction: { winnerId: "a", score: null } });
    expect(submitButton(saved, draft, ok)).toMatchObject({
      label: "Prono enregistré",
      disabled: true,
    });
    expect(submitButton(saved, { winnerId: "b", score: null }, ok).label).toBe(
      "Modifier mon prono",
    );
  });
});

describe("direct", () => {
  it("met à jour le statut et les scores du match visé seulement", () => {
    const a = match({ id: "x" });
    const b = match({ id: "y" });
    const updated = applyMatchUpdate([a, b], {
      matchId: "x",
      tournamentId: "t",
      status: "live",
      slots: [{ participantId: "a", score: 1 }],
    } as never);
    expect(updated[1]).toBe(b);
    expect(updated[0]).toMatchObject({ status: "live" });
    expect(updated[0]!.slots[0]!.score).toBe(1);
    expect(updated[0]!.slots[1]!.score).toBeNull();
  });
});
