/**
 * Mapping pur avec les fixtures synthétiques de #58 : tournoi à 8 en élimination double, cas
 * limites, champs absents, phase non prise en charge, données personnelles ajoutées à la main.
 */
import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../src/connectors/connector.errors";
import type { ImportedTournament } from "../../src/connectors/connector.types";
import {
  buildImportedTournament,
  cleanName,
  mapSet,
  mapTournament,
  Warnings,
} from "../../src/connectors/startgg/startgg.mapper";
import { readFixture } from "../startgg/fake-transport";
import { useNoNetwork } from "../startgg/no-network";
import { EVENT_REFERENCE, harness, injectPii, leakedPii } from "./helpers";

useNoNetwork();

const setOf = (file: string) => mapSet((readFixture(file) as { data: { set: unknown } }).data.set);

async function imported(transforms = {}): Promise<ImportedTournament> {
  return harness(transforms).connector.fetchEvent(EVENT_REFERENCE);
}

describe("événement 10 : élimination double à 8", () => {
  it("comptes : 1 phase, 8 participants, 14 matchs, 38 manches", async () => {
    const t = await imported();
    expect(t.source).toBe("STARTGG");
    expect(t.externalId).toBe("10");
    expect(t.sourceSlug).toBe(EVENT_REFERENCE);
    expect(t.stages).toHaveLength(1);
    const [stage] = t.stages;
    expect(stage).toMatchObject({ format: "double_elimination", winnersRoundCount: 3, order: 1 });
    expect(t.participants).toHaveLength(8);
    expect(stage!.matches).toHaveLength(14);
    expect(stage!.matches.reduce((n, m) => n + m.games.length, 0)).toBe(38);
    expect(t.standings).toHaveLength(8);
  });

  it("participants : nom public et tête de série, rien d'autre", async () => {
    const t = await imported();
    expect(t.participants[0]).toEqual({ externalId: "501", name: "Joueur 1", seed: 1 });
    for (const p of t.participants)
      expect(Object.keys(p).sort()).toEqual(["externalId", "name", "seed"]);
  });

  it("numérotation de la plateforme : gagnants 1-3, perdants 4-7, grande finale 8", async () => {
    const [stage] = (await imported()).stages;
    const keys = stage!.matches.map((m) => `${m.bracket}:${m.round}.${m.number}`);
    expect(keys).toEqual([
      "winners:1.1",
      "winners:1.2",
      "winners:1.3",
      "winners:1.4",
      "winners:2.1",
      "winners:2.2",
      "winners:3.1",
      "losers:4.1",
      "losers:4.2",
      "losers:5.1",
      "losers:5.2",
      "losers:6.1",
      "losers:7.1",
      "grand_final:8.1",
    ]);
  });

  it("liens : le match n reçoit les vainqueurs de 2n−1 et 2n ; les descentes sont des perdants", async () => {
    const [stage] = (await imported()).stages;
    const at = (round: number, number: number) =>
      stage!.matches.find((m) => m.round === round && m.number === number)!;
    expect(at(2, 1).slots.map((s) => [s.from, s.fromResult])).toEqual([
      [{ round: 1, number: 1 }, "winner"],
      [{ round: 1, number: 2 }, "winner"],
    ]);
    expect(at(1, 1).slots.map((s) => s.from)).toEqual([null, null]);
    expect(at(4, 2).slots.map((s) => s.fromResult)).toEqual(["loser", "loser"]);
    // Grande finale : vainqueur des gagnants et vainqueur des perdants
    expect(at(8, 1).slots.map((s) => [s.from, s.fromResult])).toEqual([
      [{ round: 3, number: 1 }, "winner"],
      [{ round: 7, number: 1 }, "winner"],
    ]);
  });

  it("seeds, scores, manches, personnages et cartes", async () => {
    const [stage] = (await imported()).stages;
    const first = stage!.matches.find((m) => m.externalId === "2001")!;
    expect(first.slots.map((s) => [s.participantRef, s.seed])).toEqual([
      ["501", 1],
      ["508", 8],
    ]);
    expect(first).toMatchObject({ status: "done", winnerRef: "501", gamesWon: [2, 0], bestOf: 3 });
    expect(first.games[0]).toEqual({
      number: 1,
      scores: [2, 0],
      winnerSlot: 0,
      stats: {
        personnage_1: "Personnage Alpha",
        personnage_2: "Personnage Delta",
        carte: "Carte Nord",
      },
    });
    const t = await imported();
    expect(t.game).toEqual({
      name: "Jeu Exemple",
      characters: [
        "Personnage Alpha",
        "Personnage Bravo",
        "Personnage Charlie",
        "Personnage Delta",
      ],
      maps: ["Carte Est", "Carte Nord", "Carte Sud"],
    });
  });

  it("aucune date de début à la source : le mapping la laisse nulle (l'import met l'heure du serveur)", async () => {
    const [stage] = (await imported()).stages;
    expect(stage!.matches.every((m) => m.startedAt === null)).toBe(true);
  });
});

describe("cas limites", () => {
  it("set non joué : aucun vainqueur, aucun score", () => {
    const s = setOf("set-unplayed.json");
    expect(s.winnerId).toBeNull();
    expect(s.slots.every((slot) => slot.score === null)).toBe(true);
  });

  it("disqualification : forfait, score négatif ramené à 0, aucune manche", async () => {
    const h = harness({
      EventSets: (body: unknown) => {
        const b = body as { data: { event: { sets: { nodes: unknown[] } } } };
        const dq = (readFixture("set-dq.json") as { data: { set: Record<string, unknown> } }).data
          .set;
        const nodes = b.data.event.sets.nodes as Record<string, unknown>[];
        // Le set 2001 devient une disqualification de l'emplacement 1
        const target = nodes.find((n) => n.id === 2001);
        if (target) {
          target.slots = (target.slots as Record<string, unknown>[]).map((slot, i) => ({
            ...slot,
            standing: { stats: { score: { value: i === 0 ? 0 : -1 } } },
          }));
          target.games = dq.games;
        }
        return b;
      },
    });
    const t = await h.connector.fetchEvent(EVENT_REFERENCE);
    const m = t.stages[0]!.matches.find((x) => x.externalId === "2001")!;
    expect(m).toMatchObject({ status: "forfeit", winnerRef: "501", gamesWon: [0, 0], games: [] });
  });

  it("champs absents : valeurs nulles et avertissements, jamais d'échec", () => {
    const t = mapTournament(
      (readFixture("tournament-minimal.json") as { data: Record<string, unknown> }).data,
    )!;
    expect(t).toMatchObject({ startAt: null, endAt: null, isOnline: null });
    const warnings = new Warnings();
    const built = buildImportedTournament({
      tournament: t,
      event: t.events[0]!,
      phases: [],
      groupsByPhase: new Map(),
      entrants: [],
      sets: [],
      standings: [],
      warnings,
    });
    expect(built).toMatchObject({ startsAt: null, endsAt: null, location: null });
    expect(built.game.name).toBeNull();
    const messages = built.warnings.map((w) => w.message).join("\n");
    expect(messages).toMatch(/jeu/);
    expect(messages).toMatch(/date de début/);
    expect(messages).toMatch(/lieu/);
    expect(messages).toMatch(/classement final/);
  });

  it("phase non prise en charge : ignorée avec un avertissement, les autres importées", async () => {
    const t = await imported({
      EventPhases: (body: unknown) => {
        const b = body as { data: { event: { phases: Record<string, unknown>[] } } };
        b.data.event.phases.push({
          id: 101,
          name: "Ligue",
          phaseOrder: 2,
          bracketType: "CUSTOM_SCHEDULE",
          groupCount: 0,
        });
        return b;
      },
    });
    expect(t.stages).toHaveLength(1);
    expect(t.warnings.find((w) => w.code === "phase_unsupported")?.message).toMatch(
      /Ligue.*CUSTOM_SCHEDULE/,
    );
  });

  it("réponse mal formée : erreur 502 sans recopier le contenu", () => {
    const body = readFixture("error-malformed.json") as { data: Record<string, unknown> };
    expect(() => mapTournament(body.data)).toThrow(UpstreamError);
  });

  it("noms conservés tels que reçus, hors espaces superflus et caractères de contrôle", () => {
    expect(cleanName("  Équipe\u0007  Ünïcödé‮  ", "nom")).toBe("Équipe Ünïcödé");
    expect(cleanName("Nom™ [Partenaire] 2026", "nom")).toBe("Nom™ [Partenaire] 2026");
    expect(cleanName("\u0000 ", "nom")).toBeNull();
  });
});

describe("seconde liste blanche : rien d'autre n'est conservé", () => {
  it("des données personnelles ajoutées à la main dans toutes les réponses n'arrivent nulle part", async () => {
    const all = Object.fromEntries(
      [
        "TournamentBySlug",
        "EventPhases",
        "PhaseGroups",
        "EventEntrants",
        "EventSets",
        "EventStandings",
      ].map((op) => [op, injectPii]),
    );
    const t = await imported(all);
    expect(leakedPii(t)).toEqual([]);
    expect(t.participants).toHaveLength(8);
    expect(t.stages[0]!.matches).toHaveLength(14);
  });
});
