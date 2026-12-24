import { describe, expect, it } from "vitest";
import {
  answerDistribution,
  buildPickemSpec,
  pickemAnswerPoints,
  PickemError,
  resolvePickem,
  type PickemContext,
  type PickemMatchData,
} from "./pickem.js";

const match = (over: Partial<PickemMatchData> & Pick<PickemMatchData, "round" | "number">) =>
  ({
    stageId: "s1",
    bestOf: 3,
    finished: true,
    isBye: false,
    slots: [],
    winnerId: null,
    games: [],
    ...over,
  }) satisfies PickemMatchData;

const slots = (a: [string, number, number], b: [string, number, number]) => [
  { participantId: a[0], seed: a[1], score: a[2] },
  { participantId: b[0], seed: b[1], score: b[2] },
];

/** Demies A1-D4 / B2-C3 puis finale A1-B2 gagnée 2-0 par A. */
const bracket = (): PickemMatchData[] => [
  match({ round: 1, number: 1, slots: slots(["A", 1, 2], ["D", 4, 0]), winnerId: "A" }),
  match({
    round: 1,
    number: 2,
    slots: slots(["B", 2, 1], ["C", 3, 2]),
    winnerId: "C",
    games: [
      { winnerId: "B", stats: { map: "Nuit", mvp: "p1" } },
      { winnerId: "C", stats: { map: "Aube", mvp: "p2" } },
      { winnerId: "C", stats: { map: "Nuit", mvp: "p2" } },
    ],
  }),
  match({
    round: 2,
    number: 1,
    slots: slots(["A", 1, 2], ["C", 3, 0]),
    winnerId: "A",
    games: [
      { winnerId: "A", stats: { map: "Nuit", mvp: "p1", kills: 12 } },
      { winnerId: "A", stats: { map: "Nuit", mvp: "p1", kills: 9 } },
    ],
  }),
];

const ctx = (over: Partial<PickemContext> = {}): PickemContext => ({
  stages: [{ id: "s1", order: 1, format: "single_elimination" }],
  matches: bracket(),
  teams: ["A", "B", "C", "D"].map((id) => ({ id, name: `Équipe ${id}` })),
  players: [
    { id: "p1", name: "Pixel" },
    { id: "p2", name: "Nova" },
  ],
  stat: null,
  ...over,
});

const stat = (kind: "CHOICE" | "NUMBER" | "PLAYER", key: string, choices: string[] = []) => ({
  key,
  kind,
  choices,
});

describe("buildPickemSpec", () => {
  it("refuse une statistique non relevée", () => {
    expect(() =>
      buildPickemSpec({ template: "most_picked", subject: "map", stageId: null }, ctx()),
    ).toThrow(PickemError);
  });

  it("propose les choix de la statistique", () => {
    const { options } = buildPickemSpec(
      { template: "most_picked", subject: "map", stageId: null },
      ctx({ stat: stat("CHOICE", "map", ["Nuit", "Aube"]) }),
    );
    expect(options.map((o) => o.id)).toEqual(["Nuit", "Aube"]);
  });

  it("refuse un classement sur une phase sans élimination", () => {
    expect(() =>
      buildPickemSpec(
        { template: "ranking", subject: "winner", stageId: null },
        ctx({ stages: [{ id: "s1", order: 1, format: "swiss" }] }),
      ),
    ).toThrow(/élimination/);
  });

  it("refuse un sujet inconnu", () => {
    expect(() =>
      buildPickemSpec({ template: "yes_no", subject: "autre", stageId: null }, ctx()),
    ).toThrow(PickemError);
  });

  it("découpe un total en quatre tranches", () => {
    const { spec, options } = buildPickemSpec(
      { template: "total", subject: "decider_matches", stageId: null },
      ctx(),
    );
    expect(spec.bucketWidth).toBe(1);
    expect(options.map((o) => o.label)).toEqual(["0 à 0", "1 à 1", "2 à 2", "3 et plus"]);
  });
});

describe("resolvePickem", () => {
  const spec = (
    template: "most_picked" | "best_on_stat" | "total" | "ranking" | "yes_no",
    subject: string,
    over: Partial<Parameters<typeof resolvePickem>[0]> = {},
  ) => ({ template, subject, stageId: null, statKind: null, bucketWidth: null, ...over });

  it("reste en attente tant qu'un match n'est pas terminé", () => {
    const matches = bracket();
    matches[2] = { ...matches[2]!, finished: false };
    expect(resolvePickem(spec("ranking", "winner"), ctx({ matches }))).toEqual({
      status: "pending",
    });
  });

  it("résout le vainqueur et le dernier carré", () => {
    expect(resolvePickem(spec("ranking", "winner"), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["A"],
    });
    const top4 = resolvePickem(spec("ranking", "top4"), ctx());
    expect(top4).toMatchObject({ status: "resolved" });
    expect(top4.status === "resolved" && top4.correctOptionIds.sort()).toEqual([
      "A",
      "B",
      "C",
      "D",
    ]);
  });

  it("résout la plus grosse surprise sur l'écart de seed", () => {
    // C (seed 3) bat B (seed 2) : écart 1 ; seul upset
    expect(resolvePickem(spec("ranking", "upset"), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["C"],
    });
  });

  it("annule quand personne n'a créé la surprise", () => {
    const matches = bracket().map((m) => ({ ...m, winnerId: m.slots[0]!.participantId }));
    expect(resolvePickem(spec("ranking", "upset"), ctx({ matches }))).toMatchObject({
      status: "cancelled",
    });
  });

  it("résout le plus choisi, ex æquo compris", () => {
    expect(resolvePickem(spec("most_picked", "map", { statKind: "CHOICE" }), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["Nuit"],
    });
  });

  it("annule quand la statistique n'a jamais été relevée", () => {
    expect(
      resolvePickem(spec("most_picked", "personnage", { statKind: "CHOICE" }), ctx()),
    ).toMatchObject({ status: "cancelled", reason: expect.stringContaining("relevée") });
  });

  it("résout le meilleur joueur désigné et le meilleur total chiffré", () => {
    expect(resolvePickem(spec("best_on_stat", "mvp", { statKind: "PLAYER" }), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["p1"],
    });
    expect(resolvePickem(spec("best_on_stat", "kills", { statKind: "NUMBER" }), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["A"],
    });
  });

  it("compte les matchs allés à la manche décisive", () => {
    // Un seul match a joué ses 3 manches
    expect(resolvePickem(spec("total", "decider_matches", { bucketWidth: 1 }), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["b1"],
    });
  });

  it("total : le score en manches suffit quand le détail manque (start.gg), sinon annulée", () => {
    // Scores seuls, comme un set start.gg sans détail : B-C 1-2 est allé en 3 manches
    const scoresOnly = bracket().map((m) => ({ ...m, games: [] }));
    expect(
      resolvePickem(
        spec("total", "decider_matches", { bucketWidth: 1 }),
        ctx({ matches: scoresOnly }),
      ),
    ).toEqual({ status: "resolved", correctOptionIds: ["b1"] });
    // Ni score ni manches : donnée jamais relevée, la question est annulée (pas « 0 »)
    const nothing = bracket().map((m) => ({
      ...m,
      games: [],
      slots: m.slots.map((x) => ({ ...x, score: null })),
    }));
    expect(
      resolvePickem(
        spec("total", "decider_matches", { bucketWidth: 1 }),
        ctx({ matches: nothing }),
      ),
    ).toMatchObject({ status: "cancelled" });
  });

  it("résout les questions oui/non", () => {
    expect(resolvePickem(spec("yes_no", "final_sweep"), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["yes"],
    });
    expect(resolvePickem(spec("yes_no", "top_seed_wins"), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["yes"],
    });
  });

  it("ignore les exempts et les autres phases", () => {
    const matches = [
      ...bracket(),
      match({ stageId: "s2", round: 1, number: 1, finished: false }),
      match({ round: 1, number: 3, isBye: true, finished: false }),
    ];
    const result = resolvePickem(spec("ranking", "winner", { stageId: "s1" }), ctx({ matches }));
    expect(result).toEqual({ status: "resolved", correctOptionIds: ["A"] });
  });
});

describe("points et répartition", () => {
  it("donne les points d'une bonne réponse seulement", () => {
    expect(pickemAnswerPoints("A", ["A", "B"], 20)).toBe(20);
    expect(pickemAnswerPoints("C", ["A"], 20)).toBe(0);
    expect(pickemAnswerPoints(null, ["A"], 20)).toBe(0);
  });

  it("répartit en pourcentages entiers de somme 100", () => {
    const shares = answerDistribution(["a", "b", "c"], ["a", "a", "b"]);
    expect(shares).toEqual([
      { optionId: "a", percent: 67 },
      { optionId: "b", percent: 33 },
      { optionId: "c", percent: 0 },
    ]);
    expect(answerDistribution(["a", "b"], [])).toEqual([
      { optionId: "a", percent: 0 },
      { optionId: "b", percent: 0 },
    ]);
  });
});

describe("buildPickemSpec : cas limites", () => {
  const build = (input: Parameters<typeof buildPickemSpec>[0], over: Partial<PickemContext> = {}) =>
    buildPickemSpec(input, ctx(over));

  it("exige au moins deux choix pour le plus choisi", () => {
    expect(() =>
      build(
        { template: "most_picked", subject: "map", stageId: null },
        { stat: stat("CHOICE", "map", ["Nuit"]) },
      ),
    ).toThrow(/deux choix/);
  });

  it("propose les joueurs ou les équipes selon la statistique", () => {
    const players = build(
      { template: "best_on_stat", subject: "mvp", stageId: null },
      { stat: stat("PLAYER", "mvp") },
    );
    expect(players.options.map((o) => o.id)).toEqual(["p2", "p1"]);
    const teams = build(
      { template: "best_on_stat", subject: "kills", stageId: null },
      { stat: stat("NUMBER", "kills") },
    );
    expect(teams.options).toHaveLength(4);
    expect(() =>
      build(
        { template: "best_on_stat", subject: "mvp", stageId: null },
        { stat: stat("PLAYER", "mvp"), players: [{ id: "p1", name: "Pixel" }] },
      ),
    ).toThrow(/Pas assez/);
  });

  it("refuse un total sans match à plusieurs manches", () => {
    expect(() =>
      build(
        { template: "total", subject: "decider_matches", stageId: null },
        { matches: bracket().map((m) => ({ ...m, bestOf: 1 })) },
      ),
    ).toThrow(/plusieurs manches/);
  });

  it("refuse un classement à moins de deux participants et un oui/non sans élimination", () => {
    expect(() =>
      build({ template: "ranking", subject: "winner", stageId: null }, { teams: [] }),
    ).toThrow(/Pas assez/);
    expect(() =>
      build(
        { template: "yes_no", subject: "final_sweep", stageId: null },
        { stages: [{ id: "s1", order: 1, format: "swiss" }] },
      ),
    ).toThrow(/élimination/);
  });

  it("cible la phase demandée, ou aucune si elle n'existe pas", () => {
    expect(() => build({ template: "ranking", subject: "winner", stageId: "inconnue" })).toThrow(
      /élimination/,
    );
  });
});

describe("resolvePickem : cas limites", () => {
  const spec = (template: string, subject: string, extra: object = {}) =>
    ({ template, subject, stageId: null, ...extra }) as never;

  it("annule un classement ou un oui/non sans finale terminée", () => {
    const unfinished = bracket().map((m) => (m.round === 2 ? { ...m, winnerId: null } : m));
    for (const [t, s] of [
      ["ranking", "winner"],
      ["yes_no", "final_sweep"],
    ] as const) {
      expect(resolvePickem(spec(t, s), ctx({ matches: unfinished }))).toMatchObject({
        status: "cancelled",
      });
    }
  });

  it("annule le dernier carré incomplet", () => {
    const thin = bracket().filter((m) => m.round === 2);
    expect(resolvePickem(spec("ranking", "top4"), ctx({ matches: thin }))).toMatchObject({
      status: "cancelled",
      reason: expect.stringContaining("quatre"),
    });
  });

  it("annule quand les têtes de série ou le score sont inconnus", () => {
    const noSeed = bracket().map((m) =>
      m.round === 2 ? { ...m, slots: m.slots.map((x) => ({ ...x, seed: null })) } : m,
    );
    expect(resolvePickem(spec("yes_no", "top_seed_wins"), ctx({ matches: noSeed }))).toMatchObject({
      status: "cancelled",
    });
    const noScore = bracket().map((m) =>
      m.round === 2 ? { ...m, slots: m.slots.map((x) => ({ ...x, score: null })) } : m,
    );
    expect(resolvePickem(spec("yes_no", "final_sweep"), ctx({ matches: noScore }))).toMatchObject({
      status: "cancelled",
    });
  });

  it("résout le favori qui gagne et une finale non sèche", () => {
    expect(resolvePickem(spec("yes_no", "top_seed_wins"), ctx())).toEqual({
      status: "resolved",
      correctOptionIds: ["yes"],
    });
    const close = bracket().map((m) =>
      m.round === 2 ? { ...m, slots: slots(["A", 1, 2], ["C", 3, 1]) } : m,
    );
    expect(resolvePickem(spec("yes_no", "final_sweep"), ctx({ matches: close }))).toEqual({
      status: "resolved",
      correctOptionIds: ["no"],
    });
  });

  it("garde tous les ex æquo de la plus grosse surprise et ignore les slots sans seed", () => {
    const tie = [
      match({ round: 1, number: 1, slots: slots(["A", 4, 2], ["B", 1, 0]), winnerId: "A" }),
      match({ round: 1, number: 2, slots: slots(["C", 5, 2], ["D", 2, 0]), winnerId: "C" }),
      match({
        round: 1,
        number: 3,
        slots: [
          { participantId: "E", seed: null, score: 2 },
          { participantId: "F", seed: 1, score: 0 },
        ],
        winnerId: "E",
      }),
    ];
    const out = resolvePickem(spec("ranking", "upset"), ctx({ matches: tie }));
    expect(out).toMatchObject({ status: "resolved" });
    expect((out as { correctOptionIds: string[] }).correctOptionIds.sort()).toEqual(["A", "C"]);
  });

  it("annule le meilleur joueur sans aucune valeur et gère une phase sans match", () => {
    expect(
      resolvePickem(spec("best_on_stat", "inconnu", { statKind: "PLAYER" }), ctx()),
    ).toMatchObject({ status: "cancelled" });
    expect(resolvePickem(spec("ranking", "winner", { stageId: "vide" }), ctx())).toEqual({
      status: "pending",
    });
  });

  it("plafonne un total à la dernière tranche", () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      match({
        round: 1,
        number: i + 1,
        games: [
          { winnerId: "A", stats: {} },
          { winnerId: "A", stats: {} },
          { winnerId: "B", stats: {} },
        ],
      }),
    );
    expect(resolvePickem(spec("total", "decider_matches"), ctx({ matches: many }))).toEqual({
      status: "resolved",
      correctOptionIds: ["b3"],
    });
  });
});

describe("cas limites de la construction et de la résolution", () => {
  const base = { template: "ranking" as const, subject: "winner", stageId: null };

  it("classement : un seul participant refusé, sinon options triées par nom", () => {
    expect(() => buildPickemSpec(base, ctx({ teams: [{ id: "A", name: "Seule" }] }))).toThrow(
      "Pas assez de participants.",
    );
    const built = buildPickemSpec(base, ctx());
    expect(built.options.map((o) => o.id)).toEqual(["A", "B", "C", "D"]);
  });

  it("oui/non : options Oui et Non ; phase sans élimination ou absente refusée", () => {
    const yesNo = { template: "yes_no" as const, subject: "top_seed_wins", stageId: null };
    expect(buildPickemSpec(yesNo, ctx()).options.map((o) => o.id)).toEqual(["yes", "no"]);
    expect(() => buildPickemSpec(yesNo, ctx({ stages: [] }))).toThrow(PickemError);
    expect(() => buildPickemSpec({ ...yesNo, stageId: "inconnue" }, ctx())).toThrow(PickemError);
  });

  it("le plus choisi : sans statistique, moins de deux choix", () => {
    expect(() =>
      buildPickemSpec(
        { template: "most_picked", subject: "map", stageId: null },
        ctx({ stat: null }),
      ),
    ).toThrow(PickemError);
  });

  it("résolution oui/non : tête de série inconnue annulée, sans phase aucune finale", () => {
    const spec = {
      template: "yes_no" as const,
      subject: "top_seed_wins",
      stageId: null,
      statKind: null,
      bucketWidth: null,
    };
    const noSeed = bracket().map((m) =>
      m.round === 2 ? { ...m, slots: m.slots.map((s) => ({ ...s, seed: null })) } : m,
    );
    expect(resolvePickem(spec, ctx({ matches: noSeed })).status).toBe("cancelled");
    expect(resolvePickem(spec, ctx({ stages: [], matches: [] })).status).toBe("pending");
    const lost = bracket().map((m) =>
      m.round === 2 ? { ...m, slots: m.slots.map((s) => ({ ...s, score: null })) } : m,
    );
    expect(resolvePickem({ ...spec, subject: "final_sweep" }, ctx({ matches: lost })).status).toBe(
      "cancelled",
    );
    // Phase sans match joué, ou aucune phase déclarée alors que des matchs existent
    const twoStages = ctx({
      stages: [
        { id: "s1", order: 1, format: "single_elimination" },
        { id: "s2", order: 2, format: "single_elimination" },
      ],
    });
    expect(resolvePickem(spec, twoStages).status).toBe("cancelled");
    expect(resolvePickem(spec, ctx({ stages: [] })).status).toBe("cancelled");
    const upset = bracket().map((m) => (m.round === 2 ? { ...m, winnerId: "C" } : m));
    expect(resolvePickem(spec, ctx({ matches: upset })).status).toBe("resolved");
  });

  it("répartition : option sans réponse", () => {
    expect(answerDistribution(["a", "b"], [])).toEqual([
      { optionId: "a", percent: 0 },
      { optionId: "b", percent: 0 },
    ]);
  });
});
