import type { Participant } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import {
  buildGroups,
  buildSchedule,
  computeStandings,
  type RoundRobinResult,
  type RoundRobinStandings,
} from "./index.js";

const players = (n: number): Participant[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}`, seed: i + 1 }));

const result = (x: string, sx: number, y: string, sy: number): RoundRobinResult => ({
  participants: [x, y],
  scores: [sx, sy],
});

const order = (standings: RoundRobinStandings): string[] =>
  standings.rows.map((row) => row.participant.id);

const ranks = (standings: RoundRobinStandings): number[] => standings.rows.map((row) => row.rank);

describe("buildGroups", () => {
  it.each([
    [
      8,
      2,
      [
        [1, 4, 5, 8],
        [2, 3, 6, 7],
      ],
    ],
    [
      10,
      3,
      [
        [1, 6, 7],
        [2, 5, 8],
        [3, 4, 9, 10],
      ],
    ],
    [
      12,
      3,
      [
        [1, 6, 7, 12],
        [2, 5, 8, 11],
        [3, 4, 9, 10],
      ],
    ],
  ])("répartit %i participants en %i poules en serpentin", (n, groupCount, expected) => {
    const groups = buildGroups(players(n), groupCount);
    expect(groups.map((g) => g.map((p) => p.seed))).toEqual(expected);
  });

  it("accepte les participants dans n'importe quel ordre", () => {
    expect(buildGroups([...players(9)].reverse(), 2)).toEqual(buildGroups(players(9), 2));
  });

  for (let n = 2; n <= 20; n++) {
    for (let groupCount = 1; groupCount <= Math.floor(n / 2); groupCount++) {
      it(`${n} participants en ${groupCount} poule(s) : tailles équilibrées, chacun une fois`, () => {
        const groups = buildGroups(players(n), groupCount);
        expect(groups).toHaveLength(groupCount);
        const sizes = groups.map((g) => g.length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(2);
        const ids = groups.flat().map((p) => p.id);
        expect(new Set(ids).size).toBe(n);
        expect(ids).toHaveLength(n);
      });
    }
  }

  it.each([0, -1, 1.5, Number.NaN])("refuse un nombre de poules invalide (%s)", (count) => {
    expect(() => buildGroups(players(8), count)).toThrow(/nombre de poules/);
  });

  it("refuse moins de 2 participants par poule", () => {
    expect(() => buildGroups(players(5), 3)).toThrow(/au moins 2 participants par poule/);
  });

  it("refuse un identifiant en double", () => {
    const list = players(4);
    list[3] = { ...list[3]!, id: "p1" };
    expect(() => buildGroups(list, 1)).toThrow(/en double : p1/);
  });

  it("refuse une tête de série en double", () => {
    const list = players(4);
    list[3] = { ...list[3]!, seed: 1 };
    expect(() => buildGroups(list, 1)).toThrow(/tête de série unique/);
  });

  it("refuse une tête de série qui n'est pas un entier ≥ 1", () => {
    const list = players(4);
    list[3] = { ...list[3]!, seed: 0 };
    expect(() => buildGroups(list, 1)).toThrow(/entier ≥ 1/);
  });

  it("place les participants sans seed après les têtes de série, dans l'ordre d'entrée", () => {
    const list: Participant[] = [
      { id: "x", name: "X", seed: null },
      { id: "s2", name: "S2", seed: 2 },
      { id: "y", name: "Y", seed: null },
      { id: "s1", name: "S1", seed: 1 },
    ];
    expect(buildGroups(list, 2).map((g) => g.map((p) => p.id))).toEqual([
      ["s1", "y"],
      ["s2", "x"],
    ]);
  });

  it("ne modifie pas les entrées", () => {
    const list = [...players(6)].reverse();
    const copy = structuredClone(list);
    buildGroups(list, 2);
    expect(list).toEqual(copy);
  });
});

describe("buildSchedule", () => {
  it("met en a le mieux placé, un participant sans seed passant après les têtes de série", () => {
    const group: Participant[] = [
      { id: "x", name: "X", seed: null },
      { id: "s1", name: "S1", seed: 1 },
      { id: "y", name: "Y", seed: null },
    ];
    const matches = buildSchedule(group).flatMap((r) => r.matches);
    expect(matches.map((m) => `${m.a.id}-${m.b.id}`).sort()).toEqual(["s1-x", "s1-y", "x-y"]);
  });

  for (let n = 2; n <= 16; n++) {
    it(`poule de ${n} : chaque paire une fois, ${n % 2 === 0 ? n - 1 : n} tours`, () => {
      const group = players(n);
      const rounds = buildSchedule(group);
      const isEven = n % 2 === 0;

      expect(rounds).toHaveLength(isEven ? n - 1 : n);
      const pairs = new Set<string>();
      const byes: string[] = [];
      rounds.forEach((round, r) => {
        expect(round.round).toBe(r + 1);
        expect(round.matches).toHaveLength(Math.floor(n / 2));
        const playing = round.matches.flatMap((m) => [m.a.id, m.b.id]);
        expect(new Set(playing).size).toBe(playing.length);
        round.matches.forEach((match, i) => {
          expect(match.round).toBe(r + 1);
          expect(match.number).toBe(i + 1);
          expect(match.a.seed!).toBeLessThan(match.b.seed!);
          pairs.add(`${match.a.id}-${match.b.id}`);
        });
        if (isEven) {
          expect(round.bye).toBeNull();
        } else {
          expect(round.bye).not.toBeNull();
          expect(playing).not.toContain(round.bye!.id);
          byes.push(round.bye!.id);
        }
      });

      const matchCount = rounds.reduce((sum, round) => sum + round.matches.length, 0);
      expect(matchCount).toBe((n * (n - 1)) / 2);
      expect(pairs.size).toBe(matchCount);
      expect(buildSchedule(players(n))).toEqual(rounds);
      if (!isEven) expect([...byes].sort()).toEqual(group.map((p) => p.id).sort());
    });
  }

  it("donne le même calendrier quel que soit l'ordre d'entrée", () => {
    expect(buildSchedule([...players(7)].reverse())).toEqual(buildSchedule(players(7)));
  });

  it("refuse une poule de moins de 2 participants", () => {
    expect(() => buildSchedule(players(1))).toThrow(/au moins 2 participants/);
  });

  it("refuse un identifiant en double", () => {
    const list = players(3);
    list[2] = { ...list[2]!, id: "p2" };
    expect(() => buildSchedule(list)).toThrow(/en double/);
  });

  it("ne modifie pas les entrées", () => {
    const list = [...players(5)].reverse();
    const copy = structuredClone(list);
    buildSchedule(list);
    expect(list).toEqual(copy);
  });
});

describe("computeStandings : barème et bilan", () => {
  it("compte victoires, nuls, défaites et manches avec le barème par défaut 3/1/0", () => {
    const standings = computeStandings(players(3), [
      result("p1", 2, "p2", 1),
      result("p1", 1, "p3", 1),
      result("p3", 2, "p2", 0),
    ]);
    expect(order(standings)).toEqual(["p3", "p1", "p2"]);
    expect(standings.rows[1]).toEqual({
      rank: 2,
      participant: players(3)[0],
      played: 2,
      wins: 1,
      draws: 1,
      losses: 0,
      gamesFor: 3,
      gamesAgainst: 2,
      gameDifference: 1,
      points: 4,
      exAequo: false,
    });
    expect(standings.rows.map((r) => r.points)).toEqual([4, 4, 0]);
    expect(standings.complete).toBe(true);
    expect(standings.totalMatches).toBe(3);
  });

  it("applique un barème personnalisé", () => {
    const standings = computeStandings(
      players(3),
      [result("p1", 1, "p2", 0), result("p1", 0, "p3", 0), result("p2", 0, "p3", 1)],
      { points: { win: 2, draw: 1, loss: -1 } },
    );
    expect(standings.rows.map((r) => [r.participant.id, r.points])).toEqual([
      ["p1", 3],
      ["p3", 3],
      ["p2", -2],
    ]);
  });

  describe("poule complète écrite à la main", () => {
    // p1 : V V N (5-2)   p2 : D V N (3-3)   p3 : D D V (3-4)   p4 : N N D (1-3)
    const full = [
      result("p1", 2, "p2", 1),
      result("p1", 2, "p3", 0),
      result("p1", 1, "p4", 1),
      result("p2", 2, "p3", 1),
      result("p2", 0, "p4", 0),
      result("p3", 2, "p4", 0),
    ];
    const line = (s: RoundRobinStandings) =>
      s.rows.map((r) => [
        r.rank,
        r.participant.id,
        r.played,
        r.wins,
        r.draws,
        r.losses,
        r.gamesFor,
        r.gamesAgainst,
        r.gameDifference,
        r.points,
        r.exAequo,
      ]);

    it("barème par défaut 3/1/0", () => {
      const standings = computeStandings(players(4), full);
      expect(standings.complete).toBe(true);
      expect(standings.playedMatches).toBe(6);
      expect(line(standings)).toEqual([
        [1, "p1", 3, 2, 1, 0, 5, 2, 3, 7, false],
        [2, "p2", 3, 1, 1, 1, 3, 3, 0, 4, false],
        [3, "p3", 3, 1, 0, 2, 3, 4, -1, 3, false],
        [4, "p4", 3, 0, 2, 1, 1, 3, -2, 2, false],
      ]);
    });

    it("barème 2/1/0 : p3 et p4 à égalité, départagés par leur confrontation directe", () => {
      const standings = computeStandings(players(4), full, {
        points: { win: 2, draw: 1, loss: 0 },
      });
      expect(line(standings)).toEqual([
        [1, "p1", 3, 2, 1, 0, 5, 2, 3, 5, false],
        [2, "p2", 3, 1, 1, 1, 3, 3, 0, 3, false],
        [3, "p3", 3, 1, 0, 2, 3, 4, -1, 2, false],
        [4, "p4", 3, 0, 2, 1, 1, 3, -2, 2, false],
      ]);
    });
  });

  it("calcule un classement partiel sur les matchs joués", () => {
    const standings = computeStandings(players(4), [result("p4", 2, "p1", 0)]);
    expect(standings.complete).toBe(false);
    expect(standings.playedMatches).toBe(1);
    expect(standings.totalMatches).toBe(6);
    expect(order(standings)).toEqual(["p4", "p2", "p3", "p1"]);
    expect(standings.rows.map((r) => r.played)).toEqual([1, 0, 0, 1]);
    // p2 et p3 n'ont rien joué : égalité parfaite, même rang, ordre des têtes de série.
    expect(ranks(standings)).toEqual([1, 2, 2, 4]);
    expect(standings.rows.map((r) => r.exAequo)).toEqual([false, true, true, false]);
  });

  it("sans aucun résultat, tout le monde est ex æquo au rang 1", () => {
    const standings = computeStandings(players(4), []);
    expect(ranks(standings)).toEqual([1, 1, 1, 1]);
    expect(order(standings)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(standings.complete).toBe(false);
  });
});

describe("computeStandings : égalités", () => {
  it("départage deux ex æquo par la confrontation directe", () => {
    // p1 et p2 : 6 points ; p2 a la meilleure différence de manches mais p1 l'a battu.
    const results = [
      result("p1", 2, "p2", 1),
      result("p1", 2, "p3", 1),
      result("p1", 0, "p4", 2),
      result("p2", 2, "p3", 0),
      result("p2", 2, "p4", 0),
      result("p3", 2, "p4", 1),
    ];
    const standings = computeStandings(players(4), results);
    expect(
      standings.rows.slice(0, 2).map((r) => [r.participant.id, r.points, r.gameDifference]),
    ).toEqual([
      ["p1", 6, 0],
      ["p2", 6, 3],
    ]);
    expect(ranks(standings)).toEqual([1, 2, 3, 4]);

    const byGames = computeStandings(players(4), results, {
      tiebreakers: ["game_difference", "head_to_head"],
    });
    expect(order(byGames).slice(0, 2)).toEqual(["p2", "p1"]);
  });

  it("utilise la différence de manches quand la confrontation directe est nulle", () => {
    const standings = computeStandings(players(3), [
      result("p1", 1, "p2", 1),
      result("p1", 1, "p3", 0),
      result("p2", 3, "p3", 0),
    ]);
    expect(order(standings)).toEqual(["p2", "p1", "p3"]);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("départage par différence de manches si la confrontation directe n'est pas encore jouée", () => {
    const standings = computeStandings(players(4), [
      result("p1", 1, "p3", 0),
      result("p2", 3, "p4", 0),
    ]);
    expect(order(standings)).toEqual(["p2", "p1", "p3", "p4"]);
  });

  it("recommence le départage depuis le premier critère sur le sous-groupe encore à égalité", () => {
    // p1, p2, p3 : 6 points chacun. Mini-classement à trois : 3 points chacun,
    // p2 et p3 à +1, p1 à −2 → p1 est séparé, p2 et p3 restent à égalité.
    // On recommence par la confrontation directe entre p2 et p3 : p2 l'a battu.
    // (Passer directement à la différence de manches générale aurait mis p3 devant.)
    const results = [
      result("p2", 2, "p3", 0),
      result("p1", 2, "p2", 1),
      result("p3", 3, "p1", 0),
      result("p2", 1, "p4", 0),
      result("p3", 3, "p4", 0),
      result("p1", 1, "p4", 0),
    ];
    const standings = computeStandings(players(4), results);
    expect(order(standings)).toEqual(["p2", "p3", "p1", "p4"]);
    expect(standings.rows.map((r) => r.gameDifference)).toEqual([2, 4, -1, -5]);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("égalité circulaire départagée par la différence de manches du mini-classement", () => {
    // p1 > p2 2-0, p2 > p3 2-1, p3 > p1 2-1 : 3 points chacun dans le mini-classement,
    // différences +1 (p1), −1 (p2), 0 (p3). La différence globale donnerait l'ordre inverse.
    const results = [
      result("p1", 2, "p2", 0),
      result("p2", 2, "p3", 1),
      result("p3", 2, "p1", 1),
      result("p1", 1, "p4", 0),
      result("p3", 3, "p4", 0),
      result("p2", 5, "p4", 0),
    ];
    const standings = computeStandings(players(4), results);
    expect(order(standings)).toEqual(["p1", "p3", "p2", "p4"]);
    expect(standings.rows.map((r) => [r.points, r.gameDifference])).toEqual([
      [6, 2],
      [6, 3],
      [6, 4],
      [0, -9],
    ]);

    // Critères inversés : la différence globale passe en premier et l'ordre change.
    const reversed = computeStandings(players(4), results, {
      tiebreakers: ["game_difference", "head_to_head"],
    });
    expect(order(reversed)).toEqual(["p2", "p3", "p1", "p4"]);
  });

  it("égalité circulaire parfaite dans le mini-classement : on passe à la différence globale", () => {
    // Triangle tout en 1-0 : mini-classement 3 points et 0 de différence pour chacun.
    const standings = computeStandings(players(4), [
      result("p1", 1, "p2", 0),
      result("p2", 1, "p3", 0),
      result("p3", 1, "p1", 0),
      result("p1", 1, "p4", 0),
      result("p2", 2, "p4", 0),
      result("p3", 3, "p4", 0),
    ]);
    expect(order(standings)).toEqual(["p3", "p2", "p1", "p4"]);
    expect(standings.rows.map((r) => r.gameDifference)).toEqual([3, 2, 1, -6]);
    expect(ranks(standings)).toEqual([1, 2, 3, 4]);
  });

  it("égalité à quatre scindée en 2 + 2, puis départage repris sur chaque sous-groupe", () => {
    // Tous à 4 points (1 V, 1 N, 1 D). La confrontation directe (= toute la poule ici) sépare
    // {a, b} (+1) de {c, d} (−1). On recommence sur chaque paire : a a battu b, c a battu d.
    // Sans reprise, la différence de manches ne les séparerait pas (ex æquo par tête de série).
    const group: Participant[] = [
      { id: "a", name: "A", seed: 4 },
      { id: "b", name: "B", seed: 3 },
      { id: "c", name: "C", seed: 2 },
      { id: "d", name: "D", seed: 1 },
    ];
    const standings = computeStandings(group, [
      result("a", 2, "b", 0),
      result("d", 1, "a", 0),
      result("b", 3, "c", 0),
      result("c", 2, "d", 0),
      result("a", 1, "c", 1),
      result("b", 0, "d", 0),
    ]);
    expect(standings.rows.map((r) => [r.participant.id, r.points, r.gameDifference])).toEqual([
      ["a", 4, 1],
      ["b", 4, 1],
      ["c", 4, -1],
      ["d", 4, -1],
    ]);
    expect(ranks(standings)).toEqual([1, 2, 3, 4]);
    expect(standings.rows.every((r) => !r.exAequo)).toBe(true);
  });

  it("compte les nuls dans les points et dans le mini-classement", () => {
    // p1, p2, p3 à 5 points. Mini-classement : p1 4 pts (V contre p3, N contre p2),
    // p2 2 pts (deux nuls), p3 1 pt. La différence globale donnerait p3, p2, p1.
    const standings = computeStandings(players(5), [
      result("p1", 1, "p2", 1),
      result("p2", 0, "p3", 0),
      result("p1", 1, "p3", 0),
      result("p1", 0, "p4", 0),
      result("p5", 3, "p1", 0),
      result("p2", 1, "p4", 0),
      result("p5", 2, "p2", 0),
      result("p3", 3, "p4", 0),
      result("p3", 1, "p5", 1),
      result("p5", 1, "p4", 0),
    ]);
    expect(
      standings.rows.map((r) => [r.participant.id, r.points, r.draws, r.gameDifference]),
    ).toEqual([
      ["p5", 10, 1, 6],
      ["p1", 5, 2, -2],
      ["p2", 5, 2, -1],
      ["p3", 5, 2, 2],
      ["p4", 1, 1, -5],
    ]);
  });

  it("garde le même rang en cas d'égalité parfaite, dans l'ordre des têtes de série", () => {
    // Triangle p2 > p3 > p4 > p2, tous 1-0, et tous battent p1 1-0.
    const group: Participant[] = [
      { id: "c", name: "C", seed: 4 },
      { id: "a", name: "A", seed: 2 },
      { id: "d", name: "D", seed: 1 },
      { id: "b", name: "B", seed: 3 },
    ];
    const standings = computeStandings(group, [
      result("a", 1, "b", 0),
      result("b", 1, "c", 0),
      result("c", 1, "a", 0),
      result("a", 1, "d", 0),
      result("b", 1, "d", 0),
      result("c", 1, "d", 0),
    ]);
    expect(order(standings)).toEqual(["a", "b", "c", "d"]);
    expect(ranks(standings)).toEqual([1, 1, 1, 4]);
    expect(standings.rows.map((r) => r.exAequo)).toEqual([true, true, true, false]);
  });

  it("met tout le monde ex æquo si tous les matchs sont nuls", () => {
    const standings = computeStandings(players(3), [
      result("p1", 1, "p2", 1),
      result("p1", 0, "p3", 0),
      result("p2", 2, "p3", 2),
    ]);
    expect(ranks(standings)).toEqual([1, 1, 1]);
    expect(standings.rows.every((r) => r.exAequo && r.points === 2)).toBe(true);
  });

  it("sans critère de départage, l'égalité de points reste une égalité", () => {
    const standings = computeStandings(
      players(3),
      [result("p1", 0, "p2", 3), result("p3", 1, "p1", 0), result("p2", 0, "p3", 0)],
      { tiebreakers: [] },
    );
    expect(order(standings)).toEqual(["p2", "p3", "p1"]);
    expect(ranks(standings)).toEqual([1, 1, 3]);
  });
});

describe("computeStandings : déterminisme et validation", () => {
  const results = [
    result("p1", 2, "p2", 1),
    result("p3", 0, "p1", 2),
    result("p4", 2, "p1", 1),
    result("p2", 2, "p3", 2),
    result("p4", 0, "p2", 2),
    result("p3", 1, "p4", 1),
  ];

  it("donne le même classement quel que soit l'ordre des résultats et des participants", () => {
    const expected = computeStandings(players(4), results);
    const swapped = results.map((r) =>
      result(r.participants[1], r.scores[1], r.participants[0], r.scores[0]),
    );
    for (let shift = 0; shift < results.length; shift++) {
      const rotated = [...results.slice(shift), ...results.slice(0, shift)];
      expect(computeStandings(players(4), rotated)).toEqual(expected);
      expect(computeStandings([...players(4)].reverse(), [...swapped].reverse())).toEqual(expected);
    }
  });

  it("ne modifie pas les entrées", () => {
    const group = [...players(4)].reverse();
    const settings = {
      points: { win: 3, draw: 1, loss: 0 },
      tiebreakers: ["head_to_head" as const],
    };
    const before = structuredClone({ group, results, settings });
    computeStandings(group, results, settings);
    expect({ group, results, settings }).toEqual(before);
  });

  it("refuse un résultat pour une paire absente de la poule", () => {
    expect(() => computeStandings(players(3), [result("p1", 1, "p9", 0)])).toThrow(
      /aucune paire de la poule/,
    );
    expect(() => computeStandings(players(3), [result("p1", 1, "p1", 0)])).toThrow(
      /aucune paire de la poule/,
    );
  });

  it("refuse deux résultats pour la même paire, dans un sens ou dans l'autre", () => {
    expect(() =>
      computeStandings(players(3), [result("p1", 1, "p2", 0), result("p2", 1, "p1", 0)]),
    ).toThrow(/même paire/);
  });

  it.each([-1, 1.5, Number.NaN])("refuse un score invalide (%s)", (score) => {
    expect(() => computeStandings(players(2), [result("p1", score, "p2", 0)])).toThrow(
      /entiers positifs ou nuls/,
    );
  });

  it("refuse un critère de départage non applicable aux poules", () => {
    expect(() => computeStandings(players(2), [], { tiebreakers: ["buchholz"] })).toThrow(
      /non pris en charge par les poules : buchholz/,
    );
  });

  it("refuse un barème qui n'est pas un nombre", () => {
    expect(() =>
      computeStandings(players(2), [], { points: { win: Number.NaN, draw: 1, loss: 0 } }),
    ).toThrow(/points de victoire/);
  });

  it("refuse une poule de moins de 2 participants", () => {
    expect(() => computeStandings(players(1), [])).toThrow(/au moins 2 participants/);
  });
});
