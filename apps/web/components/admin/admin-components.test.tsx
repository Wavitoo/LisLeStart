// @vitest-environment jsdom
import type { AdminMatch, ImportBatchView } from "@lislestart/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_GAMES } from "@/lib/api/mock-admin";
import { AnnouncerProvider } from "./announcer";
import { ImportPanel } from "./import-panel";
import { MatchAdmin } from "./match-admin";
import { PickemBuilder } from "./pickem-builder";
import { SeedingEditor } from "./seeding-editor";

/* Composants interactifs du back-office : ce qu'ils envoient aux actions serveur et ce qu'ils annoncent. */

const ok = (message = "Enregistré.") => ({ ok: true, message });
const actions = vi.hoisted(() => ({
  previewImport: vi.fn(),
  commitImport: vi.fn(),
  cancelImport: vi.fn(),
  undoImport: vi.fn(),
  recordResult: vi.fn(),
  scheduleMatch: vi.fn(),
  setSeeding: vi.fn(),
  createPickem: vi.fn(),
}));
vi.mock("@/app/admin/actions", () => actions);

const inShell = (node: ReactNode) => render(<AnnouncerProvider>{node}</AnnouncerProvider>);
/** Données envoyées par le dernier appel d'une action (state, FormData). */
const sent = (action: ReturnType<typeof vi.fn>) =>
  Object.fromEntries((action.mock.lastCall?.[1] as FormData).entries());

beforeEach(() => {
  vi.clearAllMocks();
  for (const action of Object.values(actions)) action.mockResolvedValue(ok());
});

const batch = (overrides: Partial<ImportBatchView> = {}): ImportBatchView =>
  ({
    id: "b1",
    canCommit: true,
    requiresConfirmation: false,
    errorCount: 0,
    issues: [],
    rows: [
      {
        line: 2,
        path: null,
        valid: true,
        data: { name: "Alpha", seed: "" },
        errors: [],
        warnings: [],
      },
    ],
    summary: { validRows: 1, errorRows: 0, warnings: 0 },
    ...overrides,
  }) as ImportBatchView;

describe("ImportPanel", () => {
  const panel = () =>
    inShell(
      <ImportPanel
        tournamentId="t1"
        stages={[{ id: "s1", name: "Poules" }]}
        imports={[
          {
            id: "i2",
            kind: "results",
            rowCount: 4,
            importedAt: "2026-12-20T10:00:00Z",
            undoable: true,
          },
          {
            id: "i1",
            kind: "participants",
            rowCount: 1,
            importedAt: "2026-12-19T10:00:00Z",
            undoable: false,
          },
        ]}
      />,
    );

  it("participants : contenu collé envoyé, aperçu, validation et abandon", async () => {
    actions.previewImport.mockResolvedValue({ ok: true, message: "1 ligne prête", batch: batch() });
    panel();
    fireEvent.change(screen.getByLabelText("Ou colle le contenu"), {
      target: { value: "name\nAlpha" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Vérifier le fichier" }));
    expect(
      await screen.findByRole("heading", { name: /Aperçu : 1 ligne valide/ }),
    ).toBeInTheDocument();
    expect(sent(actions.previewImport)).toMatchObject({
      tournamentId: "t1",
      kind: "participants",
      content: "name\nAlpha",
    });
    expect(screen.getByRole("cell", { name: "name : Alpha" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1 ligne prête");

    fireEvent.click(screen.getByRole("button", { name: /Valider l'import/ }));
    await waitFor(() => expect(actions.commitImport).toHaveBeenCalled());
    expect(sent(actions.commitImport)).toEqual({ batchId: "b1" });
    fireEvent.click(screen.getByRole("button", { name: "Abandonner" }));
    await waitFor(() => expect(actions.cancelImport).toHaveBeenCalled());
  });

  it("résultats : phase et correction ; erreurs de ligne et de fichier ; confirmation exigée", async () => {
    actions.previewImport.mockResolvedValue({
      ok: false,
      message: "2 erreur(s)",
      batch: batch({
        canCommit: false,
        errorCount: 2,
        issues: [
          {
            severity: "error",
            line: null,
            path: null,
            column: null,
            code: "empty_file",
            message: "Fichier vide.",
          },
        ],
        rows: [
          {
            line: 2,
            path: null,
            valid: false,
            data: { match: "" },
            errors: [
              {
                severity: "error",
                line: 2,
                path: null,
                column: "match",
                code: "required",
                message: "Valeur requise.",
              },
            ],
            warnings: [],
          },
        ],
        summary: { validRows: 0, errorRows: 2, warnings: 0 },
      }),
    });
    panel();
    fireEvent.click(screen.getByRole("radio", { name: "Résultats" }));
    expect(screen.getByLabelText("Phase concernée")).toHaveValue("s1");
    fireEvent.click(screen.getByLabelText(/Autoriser la correction/));
    fireEvent.change(screen.getByLabelText("Ou colle le contenu"), {
      target: { value: "match\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Vérifier le fichier" }));
    expect(await screen.findByText(/match : Valeur requise\./)).toBeInTheDocument();
    expect(screen.getByText("Fichier vide.")).toBeInTheDocument();
    expect(screen.getByText(/rien n'a été appliqué/)).toBeInTheDocument();
    expect(sent(actions.previewImport)).toMatchObject({
      kind: "results",
      stageId: "s1",
      allowCorrections: "on",
    });
    expect(screen.getByRole("status")).toHaveTextContent("Erreur : 2 erreur(s)");

    actions.previewImport.mockResolvedValue({
      ok: true,
      message: "ok",
      batch: batch({ requiresConfirmation: true }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Vérifier le fichier" }));
    expect(await screen.findByLabelText(/remis à zéro/)).toBeRequired();
  });

  it("fichier lu depuis le disque, imports appliqués et annulation du dernier", async () => {
    panel();
    const file = new File(["name\nBravo"], "equipes.csv", { type: "text/csv" });
    fireEvent.change(screen.getByLabelText("Fichier (.csv ou .json)"), {
      target: { files: [file] },
    });
    expect(await screen.findByText("Fichier lu : equipes.csv")).toBeInTheDocument();
    expect(screen.getByLabelText("Ou colle le contenu")).toHaveValue("name\nBravo");
    fireEvent.change(screen.getByLabelText("Fichier (.csv ou .json)"), { target: { files: [] } });

    expect(screen.getByText("Non annulable (import plus récent)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Annuler\s*l'import du/ }));
    await waitFor(() => expect(sent(actions.undoImport)).toEqual({ importId: "i2" }));
  });
});

describe("SeedingEditor", () => {
  const entries = [
    { id: "team-a", name: "Alpha" },
    { id: "team-b", name: "Bravo" },
    { id: "team-c", name: "Charlie" },
  ];

  it("ordre modifié au clavier, position annoncée, envoyé par équipe", async () => {
    inShell(<SeedingEditor stageId="s1" mode="manual" entries={entries} />);
    fireEvent.click(screen.getByRole("button", { name: /^Descendre\s*Alpha$/ }));
    expect(screen.getByText("Alpha : tête de série 2 sur 3.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Monter\s*Charlie$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Monter\s*Bravo$/ }));
    // Bornes : rien ne bouge au-delà de la première et de la dernière place
    fireEvent.click(screen.getByRole("button", { name: /^Monter\s*Bravo$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Descendre\s*Alpha$/ }));
    const order = within(screen.getByRole("list"))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(order[0]).toContain("Bravo");
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le seeding" }));
    await waitFor(() => expect(actions.setSeeding).toHaveBeenCalled());
    const form = actions.setSeeding.mock.lastCall?.[1] as FormData;
    expect(form.get("stageId")).toBe("s1");
    expect(form.getAll("order")).toEqual(["team-b", "team-c", "team-a"]);
  });

  it("mode automatique : liste masquée ; aucune inscription acceptée", () => {
    const { unmount } = inShell(<SeedingEditor stageId="s1" mode="auto" entries={entries} />);
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Manuel/ }));
    expect(screen.getByRole("list")).toBeInTheDocument();
    unmount();
    inShell(<SeedingEditor stageId="s1" mode="manual" entries={[]} />);
    expect(screen.getByText("Aucune inscription acceptée à classer.")).toBeInTheDocument();
  });
});

describe("MatchAdmin", () => {
  const match: AdminMatch = {
    id: "m1",
    stageName: "Phase finale",
    roundLabel: "Demie 1",
    bestOf: 3,
    scheduledAt: "2027-01-23T17:00:00Z",
    durationMinutes: 45,
    station: "Poste 1",
    stationId: "st1",
    status: "scheduled",
    slots: [
      { participantId: "p1", name: "Alpha", score: null },
      { participantId: "p2", name: "Bravo", score: null },
    ],
    winnerId: null,
    lateParticipantIds: ["p2"],
  };
  const stations = [
    { id: "st1", name: "Poste 1" },
    { id: "st2", name: "Poste 2" },
  ];

  it("planification : poste choisi par identifiant", async () => {
    inShell(<MatchAdmin match={match} tournamentId="t1" stations={stations} />);
    expect(screen.getByText(/retard : Bravo/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Poste"), { target: { value: "st2" } });
    fireEvent.click(screen.getByRole("button", { name: /^Planifier/ }));
    await waitFor(() =>
      expect(sent(actions.scheduleMatch)).toMatchObject({
        matchId: "m1",
        stationId: "st2",
        durationMinutes: "45",
      }),
    );
  });

  it("disqualification : motif et politique envoyés avec le tournoi", async () => {
    inShell(<MatchAdmin match={match} tournamentId="t1" stations={stations} />);
    fireEvent.change(screen.getByLabelText("Saisie"), { target: { value: "disqualification" } });
    fireEvent.change(screen.getByLabelText("Participant concerné"), { target: { value: "p2" } });
    fireEvent.change(screen.getByLabelText("Motif de la disqualification"), {
      target: { value: "Triche" },
    });
    fireEvent.change(screen.getByLabelText("Matchs déjà joués"), { target: { value: "void" } });
    fireEvent.click(screen.getByRole("button", { name: /^Enregistrer\s*le résultat/ }));
    await waitFor(() =>
      expect(sent(actions.recordResult)).toMatchObject({
        tournamentId: "t1",
        outcome: "disqualification",
        participantId: "p2",
        dqReason: "Triche",
        policy: "void",
      }),
    );
  });

  it("match joué : correction avec motif ; participants inconnus : pas de saisie", () => {
    const { unmount } = inShell(
      <MatchAdmin
        match={{
          ...match,
          status: "done",
          winnerId: "p1",
          slots: match.slots.map((s, i) => ({ ...s, score: i ? 1 : 2 })),
        }}
        tournamentId="t1"
        stations={stations}
      />,
    );
    expect(screen.getByRole("button", { name: /^Corriger/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Motif de la correction")).toBeRequired();
    unmount();
    inShell(
      <MatchAdmin
        match={{
          ...match,
          scheduledAt: null,
          durationMinutes: null,
          stationId: null,
          slots: [{ participantId: null, name: null, score: null }, match.slots[0]!],
        }}
        tournamentId="t1"
        stations={[]}
      />,
    );
    expect(screen.getByText("Résultat : en attente des participants.")).toBeInTheDocument();
  });
});

describe("PickemBuilder", () => {
  const statistics = MOCK_GAMES[0]?.statistics ?? [];

  it("modèle, portée, points et clôture choisis puis publiés", async () => {
    inShell(
      <PickemBuilder
        tournamentId="t1"
        source="internal"
        statistics={statistics}
        stages={[{ id: "s1", name: "Poules" }]}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: /Oui \/ non/ }));
    fireEvent.change(screen.getByLabelText("Portée"), { target: { value: "s1" } });
    fireEvent.change(screen.getByLabelText("Points"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Clôture"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Date de clôture (heure de Paris)"), {
      target: { value: "2027-01-23T18:00" },
    });
    expect(screen.getByText(/40 pts/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Publier/ }));
    await waitFor(() =>
      expect(sent(actions.createPickem)).toMatchObject({
        tournamentId: "t1",
        template: "yes_no",
        stageId: "s1",
        points: "40",
        publish: "1",
      }),
    );
  });

  it("aperçu : points vides, changement de modèle, clôture au début d'une phase", () => {
    inShell(
      <PickemBuilder
        tournamentId="t1"
        source="internal"
        statistics={statistics}
        stages={[{ id: "s1", name: "Poules" }]}
      />,
    );
    fireEvent.change(screen.getByLabelText("Points"), { target: { value: "" } });
    expect(screen.getByText(/\? pts/)).toBeInTheDocument();
    for (const radio of screen.getAllByRole("radio").filter((r) => !r.hasAttribute("disabled"))) {
      fireEvent.click(radio);
      expect(radio).toBeChecked();
    }
    fireEvent.change(screen.getByLabelText("Portée"), { target: { value: "s1" } });
    expect(screen.getAllByText(/Poules/).length).toBeGreaterThan(1);
  });

  it("sans statistiques relevées : modèles qui en dépendent désactivés", () => {
    inShell(<PickemBuilder tournamentId="t1" source="startgg" statistics={[]} stages={[]} />);
    const disabled = screen.getAllByRole("radio").filter((radio) => radio.hasAttribute("disabled"));
    expect(disabled.length).toBeGreaterThan(0);
  });
});
