import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminApi } from "@/lib/api/admin-api";

/*
 * Actions serveur du back-office : contrôle du formulaire et du rôle avant tout appel à l'API.
 * L'API refait ses propres contrôles ; ici, on vérifie qu'un formulaire invalide ne part pas.
 */

const ok = { ok: true, message: "ok" };
const api = {
  recordResult: vi.fn(async () => ok),
  previewImport: vi.fn(async () => ok),
  commitImport: vi.fn(async () => ok),
  createStation: vi.fn(async () => ok),
  scheduleMatch: vi.fn(async () => ok),
  setSeeding: vi.fn(async () => ok),
};
let role: "admin" | "spectator" = "admin";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/api/server", () => ({
  getCurrentUser: async () => ({ role }),
  getAdminApi: async () => api as unknown as AdminApi,
}));

const actions = await import("./actions");
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
};

beforeEach(() => {
  role = "admin";
  vi.clearAllMocks();
});

describe("disqualification", () => {
  const base = { matchId: "m1", tournamentId: "t1", outcome: "disqualification", bestOf: "3" };

  it("sans motif : refusée, rien n'est envoyé", async () => {
    const result = await actions.recordResult(null, form({ ...base, participantId: "p1" }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/motif de la disqualification/);
    expect(api.recordResult).not.toHaveBeenCalled();
  });

  it("avec motif : tournoi, politique et motif transmis", async () => {
    await actions.recordResult(
      null,
      form({ ...base, participantId: "p1", dqReason: "Triche avérée", policy: "void" }),
    );
    expect(api.recordResult).toHaveBeenCalledWith(
      "m1",
      { outcome: "disqualification", participantId: "p1", reason: "Triche avérée", policy: "void" },
      { tournamentId: "t1", bestOf: 3, correction: null },
    );
  });

  it("politique inconnue : matchs conservés par défaut", async () => {
    await actions.recordResult(
      null,
      form({ ...base, participantId: "p1", dqReason: "Triche avérée", policy: "autre" }),
    );
    expect(api.recordResult).toHaveBeenCalledWith(
      "m1",
      expect.objectContaining({ policy: "keep" }),
      expect.anything(),
    );
  });
});

describe("aperçu d'import", () => {
  it("contenu inconnu, fichier vide, phase manquante : refusés sans appel", async () => {
    const t = { tournamentId: "t1", content: "a,b\n1,2" };
    expect((await actions.previewImport(null, form({ ...t, kind: "autre" }))).ok).toBe(false);
    expect(
      (await actions.previewImport(null, form({ ...t, kind: "participants", content: " " }))).ok,
    ).toBe(false);
    const noStage = await actions.previewImport(null, form({ ...t, kind: "results" }));
    expect(noStage.message).toMatch(/phase/);
    expect(api.previewImport).not.toHaveBeenCalled();
  });

  it("réservé aux administrateurs", async () => {
    role = "spectator";
    const result = await actions.previewImport(
      null,
      form({ tournamentId: "t1", kind: "participants", content: "name\nA" }),
    );
    expect(result.ok).toBe(false);
    expect(api.previewImport).not.toHaveBeenCalled();
  });

  it("fichier transmis avec son nom ; nom par défaut selon le format", async () => {
    await actions.previewImport(
      null,
      form({
        tournamentId: "t1",
        kind: "seeding",
        stageId: "s1",
        content: '{"kind":"seeding"}',
        allowCorrections: "on",
      }),
    );
    expect(api.previewImport).toHaveBeenCalledWith("t1", {
      kind: "seeding",
      stageId: "s1",
      allowCorrections: true,
      fileName: "import.json",
      content: '{"kind":"seeding"}',
    });
  });

  it("validation : confirmation des invalidations transmise", async () => {
    await actions.commitImport(null, form({ batchId: "b1", confirmInvalidation: "on" }));
    expect(api.commitImport).toHaveBeenCalledWith("b1", true);
  });
});

describe("planning, postes et seeding", () => {
  it("poste sans nom ou trop long : refusé", async () => {
    expect((await actions.createStation(null, form({ tournamentId: "t1", name: "" }))).ok).toBe(
      false,
    );
    expect(
      (await actions.createStation(null, form({ tournamentId: "t1", name: "x".repeat(81) }))).ok,
    ).toBe(false);
    expect(api.createStation).not.toHaveBeenCalled();
  });

  it("planification : identifiant de poste et durée estimée", async () => {
    await actions.scheduleMatch(
      null,
      form({ matchId: "m1", scheduledAt: "", durationMinutes: "45", stationId: "st1" }),
    );
    expect(api.scheduleMatch).toHaveBeenCalledWith("m1", {
      scheduledAt: null,
      estimatedDurationMinutes: 45,
      stationId: "st1",
    });
  });

  it("seeding : envoyé pour la phase, ordre des équipes conservé", async () => {
    const data = form({ stageId: "s1", mode: "manual" });
    data.append("order", "team-b");
    data.append("order", "team-a");
    await actions.setSeeding(null, data);
    expect(api.setSeeding).toHaveBeenCalledWith("s1", "manual", ["team-b", "team-a"]);
  });
});
