import type { PredictionMatch } from "@lislestart/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { LiveMatchCard } from "./LiveMatchCard";
import { MyPredictionRow } from "./MyPredictionRow";
import { PredictionCard } from "./PredictionCard";

const NOW = new Date("2027-01-23T12:00:00Z");
const slot = (id: string | null, score: number | null = null) =>
  ({ participantId: id, name: id ? `Équipe ${id}` : null, score }) as never;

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
    predictionCount: 1234,
    ...over,
  } as PredictionMatch;
}

const done = (a: number, b: number, mine: PredictionMatch["myPrediction"]) =>
  match({ status: "done", slots: [slot("a", a), slot("b", b)], myPrediction: mine });

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));

describe("PredictionCard", () => {
  const props = { serverNow: NOW, signedIn: true, onSignIn: vi.fn() };

  it("choisit, ajoute puis retire un score exact, valide", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<PredictionCard {...props} match={match()} onSave={onSave} />);
    fireEvent.click(screen.getByRole("radio", { name: /Équipe a/ }));
    const scores = screen.getAllByRole("radio").filter((r) => /–/.test(r.textContent ?? ""));
    expect(scores.length).toBe(2);
    fireEvent.click(scores[0]!);
    fireEvent.click(screen.getAllByRole("radio").filter((r) => /–/.test(r.textContent ?? ""))[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Valider mon prono" }));
    await flush();
    expect(onSave).toHaveBeenCalledWith({ winnerId: "a", score: null });
    expect(document.body.textContent).toMatch(/Prono enregistré/);
  });

  it("refus du serveur, erreur inconnue, match sans score (BO1) ni horaire", async () => {
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("Prono fermé.", 409))
      .mockRejectedValueOnce(new Error("boom"));
    render(
      <PredictionCard {...props} match={match({ bestOf: 1, locksAt: null })} onSave={onSave} />,
    );
    expect(screen.queryByText(/Score exact/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Équipe b/ }));
    fireEvent.click(screen.getByRole("button", { name: "Valider mon prono" }));
    await flush();
    expect(document.body.textContent).toMatch(/Prono fermé\./);
    fireEvent.click(screen.getByRole("button", { name: "Valider mon prono" }));
    await flush();
    expect(document.body.textContent).toMatch(/n'a pas pu être enregistré/);
  });

  it("verrouillé : tout est désactivé ; déconnecté : invite à se connecter", () => {
    const { unmount } = render(
      <PredictionCard {...props} match={match({ status: "live" })} onSave={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Prono fermé" })).toBeTruthy();
    unmount();
    const onSignIn = vi.fn();
    render(
      <PredictionCard
        {...props}
        signedIn={false}
        onSignIn={onSignIn}
        match={match({ slots: [slot("a"), slot(null)] })}
        onSave={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Se connecter pour pronostiquer" }));
    expect(onSignIn).toHaveBeenCalled();
  });

  it("reprend un prono enregistré avec son score", () => {
    render(
      <PredictionCard
        {...props}
        match={match({ myPrediction: { winnerId: "b", score: [1, 2] } })}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Prono enregistré" })).toBeTruthy();
  });
});

describe("LiveMatchCard", () => {
  it("en cours sans prono, avec répartition", () => {
    render(
      <LiveMatchCard
        match={match({
          status: "live",
          slots: [slot("a", 1), slot("b", 0)],
          distribution: [
            { participantId: "a", percent: 70 },
            { participantId: "b", percent: 30 },
          ] as never,
        })}
      />,
    );
    expect(document.body.textContent).toMatch(/Match en cours/);
    expect(document.body.textContent).toMatch(/1 234 pronostics|1\s234 pronostics/);
  });

  it("terminé avec prono exact, juste (score manqué), faux, et participants inconnus", () => {
    for (const [match_, text] of [
      [done(2, 1, { winnerId: "a", score: [2, 1] }), /Terminé/],
      [done(2, 0, { winnerId: "a", score: [2, 1] }), /Score exact manqué/],
      [done(2, 1, { winnerId: "b", score: null }), /Ton prono/],
      [match({ status: "live", slots: [] }), /À déterminer/],
    ] as const) {
      const { unmount } = render(<LiveMatchCard match={match_} />);
      expect(document.body.textContent).toMatch(text);
      unmount();
    }
  });
});

describe("MyPredictionRow", () => {
  it("ouvert, en direct, terminé, score manqué", () => {
    for (const [match_, text] of [
      [match({ myPrediction: { winnerId: "a", score: [2, 0] } }), /Ton prono/],
      [
        match({
          status: "live",
          slots: [slot("a", 1), slot("b", 1)],
          myPrediction: { winnerId: "a", score: null },
        }),
        /En direct/,
      ],
      [done(2, 0, { winnerId: "a", score: [2, 1] }), /Score final/],
      [done(0, 2, { winnerId: "a", score: null }), /Score final/],
    ] as const) {
      const { unmount } = render(<MyPredictionRow match={match_} serverNow={NOW} />);
      expect(document.body.textContent).toMatch(text);
      unmount();
    }
  });

  it("sans prono : rien", () => {
    const { container } = render(<MyPredictionRow match={match()} serverNow={NOW} />);
    expect(container.textContent).toBe("");
  });
});

describe("MyPredictionRow : cas sans emplacements", () => {
  it("match en direct sans emplacement ni score", () => {
    render(
      <MyPredictionRow
        match={match({
          status: "live",
          slots: [],
          myPrediction: { winnerId: "a", score: null },
        })}
        serverNow={NOW}
      />,
    );
    expect(document.body.textContent).toMatch(/0 – 0/);
  });
});
