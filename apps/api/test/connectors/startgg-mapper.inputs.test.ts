/**
 * Lecture défensive des réponses start.gg : champs absents → valeurs nulles, types inattendus →
 * erreur « réponse mal formée » (jamais le contenu recopié).
 */
import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../src/connectors/connector.errors";
import {
  cleanName,
  eventSummary,
  mapEntrants,
  mapGroups,
  mapPhases,
  mapSearch,
  mapSet,
  mapSetUpdate,
  mapStandings,
  mapTournament,
  readId,
  Warnings,
} from "../../src/connectors/startgg/startgg.mapper";

const malformed = (fn: () => unknown) => expect(fn).toThrow(UpstreamError);

describe("champs élémentaires", () => {
  it("identifiants, noms", () => {
    expect(readId(undefined, "x")).toBeNull();
    expect(readId(12, "x")).toBe("12");
    expect(readId("abc_1", "x")).toBe("abc_1");
    malformed(() => readId("pas un id !", "x"));
    malformed(() => readId(1.5, "x"));
    expect(cleanName("  ", "x")).toBeNull();
    malformed(() => cleanName(3, "x"));
    const warnings = new Warnings();
    expect(cleanName("n".repeat(500), "x", warnings)!.length).toBeLessThan(500);
    expect(cleanName("n".repeat(500), "x")!.length).toBeLessThan(500);
  });
});

describe("recherche", () => {
  it("aucune connexion, mal formée, pagination absente, résultats sans slug ignorés", () => {
    expect(mapSearch({}, 1, 10)).toMatchObject({ total: 0, results: [] });
    malformed(() => mapSearch({ tournaments: 3 }, 1, 10));
    malformed(() => mapSearch({ tournaments: { nodes: [3] } }, 1, 10));
    malformed(() => mapSearch({ tournaments: { nodes: "x" } }, 1, 10));
    const page = mapSearch(
      {
        tournaments: {
          nodes: [
            { slug: "tournament/coupe", name: null, startAt: 1_800_000_000, numAttendees: 4 },
            { slug: null, name: "Sans lien" },
          ],
        },
      },
      2,
      10,
    );
    expect(page).toMatchObject({ total: 2, totalPages: 2 });
    expect(page.results).toHaveLength(1);
    expect(page.results[0]).toMatchObject({ name: "(sans nom)", endsAt: null });
    expect(mapSearch({ tournaments: { nodes: [] } }, 1, 10).totalPages).toBe(0);
    malformed(() => mapSearch({ tournaments: { nodes: [{ slug: "s", startAt: "hier" }] } }, 1, 10));
  });
});

describe("tournoi et événements", () => {
  it("absent, mal formé, identifiant texte, événement minimal", () => {
    expect(mapTournament({})).toBeNull();
    malformed(() => mapTournament({ tournament: "x" }));
    malformed(() => mapTournament({ tournament: { id: "12" } }));
    malformed(() => mapTournament({ tournament: { id: 1, events: ["x"] } }));
    malformed(() => mapTournament({ tournament: { id: 1, isOnline: "oui" } }));
    const t = mapTournament({
      tournament: {
        id: 1,
        events: [
          { id: 2, videogame: { name: "Jeu" }, teamRosterSize: { maxPlayers: 3 } },
          { id: 3, videogame: { displayName: "Affiché", name: "Jeu" } },
        ],
      },
    })!;
    expect(t).toMatchObject({ name: null, slug: null, isOnline: null });
    expect(t.events.map((e) => [e.game, e.teamSize])).toEqual([
      ["Jeu", 3],
      ["Affiché", null],
    ]);
    expect(eventSummary(t.events[0]!)).toMatchObject({ reference: "", name: "(sans nom)" });
  });
});

describe("phases, groupes, inscrits, classement", () => {
  it("phases : absentes, mal formées, format inconnu, sans compteur de sets", () => {
    expect(mapPhases({})).toBeNull();
    malformed(() => mapPhases({ event: 1 }));
    malformed(() => mapPhases({ event: { phases: [1] } }));
    const out = mapPhases({
      event: { phases: [{ id: 1, bracketType: "CUSTOM" }, { id: 2 }], sets: {} },
    })!;
    expect(out.phases.map((p) => p.format)).toEqual([null, null]);
    expect(out.setCount).toBeNull();
  });

  it("groupes sans libellé numérotés ; inscrits et têtes de série incomplètes", () => {
    expect(mapGroups([{ id: 1 }, { id: 2, displayIdentifier: "B" }]).map((g) => g.label)).toEqual([
      "1",
      "B",
    ]);
    malformed(() => mapGroups([1]));
    const warnings = new Warnings();
    const [entrant] = mapEntrants(
      [
        {
          id: 5,
          seeds: [
            { phase: { id: 9 }, seedNum: 2 },
            { phase: null, seedNum: 1 },
          ],
        },
      ],
      warnings,
    );
    expect([...entrant!.phaseSeeds]).toEqual([["9", 2]]);
    malformed(() => mapEntrants([1], warnings));
    malformed(() => mapEntrants([{ id: 1, seeds: [1] }], warnings));
    expect(mapStandings([{ placement: 1, entrant: { id: 4 } }, { placement: null }])).toEqual([
      { participantRef: "4", placement: 1 },
    ]);
    malformed(() => mapStandings([1]));
  });
});

describe("sets et manches", () => {
  it("emplacements et manches mal formés ; sélections ignorées ; scores invalides", () => {
    malformed(() => mapSet(1));
    malformed(() => mapSet({ id: 1, slots: [1] }));
    malformed(() => mapSet({ id: 1, games: [1] }));
    malformed(() => mapSet({ id: 1, slots: [{ standing: { stats: { score: { value: "2" } } } }] }));
    malformed(() => mapSet({ id: 1, games: [{ entrant1Score: "2" }] }));
    const set = mapSet({
      id: 1,
      slots: [{ standing: { stats: { score: { value: null } } } }, { standing: {} }],
      games: [
        {
          entrant1Score: null,
          selections: [
            { selectionType: "STAGE" },
            { selectionType: "CHARACTER", entrant: { id: 7 }, character: { name: "Héros" } },
            { selectionType: "CHARACTER", entrant: { id: 7 }, character: { name: "Autre" } },
            { selectionType: "CHARACTER", entrant: null, character: { name: "Perdu" } },
          ],
        },
      ],
    });
    expect(set.slots.map((s) => s.score)).toEqual([null, null]);
    expect([...set.games[0]!.characters]).toEqual([["7", "Héros"]]);
    expect(set.games[0]).toMatchObject({ map: null, scores: [null, null] });
  });
});

describe("passe légère : mapSetUpdate", () => {
  const known = new Set(["e1", "e2"]);
  const keep = (v: string | null) => v;
  const slot = (id: string | null, score?: number) => ({
    entrant: id ? { id } : null,
    standing: score === undefined ? null : { stats: { score: { value: score } } },
  });
  const update = (node: Record<string, unknown>) => {
    const warnings = new Warnings();
    const res = mapSetUpdate(
      mapSet({ id: "s1", slots: [slot("e1"), slot("e2")], ...node }),
      known,
      warnings,
      keep,
      keep,
    );
    return { res, codes: warnings.all().map((w) => w.code) };
  };

  it("états start.gg → statut", () => {
    const status = (state: number | null, startedAt?: number) =>
      update({ state, startedAt }).res.status;
    expect([status(1), status(1, 10), status(4), status(7, 10)]).toEqual([
      "scheduled",
      "live",
      "scheduled",
      "live",
    ]);
    expect([status(6), status(6, 10), status(2)]).toEqual(["called", "live", "live"]);
    expect(update({ state: 99 }).codes).toContain("state_unknown");
    expect(update({ state: 99, startedAt: 10 }).res.status).toBe("live");
  });

  it("terminé : sans vainqueur, disqualification, score absent, inscrit inconnu", () => {
    expect(update({ state: 3 }).codes).toContain("winner_missing");
    const dq = update({ state: 3, winnerId: "e2", slots: [slot("e1", -1), slot("e2", 0)] });
    expect(dq.res).toMatchObject({ status: "forfeit", gamesWon: [0, 0] });
    const noScore = update({ state: 3, winnerId: "e2", completedAt: 100 });
    expect(noScore.codes).toContain("score_missing");
    expect(noScore.res).toMatchObject({ gamesWon: [0, 1], bestOf: 1, winnerRef: "e2" });
    const stranger = update({ state: 3, winnerId: "x9", slots: [slot("e1"), slot("x9")] });
    expect(stranger.res.unknownEntrant).toBe(true);
    expect(stranger.codes).toContain("winner_unknown");
  });

  it("manches : vainqueur par manche, sélections de personnage, numéros remis en ordre", () => {
    const { res } = update({
      state: 3,
      winnerId: "e1",
      games: [
        {
          orderNum: 2,
          winnerId: "e1",
          entrant1Score: 3,
          entrant2Score: 1,
          stage: { name: "Carte A" },
          selections: [
            { selectionType: "CHARACTER", entrant: { id: "e1" }, character: { name: "Perso" } },
            { selectionType: "CHARACTER", entrant: { id: "e1" }, character: { name: "Autre" } },
            { selectionType: "CHARACTER", entrant: { id: "e2" }, character: null },
            { selectionType: "PORT" },
          ],
        },
        { orderNum: 1, winnerId: "e1", entrant1Score: null, entrant2Score: null },
      ],
    });
    expect(res.gamesWon).toEqual([2, 0]);
    expect(res.bestOf).toBe(3);
    expect(res.games!.map((g) => g.number)).toEqual([1, 2]);
  });

  it("date illisible : réponse mal formée", () => {
    malformed(() => mapSet({ id: "s1", startAt: 1e20 }));
  });
});
