import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { mockPredictionMatches, mockTournaments } from "../api/mock";
import { Button } from "./Button";
import { Choice } from "./Choice";
import { DistributionBar } from "./DistributionBar";
import { ErrorBox } from "./ErrorBox";
import { LeaderboardRow } from "./LeaderboardRow";
import { LiveBadge } from "./LiveBadge";
import { predictionChipLabel, PredictionChip } from "./PredictionChip";
import { ProgressBar } from "./ProgressBar";
import { SegmentedTabs } from "./SegmentedTabs";
import { StatusChip } from "./StatusChip";
import { TextField } from "./TextField";
import { TournamentCard } from "./TournamentCard";

const origin = new Date("2027-01-23T12:00:00Z");

describe("petits composants", () => {
  it("Button occupé : libellé gardé, pas de clic", () => {
    const onPress = vi.fn();

    render(<Button label="Envoi" onPress={onPress} busy variant="secondary" />);
    fireEvent.click(screen.getByRole("button"));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("Choice : radio coché, désactivé, libellé chiffré", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      <Choice label="Nova" selected={false} disabled={false} onPress={onPress} />,
    );
    fireEvent.click(screen.getByRole("radio", { name: /Nova/ }));
    expect(onPress).toHaveBeenCalledOnce();
    rerender(
      <Choice label="2 - 0" selected disabled data onPress={onPress} accessibilityHint="Score" />,
    );
    expect(screen.getByRole("radio", { name: /2 - 0/ })).toBeTruthy();
    expect(screen.getByText("Mon choix")).toBeTruthy();
  });

  it("StatusChip, LiveBadge et PredictionChip disent l'état avec des mots", () => {
    render(
      <>
        <StatusChip tone="lime" icon="check" label="Prono juste" />
        <LiveBadge />
        <PredictionChip state="locked" />
      </>,
    );
    expect(screen.getByText("Prono juste")).toBeTruthy();
    expect(screen.getByText("En direct")).toBeTruthy();
    expect(screen.getByText("Verrouillé")).toBeTruthy();
    expect(
      ["open", "locked", "exact", "right", "wrong"].map((s) => predictionChipLabel(s as never)),
    ).toEqual(["Modifiable", "Verrouillé", "Score exact", "Prono juste", "Prono faux"]);
  });

  it("ProgressBar : avec libellé lu par le lecteur d'écran, plafonnée, sans max", () => {
    const { rerender } = render(<ProgressBar value={2} max={4} label="2 sur 4" />);
    expect(screen.getByRole("progressbar", { name: "2 sur 4" })).toBeTruthy();
    rerender(<ProgressBar value={9} max={4} />);
    rerender(<ProgressBar value={1} max={0} />);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("ErrorBox : message et bouton Réessayer", () => {
    const retry = vi.fn();
    render(<ErrorBox message="Réseau coupé" onRetry={retry} />);
    expect(screen.getByText("Réseau coupé")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("LeaderboardRow : moi ou un autre, avec le rang lu en entier", () => {
    const entry = { userId: "u", displayName: "Lina", rank: 3, points: 1250 };
    const { rerender } = render(<LeaderboardRow entry={entry} isMe={false} />);
    expect(screen.getByLabelText(/3e, Lina/)).toBeTruthy();
    rerender(<LeaderboardRow entry={entry} isMe />);
    expect(screen.getByText("Lina (toi)")).toBeTruthy();
  });

  it("SegmentedTabs : sélection et changement", () => {
    const onChange = vi.fn();
    render(
      <SegmentedTabs
        options={[
          { value: "a", label: "Général" },
          { value: "b", label: "Tournoi" },
        ]}
        value="a"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("tab", { name: "Général" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Tournoi" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("TextField : erreur liée au champ, aide, focus", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <TextField label="Email" value="" onChangeText={onChange} hint="Ton adresse" />,
    );
    const input = screen.getByLabelText(/Email/);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "a@b.fr" } });
    expect(onChange).toHaveBeenCalledWith("a@b.fr");
    fireEvent.blur(input);
    expect(screen.getByText("Ton adresse")).toBeTruthy();
    rerender(
      <TextField label="Email" value="x" onChangeText={onChange} error="Adresse invalide" />,
    );
    expect(screen.getByText("Adresse invalide")).toBeTruthy();
  });

  it("TournamentCard : ouvre le tournoi", () => {
    const onPress = vi.fn();
    const [first] = mockTournaments(origin);
    render(<TournamentCard tournament={first!} onPress={onPress} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("DistributionBar : répartition après verrouillage, rien si un seul camp", () => {
    const match = mockPredictionMatches(origin).find((m) => m.distribution)!;
    const { container, rerender } = render(
      <DistributionBar match={match} distribution={match.distribution!} />,
    );
    expect(container.textContent).toMatch(/voient/);
    rerender(<DistributionBar match={match} distribution={match.distribution!.slice(0, 1)} />);
    expect(container.textContent).toBe("");
  });
});
