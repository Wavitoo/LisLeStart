import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  buildLobbies,
  computeFfaStandings,
  FfaValidationError,
  resolvePlacementPoints,
  type FfaErrorCode,
  type FfaGameResult,
  type FfaLobby,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

const lobbyOf = (n: number): FfaLobby => ({ number: 1, participants: players(n) });

const game = (number: number, ...ranking: string[]): FfaGameResult => ({ number, ranking });

/** Identifiants dans l'ordre du classement. */
const order = (rows: { participant: Participant }[]): string[] => rows.map((r) => r.participant.id);

const rowOf = (standings: ReturnType<typeof computeFfaStandings>, id: string) =>
  standings.rows.find((r) => r.participant.id === id)!;

function expectCode(action: () => unknown, code: FfaErrorCode): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(FfaValidationError);
    expect((error as FfaValidationError).code).toBe(code);
    expect((error as FfaValidationError).message.length).toBeGreaterThan(0);
    return;
  }
  throw new Error(`Une erreur ${code} était attendue.`);
}

describe("resolvePlacementPoints", () => {
  for (let n = 2; n <= 16; n++) {
    it(`barème par défaut linéaire pour un lobby de ${n}`, () => {
      const points = resolvePlacementPoints(n);
      expect(points).toEqual(Array.from({ length: n }, (_, i) => n - i));
      expect(points.reduce((a, b) => a + b, 0)).toBe((n * (n + 1)) / 2);
    });
  }

  it("garde seulement les places du lobby quand le barème est plus long", () => {
    expect(resolvePlacementPoints(3, [10, 8, 6, 5])).toEqual([10, 8, 6]);
  });

  it("refuse un barème plus court que le lobby", () => {
    expectCode(() => resolvePlacementPoints(4, [3, 2, 1]), "POINTS_TOO_SHORT");
  });

  it.each([[[3, -1]], [[3, 1.5]], [[Number.NaN, 1]]])(
    "refuse une valeur qui n'est pas un entier ≥ 0 : %j",
    (points) => {
      expectCode(() => resolvePlacementPoints(2, points), "POINTS_INVALID_VALUE");
    },
  );

  it("refuse un barème croissant", () => {
    expectCode(() => resolvePlacementPoints(3, [5, 6, 1]), "POINTS_INCREASING");
  });

  it("accepte des places à égalité de points dans le barème", () => {
    expect(resolvePlacementPoints(4, [3, 1, 0, 0])).toEqual([3, 1, 0, 0]);
  });
});

describe("buildLobbies", () => {
  it("répartit 8 participants en 2 lobbies par serpentin", () => {
    const lobbies = buildLobbies(players(8), 4);
    expect(lobbies.map((l) => l.participants.map((p) => p.seed))).toEqual([
      [1, 4, 5, 8],
      [2, 3, 6, 7],
    ]);
    expect(lobbies.map((l) => l.number)).toEqual([1, 2]);
  });

  it("répartit 10 participants en 3 lobbies par serpentin", () => {
    const lobbies = buildLobbies(players(10), 4);
    expect(lobbies.map((l) => l.participants.map((p) => p.seed))).toEqual([
      [1, 6, 7],
      [2, 5, 8],
      [3, 4, 9, 10],
    ]);
  });

  it("trie par tête de série quel que soit l'ordre fourni", () => {
    const shuffled = [...players(8)].reverse();
    expect(buildLobbies(shuffled, 4)).toEqual(buildLobbies(players(8), 4));
  });

  for (const lobbySize of [2, 3, 4, 5, 6, 8, 10, 12, 16]) {
    it(`équilibre les lobbies de ${lobbySize} pour 2 à 64 participants`, () => {
      for (let n = 2; n <= 64; n++) {
        const count = Math.ceil(n / lobbySize);
        if (Math.floor(n / count) < 2) {
          expectCode(() => buildLobbies(players(n), lobbySize), "LOBBY_TOO_SMALL");
          continue;
        }
        const lobbies = buildLobbies(players(n), lobbySize);
        const sizes = lobbies.map((l) => l.participants.length);
        expect(lobbies).toHaveLength(count);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect(Math.max(...sizes)).toBeLessThanOrEqual(lobbySize);
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(2);
        const ids = lobbies.flatMap((l) => l.participants.map((p) => p.id));
        expect(new Set(ids).size).toBe(n);
        for (const lobby of lobbies) {
          const seeds = lobby.participants.map((p) => p.seed);
          expect(seeds).toEqual([...seeds].sort((a, b) => (a ?? 0) - (b ?? 0)));
        }
      }
    });
  }

  it.each([1, 0, -3, 2.5, Number.NaN])("refuse une taille de lobby invalide : %s", (size) => {
    expectCode(() => buildLobbies(players(4), size), "LOBBY_SIZE_INVALID");
  });

  it("refuse moins de 2 participants", () => {
    expectCode(() => buildLobbies(players(1), 4), "NOT_ENOUGH_PARTICIPANTS");
  });

  it("refuse un identifiant en double", () => {
    const list = players(4);
    list[3] = { ...list[3]!, id: "p1" };
    expectCode(() => buildLobbies(list, 4), "DUPLICATE_PARTICIPANT");
  });

  it("refuse une tête de série en double", () => {
    const list = players(4);
    list[3] = { ...list[3]!, seed: 1 };
    expectCode(() => buildLobbies(list, 4), "DUPLICATE_SEED");
  });

  it("place les participants sans seed après les têtes de série, dans l'ordre d'entrée", () => {
    const list: Participant[] = [
      { id: "x", name: "Sans seed X", seed: null },
      { id: "s2", name: "Seed 2", seed: 2 },
      { id: "y", name: "Sans seed Y", seed: null },
      { id: "s1", name: "Seed 1", seed: 1 },
    ];
    const lobbies = buildLobbies(list, 2);
    expect(lobbies.map((l) => l.participants.map((p) => p.id))).toEqual([
      ["s1", "y"],
      ["s2", "x"],
    ]);
  });

  it("accepte un lobby où personne n'a de seed", () => {
    const list = players(4).map((p) => ({ ...p, seed: null }));
    const lobbies = buildLobbies(list, 4);
    expect(lobbies[0]!.participants.map((p) => p.id)).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it.each([0, -1, 1.5])("refuse une tête de série invalide : %s", (seed) => {
    const list = players(4);
    list[2] = { ...list[2]!, seed };
    expectCode(() => buildLobbies(list, 4), "INVALID_SEED");
  });

  it("refuse une répartition qui laisserait un lobby d'un seul participant", () => {
    expectCode(() => buildLobbies(players(3), 2), "LOBBY_TOO_SMALL");
  });
});

describe("computeFfaStandings : barème et cumul", () => {
  it("applique un barème personnalisé sur un lobby de 8", () => {
    const standings = computeFfaStandings(
      lobbyOf(8),
      [game(1, "p3", "p1", "p8", "p2", "p7", "p4", "p6", "p5")],
      { plannedGames: 1, placementPoints: [10, 8, 6, 5, 4, 3, 2, 1] },
    );
    expect(standings.games[0]!.placements).toEqual([
      { participantId: "p3", place: 1, points: 10 },
      { participantId: "p1", place: 2, points: 8 },
      { participantId: "p8", place: 3, points: 6 },
      { participantId: "p2", place: 4, points: 5 },
      { participantId: "p7", place: 5, points: 4 },
      { participantId: "p4", place: 6, points: 3 },
      { participantId: "p6", place: 7, points: 2 },
      { participantId: "p5", place: 8, points: 1 },
    ]);
    expect(order(standings.rows)).toEqual(["p3", "p1", "p8", "p2", "p7", "p4", "p6", "p5"]);
    expect(standings.rows.map((r) => r.points)).toEqual([10, 8, 6, 5, 4, 3, 2, 1]);
    expect(standings.isComplete).toBe(true);
  });

  /*
   * Lobby de 4, barème 4-3-2-1, 4 manches :
   *        M1  M2  M3  M4  total  places (1re,2e,3e,4e)
   *   p1   4   3   2   1   10     1,1,1,1   dernière manche : 4e
   *   p2   3   1   4   2   10     1,1,1,1   dernière manche : 3e
   *   p3   2   4   3   3   12     1,2,1,0
   *   p4   1   2   1   4    8     1,0,1,2
   */
  const fourGames = [
    game(1, "p1", "p2", "p3", "p4"),
    game(2, "p3", "p1", "p4", "p2"),
    game(3, "p2", "p3", "p1", "p4"),
    game(4, "p4", "p3", "p2", "p1"),
  ];

  it("cumule les points de 4 manches calculées à la main", () => {
    const standings = computeFfaStandings(lobbyOf(4), fourGames, { plannedGames: 4 });
    expect(order(standings.rows)).toEqual(["p3", "p2", "p1", "p4"]);
    expect(standings.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(standings.rows.map((r) => r.points)).toEqual([12, 10, 10, 8]);
    expect(standings.rows.map((r) => r.gamesPlayed)).toEqual([4, 4, 4, 4]);
    expect(rowOf(standings, "p3").placementCounts).toEqual([1, 2, 1, 0]);
    expect(rowOf(standings, "p4").placementCounts).toEqual([1, 0, 1, 2]);
    expect(rowOf(standings, "p1").lastGamePlace).toBe(4);
    expect(rowOf(standings, "p2").lastGamePlace).toBe(3);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
    expect(standings.gamesPlayed).toBe(4);
    expect(standings.plannedGames).toBe(4);
    expect(standings.isComplete).toBe(true);
  });

  it("donne le détail des points par manche", () => {
    const standings = computeFfaStandings(lobbyOf(4), fourGames, { plannedGames: 4 });
    const pointsOf = (id: string) =>
      standings.games.map((g) => g.placements.find((p) => p.participantId === id)!.points);
    expect(standings.games.map((g) => g.number)).toEqual([1, 2, 3, 4]);
    expect(pointsOf("p1")).toEqual([4, 3, 2, 1]);
    expect(pointsOf("p2")).toEqual([3, 1, 4, 2]);
    expect(pointsOf("p3")).toEqual([2, 4, 3, 3]);
    expect(pointsOf("p4")).toEqual([1, 2, 1, 4]);
  });

  it("donne le même classement quel que soit l'ordre des manches fournies", () => {
    const reference = computeFfaStandings(lobbyOf(4), fourGames, { plannedGames: 4 });
    const permutations = [
      [...fourGames].reverse(),
      [fourGames[2]!, fourGames[0]!, fourGames[3]!, fourGames[1]!],
    ];
    for (const games of permutations) {
      expect(computeFfaStandings(lobbyOf(4), games, { plannedGames: 4 })).toEqual(reference);
    }
  });

  it("calcule un classement partiel avec l'indicateur de fin à faux", () => {
    const standings = computeFfaStandings(lobbyOf(4), fourGames.slice(0, 2), { plannedGames: 4 });
    // M1 + M2 : p1 7, p3 6, p2 4, p4 3
    expect(order(standings.rows)).toEqual(["p1", "p3", "p2", "p4"]);
    expect(standings.rows.map((r) => r.points)).toEqual([7, 6, 4, 3]);
    expect(standings.gamesPlayed).toBe(2);
    expect(standings.isComplete).toBe(false);
  });

  it("ne modifie pas les entrées", () => {
    const lobby = lobbyOf(4);
    const games = [fourGames[3]!, fourGames[0]!, fourGames[2]!, fourGames[1]!];
    const settings = { plannedGames: 5, placementPoints: [5, 3, 1, 0] };
    const copies = structuredClone({ lobby, games, settings });
    computeFfaStandings(lobby, games, settings);
    expect({ lobby, games, settings }).toEqual(copies);

    const list = [...players(10)].reverse();
    const listCopy = structuredClone(list);
    buildLobbies(list, 4);
    expect(list).toEqual(listCopy);
  });

  it("donne la même sortie pour les mêmes entrées", () => {
    const a = computeFfaStandings(lobbyOf(4), fourGames, { plannedGames: 4 });
    const b = computeFfaStandings(lobbyOf(4), fourGames, { plannedGames: 4 });
    expect(a).toEqual(b);
  });
});

describe("computeFfaStandings : départage", () => {
  it("départage une égalité de points par le nombre de 1res places", () => {
    // Barème 4-3-2-1. p1 : 1er + 4e = 5 ; p2 : 2e + 3e = 5 ; p3 : 6 ; p4 : 4.
    const standings = computeFfaStandings(
      lobbyOf(4),
      [game(1, "p1", "p2", "p3", "p4"), game(2, "p3", "p4", "p2", "p1")],
      { plannedGames: 2 },
    );
    expect(order(standings.rows)).toEqual(["p3", "p1", "p2", "p4"]);
    expect(rowOf(standings, "p1").points).toBe(rowOf(standings, "p2").points);
    expect(rowOf(standings, "p1").placementCounts[0]).toBe(1);
    expect(rowOf(standings, "p2").placementCounts[0]).toBe(0);
    // p1 est dernier de la dernière manche mais passe devant grâce à sa victoire.
    expect(rowOf(standings, "p1").lastGamePlace).toBe(4);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("départage une égalité de points et de 1res places par les 2es places", () => {
    // Barème 4-3-2-1.
    // p1 : 1er, 3e, 3e = 8 → (1,0,2,0) ; dernière manche 3e
    // p2 : 2e, 1er, 4e = 8 → (1,1,0,1) ; dernière manche 4e
    // p3 : 3e, 2e, 1er = 9 ; p4 : 4e, 4e, 2e = 5
    const standings = computeFfaStandings(
      lobbyOf(4),
      [
        game(1, "p1", "p2", "p3", "p4"),
        game(2, "p2", "p3", "p1", "p4"),
        game(3, "p3", "p4", "p1", "p2"),
      ],
      { plannedGames: 3 },
    );
    expect(standings.rows.map((r) => r.points)).toEqual([9, 8, 8, 5]);
    expect(order(standings.rows)).toEqual(["p3", "p2", "p1", "p4"]);
    expect(rowOf(standings, "p1").placementCounts).toEqual([1, 0, 2, 0]);
    expect(rowOf(standings, "p2").placementCounts).toEqual([1, 1, 0, 1]);
    // Les 2es places priment sur la dernière manche, où p1 a fait mieux que p2.
    expect(rowOf(standings, "p1").lastGamePlace).toBeLessThan(
      rowOf(standings, "p2").lastGamePlace!,
    );
  });

  it("départage une égalité sur tous les compteurs par la dernière manche", () => {
    // Barème 3-2-1. p1 : 1er puis 2e ; p2 : 2e puis 1er. Mêmes compteurs, p2 gagne la dernière.
    const standings = computeFfaStandings(
      lobbyOf(3),
      [game(1, "p1", "p2", "p3"), game(2, "p2", "p1", "p3")],
      { plannedGames: 2 },
    );
    expect(rowOf(standings, "p1").placementCounts).toEqual(rowOf(standings, "p2").placementCounts);
    expect(order(standings.rows)).toEqual(["p2", "p1", "p3"]);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("utilise la dernière manche jouée, même si des manches manquent avant elle", () => {
    const standings = computeFfaStandings(
      lobbyOf(3),
      [game(4, "p1", "p2", "p3"), game(2, "p2", "p1", "p3")],
      { plannedGames: 5 },
    );
    expect(order(standings.rows)).toEqual(["p1", "p2", "p3"]);
    expect(standings.isComplete).toBe(false);
  });

  it("départage une égalité parfaite par la tête de série et la marque ex æquo", () => {
    // Sans manche jouée, tous les critères sont égaux : seul cas possible d'égalité parfaite,
    // car deux participants n'ont jamais la même place dans une manche.
    const lobby: FfaLobby = { number: 1, participants: [...players(4)].reverse() };
    const standings = computeFfaStandings(lobby, [], { plannedGames: 3 });
    expect(order(standings.rows)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(standings.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(standings.rows.every((r) => r.exAequo)).toBe(true);
    expect(standings.rows.every((r) => r.points === 0 && r.lastGamePlace === null)).toBe(true);
    expect(standings.gamesPlayed).toBe(0);
    expect(standings.isComplete).toBe(false);
  });

  it("départage une égalité parfaite en plaçant les participants sans seed en dernier", () => {
    const lobby: FfaLobby = {
      number: 1,
      participants: [
        { id: "x", name: "Sans seed X", seed: null },
        { id: "s1", name: "Seed 1", seed: 1 },
        { id: "y", name: "Sans seed Y", seed: null },
      ],
    };
    const standings = computeFfaStandings(lobby, [], { plannedGames: 1 });
    expect(order(standings.rows)).toEqual(["s1", "x", "y"]);
    expect(standings.rows.every((r) => r.exAequo)).toBe(true);
  });

  it("scinde progressivement une égalité à trois", () => {
    // Barème 3-2-1, manches p1-p2-p3 puis p3-p2-p1 : tout le monde a 4 points.
    // 1res places : p1 et p3 en ont une, p2 aucune → p2 3e.
    // p1 et p3 ont les mêmes compteurs → la dernière manche (gagnée par p3) les sépare.
    const standings = computeFfaStandings(
      lobbyOf(3),
      [game(1, "p1", "p2", "p3"), game(2, "p3", "p2", "p1")],
      { plannedGames: 2 },
    );
    expect(standings.rows.map((r) => r.points)).toEqual([4, 4, 4]);
    expect(order(standings.rows)).toEqual(["p3", "p1", "p2"]);
    expect(rowOf(standings, "p2").placementCounts).toEqual([0, 2, 0]);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("gère une égalité créée par un barème personnalisé et absente du barème par défaut", () => {
    // p1 : 1er puis 8e ; p2 : 2e puis 6e.
    // Barème 10-8-6-5-4-3-2-1 : p1 = 10 + 1 = 11, p2 = 8 + 3 = 11 → égalité, p1 devant (1re place).
    // Barème par défaut 8…1   : p1 = 8 + 1 = 9,   p2 = 7 + 3 = 10 → p2 devant aux points.
    const games = [
      game(1, "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"),
      game(2, "p3", "p4", "p5", "p6", "p7", "p2", "p8", "p1"),
    ];
    const custom = computeFfaStandings(lobbyOf(8), games, {
      plannedGames: 2,
      placementPoints: [10, 8, 6, 5, 4, 3, 2, 1],
    });
    const linear = computeFfaStandings(lobbyOf(8), games, { plannedGames: 2 });

    expect(rowOf(custom, "p1").points).toBe(11);
    expect(rowOf(custom, "p2").points).toBe(11);
    expect(rowOf(custom, "p1").rank).toBeLessThan(rowOf(custom, "p2").rank);

    expect(rowOf(linear, "p1").points).toBe(9);
    expect(rowOf(linear, "p2").points).toBe(10);
    expect(rowOf(linear, "p2").rank).toBeLessThan(rowOf(linear, "p1").rank);
  });
});

describe("computeFfaStandings : validation", () => {
  const settings = { plannedGames: 3 };

  it.each([0, -1, 1.5])("refuse un nombre de manches prévues invalide : %s", (plannedGames) => {
    expectCode(
      () => computeFfaStandings(lobbyOf(3), [], { plannedGames }),
      "PLANNED_GAMES_INVALID",
    );
  });

  it("refuse un lobby de moins de 2 participants", () => {
    expectCode(() => computeFfaStandings(lobbyOf(1), [], settings), "NOT_ENOUGH_PARTICIPANTS");
  });

  it("refuse un barème plus court que le lobby", () => {
    expectCode(
      () => computeFfaStandings(lobbyOf(4), [], { plannedGames: 1, placementPoints: [3, 2, 1] }),
      "POINTS_TOO_SHORT",
    );
  });

  it.each([0, 4, 1.5])("refuse un numéro de manche hors limites : %s", (number) => {
    expectCode(
      () => computeFfaStandings(lobbyOf(3), [game(number, "p1", "p2", "p3")], settings),
      "GAME_NUMBER_INVALID",
    );
  });

  it("refuse deux manches avec le même numéro", () => {
    expectCode(
      () =>
        computeFfaStandings(
          lobbyOf(3),
          [game(1, "p1", "p2", "p3"), game(1, "p3", "p2", "p1")],
          settings,
        ),
      "DUPLICATE_GAME_NUMBER",
    );
  });

  it("refuse une manche sans classement (pas terminée)", () => {
    expectCode(() => computeFfaStandings(lobbyOf(3), [game(1)], settings), "INCOMPLETE_GAME");
  });

  it("refuse un participant inconnu", () => {
    expectCode(
      () => computeFfaStandings(lobbyOf(3), [game(1, "p1", "p2", "intrus")], settings),
      "UNKNOWN_PARTICIPANT",
    );
  });

  it("refuse un doublon dans le classement", () => {
    expectCode(
      () => computeFfaStandings(lobbyOf(3), [game(1, "p1", "p2", "p2")], settings),
      "DUPLICATE_IN_RANKING",
    );
  });

  it("refuse un classement où il manque un participant, en le nommant", () => {
    expectCode(
      () => computeFfaStandings(lobbyOf(3), [game(1, "p1", "p3")], settings),
      "MISSING_FROM_RANKING",
    );
    expect(() => computeFfaStandings(lobbyOf(3), [game(1, "p1", "p3")], settings)).toThrow(/p2/);
  });
});
