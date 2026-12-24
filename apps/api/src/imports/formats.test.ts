import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IMPORT_ISSUE_CODES, type ImportKind } from "@lislestart/shared";
import { describe, expect, it } from "vitest";
import { formatOf, parseImport, type ParsedImport } from "./formats";
import { DEFAULT_IMPORTS_CONFIG, type ImportLimits } from "./imports.config";
import { decodeImportFile } from "./parse/bytes";
import { FileRejectedError } from "./parse/issues";
import { jsonErrorOffset } from "./parse/json";
import { TEMPLATES } from "./templates";

const limits = DEFAULT_IMPORTS_CONFIG.limits;

const parse = (kind: ImportKind, text: string, l: ImportLimits = limits): ParsedImport =>
  parseImport(kind, formatOf(text), text, l);

function rejected(fn: () => unknown): FileRejectedError {
  try {
    fn();
  } catch (e) {
    if (e instanceof FileRejectedError) return e;
    throw e;
  }
  throw new Error("FileRejectedError attendue");
}

const json = (kind: ImportKind, body: Record<string, unknown>) =>
  JSON.stringify({ format: "lislestart.import", version: 1, kind, ...body });

describe("participants", () => {
  it("normalise les lignes CSV (types, NFC, espaces)", () => {
    const out = parse(
      "participants",
      "name,seed,external_ref,checked_in\n  E\u0301quipe A ,3,EX-1,TRUE\nB,,,\n",
    );
    expect(out.rows.map((r) => r.data)).toEqual([
      { name: "Équipe A", seed: 3, externalRef: "EX-1", checkedIn: true },
      { name: "B", seed: null, externalRef: null, checkedIn: null },
    ]);
    expect(out.rows.every((r) => r.errors.length === 0)).toBe(true);
  });

  it("refuse une colonne de donnée personnelle en expliquant pourquoi", () => {
    for (const column of ["email", "E-mail", "téléphone", "phone", "adresse"]) {
      const e = rejected(() => parse("participants", `name,${column}\nA,x\n`));
      expect(e.issues[0]).toMatchObject({ code: "personal_data_column", line: 1 });
      expect(e.issues[0]!.message).toContain("donnée personnelle");
    }
  });

  it("refuse les colonnes inconnues, en double ou manquantes", () => {
    expect(rejected(() => parse("participants", "name,pseudo\nA,b\n")).issues[0]!.code).toBe(
      "unknown_column",
    );
    expect(rejected(() => parse("participants", "name,name\nA,b\n")).issues[0]!.code).toBe(
      "duplicate_column",
    );
    expect(rejected(() => parse("participants", "seed\n1\n")).issues[0]).toMatchObject({
      code: "missing_column",
      column: "name",
    });
  });

  it("signale une erreur par cellule, à sa ligne et sa colonne", () => {
    const out = parse(
      "participants",
      'name,seed,external_ref,checked_in\n"A\nB",1,,\n,0,ok ref,peut-être\nC,1\n',
    );
    expect(out.rows[0]!.errors[0]).toMatchObject({ code: "invalid_character", line: 2 });
    expect(out.rows[1]!.errors.map((e) => [e.code, e.line, e.column])).toEqual([
      ["required", 4, "name"],
      ["invalid_value", 4, "seed"],
      ["invalid_value", 4, "external_ref"],
      ["invalid_value", 4, "checked_in"],
    ]);
    expect(out.rows[2]!.errors[0]).toMatchObject({ code: "column_count", line: 5 });
  });

  it("donne le chemin JSON exact de chaque erreur", () => {
    const participants = Array.from({ length: 13 }, (_, i) => ({ name: `Équipe ${i}` }));
    participants[12] = { name: "X", seed: -1 } as never;
    const out = parse("participants", json("participants", { participants }));
    expect(out.rows[12]!.errors[0]).toMatchObject({
      code: "invalid_value",
      path: "participants[12].seed",
    });
  });

  it("refuse les champs inconnus, personnels compris", () => {
    const out = parse(
      "participants",
      json("participants", { participants: [{ name: "A", email: "a@example.test", rang: 1 }] }),
    );
    expect(out.rows[0]!.errors.map((e) => [e.code, e.path])).toEqual([
      ["personal_data_column", "participants[0].email"],
      ["unknown_field", "participants[0].rang"],
    ]);
  });

  it("vérifie l'enveloppe JSON : format, version, kind, champs", () => {
    const base = {
      format: "lislestart.import",
      version: 1,
      kind: "participants",
      participants: [],
    };
    const codes = (doc: unknown) =>
      rejected(() => parse("participants", JSON.stringify(doc))).issues.map((i) => i.code);
    expect(codes({ ...base, version: 2 })).toEqual(["unsupported_version"]);
    expect(codes({ ...base, kind: "results" })).toEqual(["kind_mismatch"]);
    expect(codes({ ...base, extra: 1 })).toEqual(["unknown_field"]);
    expect(codes([])).toEqual(["invalid_value"]);
    expect(codes(base)).toEqual(["empty_file"]);
  });

  it("refuse trop de lignes JSON", () => {
    const participants = Array.from({ length: 3 }, (_, i) => ({ name: `E${i}` }));
    const e = rejected(() =>
      parse("participants", json("participants", { participants }), { ...limits, maxRows: 2 }),
    );
    expect(e.issues[0]!.code).toBe("too_many_rows");
  });
});

describe("seeding et résultats", () => {
  it("lit un seeding CSV et JSON (stageId facultatif)", () => {
    expect(parse("seeding", "rank,team\n1,EX-1\n").rows[0]!.data).toEqual({
      rank: 1,
      team: "EX-1",
    });
    const out = parse(
      "seeding",
      json("seeding", { stageId: "s1", order: [{ rank: 1, team: "A" }] }),
    );
    expect(out.stageId).toBe("s1");
  });

  it("lit une ligne de résultat CSV : score, manches compactes, forfait", () => {
    const out = parse(
      "results",
      "stage,bracket,round,match,winner,score,games,forfeit\n" +
        "1,,1,1,A,2-1,13-9|7-13|13-11,\n" +
        ",losers,2,1,,,,both\n" +
        ",,1,2,A,,,\n" +
        ",,1,3,,,,b\n" +
        ",,1,4,A,2-0,,a\n" +
        ",,1,5,A,2:0,,\n",
    );
    expect(out.rows[0]!.data).toEqual({
      stage: "1",
      bracket: "winners",
      round: 1,
      match: 1,
      winner: "A",
      score: [2, 1],
      games: [
        { scores: [13, 9], stats: {} },
        { scores: [7, 13], stats: {} },
        { scores: [13, 11], stats: {} },
      ],
      forfeit: "none",
    });
    expect(out.rows[1]!.data).toMatchObject({ bracket: "losers", forfeit: "both", winner: null });
    expect(out.rows[2]!.errors[0]!.code).toBe("required");
    expect(out.rows[3]!.data).toMatchObject({ forfeit: "b" });
    expect(out.rows[4]!.errors[0]!.code).toBe("invalid_result");
    expect(out.rows[5]!.errors[0]).toMatchObject({ code: "invalid_value", column: "score" });
  });

  it("lit les manches détaillées JSON (charge utile de #35) et refuse un champ inconnu", () => {
    const out = parse(
      "results",
      json("results", {
        results: [
          {
            round: 1,
            match: 1,
            winner: "A",
            games: [{ scores: [13, 2], stats: { carte: "Mirage" } }],
          },
          { round: 1, match: 2, winner: "A", games: [{ scores: [1, 0], bonus: 1 }] },
        ],
      }),
    );
    expect(out.rows[0]!.data).toMatchObject({
      games: [{ scores: [13, 2], stats: { carte: "Mirage" } }],
    });
    expect(out.rows[1]!.errors[0]).toMatchObject({
      code: "unknown_field",
      path: "results[1].games[0]",
    });
  });

  it("n'accepte un import de tournoi qu'en JSON (415 en CSV)", () => {
    expect(rejected(() => parse("tournament", "name\nA\n")).status).toBe(415);
  });
});

describe("modèles servis par l'API", () => {
  it.each(Object.entries(TEMPLATES))("%s passe l'analyse sans erreur", (_file, template) => {
    const text = decodeImportFile(Buffer.from(template.body, "utf8"));
    const out = parse(template.kind, text);
    expect(out.rows.flatMap((r) => r.errors)).toEqual([]);
    if (template.kind !== "tournament") expect(out.rows.length).toBeGreaterThan(0);
  });
});

describe("exemples de docs/import.md (fixtures)", () => {
  const doc = readFileSync(join(__dirname, "../../../../docs/import.md"), "utf8");
  const blocks = [...doc.matchAll(/<!-- fixture: (\w+) -->\s*```(csv|json)\n([\s\S]*?)```/gu)].map(
    (m) => ({ kind: m[1] as ImportKind, format: m[2]!, body: m[3]! }),
  );

  it("contient un exemple CSV et JSON par type (JSON seul pour le tournoi)", () => {
    expect(blocks.map((b) => `${b.kind}.${b.format}`).sort()).toEqual(
      Object.keys(TEMPLATES).sort(),
    );
  });

  it.each(blocks.map((b) => [`${b.kind}.${b.format}`, b] as const))(
    "%s : identique au modèle servi par l'API, et analysé sans erreur",
    (file, block) => {
      const template = TEMPLATES[file]!;
      const normalize = (text: string) =>
        block.format === "json"
          ? JSON.stringify(JSON.parse(text))
          : text.replace(/\r\n/gu, "\n").trim();
      expect(normalize(block.body)).toBe(normalize(template.body));
      const out = parse(block.kind, block.body);
      expect(out.rows.flatMap((r) => r.errors)).toEqual([]);
    },
  );
});

// --- Robustesse : fuzz déterministe ----------------------------------------------------------

/** Générateur pseudo-aléatoire à graine fixe (mulberry32) : mêmes cas à chaque exécution. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKENS = [
  ",",
  ";",
  '"',
  '""',
  "\n",
  "\r\n",
  "\r",
  "name",
  "seed",
  "rank",
  "team",
  "round",
  "match",
  "winner",
  "score",
  "games",
  "forfeit",
  "external_ref",
  "checked_in",
  "email",
  "1",
  "-1",
  "2-1",
  "13-9|7-13",
  "=1+1",
  "@x",
  "é",
  "e\u0301",
  "\u200b",
  "\u0000",
  "\u0007",
  "{",
  "}",
  "[",
  "]",
  ":",
  "__proto__",
  '"kind"',
  '"participants"',
  "true",
  "null",
  "9007199254740993",
  "<b>",
  " ",
  "\t",
  "😀",
  "\ufeff",
];

const KINDS: ImportKind[] = ["participants", "seeding", "results", "tournament"];
const SMALL: ImportLimits = {
  ...limits,
  maxRows: 50,
  maxColumns: 8,
  maxCellLength: 30,
  maxJsonDepth: 6,
  maxJsonKeys: 200,
  maxIssues: 20,
};
const CODES = new Set<string>(IMPORT_ISSUE_CODES);

/** Analyse complète ; toute autre exception que FileRejectedError fait échouer le test. */
function pipeline(kind: ImportKind, raw: Buffer): ParsedImport | FileRejectedError {
  try {
    const text = decodeImportFile(raw);
    return parse(kind, text, SMALL);
  } catch (e) {
    if (e instanceof FileRejectedError) return e;
    throw e;
  }
}

describe("fuzz déterministe des analyseurs", () => {
  it("ne lève jamais d'exception non gérée et reste borné (3 000 entrées, graines fixes)", () => {
    for (let seed = 1; seed <= 3_000; seed++) {
      const rand = prng(seed);
      const kind = KINDS[seed % KINDS.length]!;
      let raw: Buffer;
      if (seed % 3 === 0) {
        // Modèle muté : octets remplacés, insérés ou supprimés
        const templates = Object.values(TEMPLATES);
        const bytes = [...Buffer.from(templates[Math.floor(rand() * templates.length)]!.body)];
        for (let k = 0; k < 1 + Math.floor(rand() * 6); k++) {
          const at = Math.floor(rand() * (bytes.length + 1));
          const op = rand();
          if (op < 0.4) bytes[at] = Math.floor(rand() * 256);
          else if (op < 0.7) bytes.splice(at, 0, Math.floor(rand() * 256));
          else bytes.splice(at, 1);
        }
        raw = Buffer.from(bytes);
      } else {
        const parts: string[] = [];
        for (let k = 0; k < Math.floor(rand() * 80); k++) {
          parts.push(TOKENS[Math.floor(rand() * TOKENS.length)]!);
        }
        raw = Buffer.from(parts.join(""), "utf8");
      }
      const out = pipeline(kind, raw);
      const issues =
        out instanceof FileRejectedError
          ? out.issues
          : out.rows.flatMap((r) => [...r.errors, ...r.warnings]);
      if (out instanceof FileRejectedError) {
        expect([400, 413, 415]).toContain(out.status);
        expect(out.issues.length).toBeGreaterThan(0);
        expect(out.issues.length).toBeLessThanOrEqual(
          Math.max(SMALL.maxIssues, SMALL.maxColumns + 4),
        );
      } else {
        expect(out.rows.length).toBeLessThanOrEqual(SMALL.maxRows);
      }
      for (const issue of issues) {
        expect(CODES.has(issue.code)).toBe(true);
        expect(typeof issue.message).toBe("string");
        if (issue.value !== undefined) expect([...issue.value].length).toBeLessThanOrEqual(40);
      }
    }
  });

  it("localise les erreurs JSON comme JSON.parse les détecte (2 000 entrées)", () => {
    const pieces = [
      "{",
      "}",
      "[",
      "]",
      ",",
      ":",
      '"a"',
      '"\\u00e9"',
      '"\\x"',
      "1",
      "-0.5e3",
      "01",
      "true",
      "nul",
      " ",
      "\n",
    ];
    for (let seed = 1; seed <= 2_000; seed++) {
      const rand = prng(10_000 + seed);
      const text = Array.from(
        { length: Math.floor(rand() * 14) },
        () => pieces[Math.floor(rand() * pieces.length)],
      ).join("");
      let valid = true;
      try {
        JSON.parse(text);
      } catch {
        valid = false;
      }
      expect([text, jsonErrorOffset(text) === -1]).toEqual([text, valid]);
    }
  });
});

describe("résultats JSON : champs et manches refusés", () => {
  const codes = (results: unknown[]) =>
    parse("results", json("results", { results })).rows.map((r) => r.errors[0]?.code ?? null);
  const messages = (results: unknown[]) =>
    parse("results", json("results", { results })).rows.map((r) => r.errors[0]?.message ?? "");

  it("valeurs mal typées", () => {
    expect(
      codes([
        { stage: 2, round: 1, match: 1, winner: "A", score: "2-0" },
        { round: "un", match: 1, winner: "A", score: "2-0" },
        { round: 1, match: 1, winner: 3, score: "2-0" },
        { round: 1, match: 1, winner: "A", score: 20 },
        { round: 1, match: 1, winner: "A", forfeit: 1 },
      ]),
    ).toEqual([null, "invalid_value", "invalid_value", "invalid_value", "invalid_value"]);
  });

  it("cohérence : double forfait sans vainqueur, vainqueur obligatoire, score ou manches", () => {
    expect(
      codes([
        { round: 1, match: 1, winner: "A", forfeit: "both" },
        { round: 1, match: 1, score: "2-0" },
        { round: 1, match: 1, winner: "A" },
        { round: 1, match: 1, forfeit: "a", games: [{ scores: [1, 0] }] },
      ]),
    ).toEqual(["invalid_result", "required", "required", "invalid_result"]);
  });

  it("manches : liste, objet, champs, scores et statistiques", () => {
    const row = (games: unknown) => ({ round: 1, match: 1, winner: "A", games });
    expect(
      messages([
        row([]),
        row(["x"]),
        row([{ scores: [1, 0], bonus: 1 }]),
        row([{ scores: [1] }]),
        row([{ scores: [1, 0], stats: [] }]),
        row([{ scores: [1, 0], stats: { ["k".repeat(33)]: 1 } }]),
        row([{ scores: [1, 0], stats: { carte: "" } }]),
        row([{ scores: [1, 0], stats: { carte: true } }]),
        row([{ scores: [1, 0], stats: { carte: 3 } }]),
      ]),
    ).toEqual([
      expect.stringMatching(/liste de 1 à/),
      expect.stringMatching(/objet \{ scores, stats \}/),
      expect.stringMatching(/champ inconnu/),
      expect.stringMatching(/scores des deux/),
      expect.stringMatching(/clé → valeur/),
      expect.stringMatching(/trop longue/),
      expect.stringMatching(/statistique vide/),
      expect.stringMatching(/nombre ou texte/),
      "",
    ]);
  });
});

describe("enveloppe JSON : cas refusés", () => {
  it("seeding : stageId invalide", () => {
    const e = rejected(() => parse("seeding", json("seeding", { stageId: "", order: [] })));
    expect(e.issues[0]!.path).toBe("stageId");
  });

  it("tournoi : schéma refusé, liste absente acceptée", () => {
    const bad = rejected(() =>
      parse("tournament", json("tournament", { tournament: { name: 3 } })),
    );
    expect(bad.issues[0]!.path).toMatch(/^tournament/);
    const body = JSON.parse(TEMPLATES["tournament.json"]!.body) as Record<string, unknown>;
    delete body.participants;
    expect(parse("tournament", JSON.stringify(body)).rows).toEqual([]);
  });

  it("liste qui n'en est pas une, ligne qui n'est pas un objet", () => {
    expect(
      rejected(() => parse("participants", json("participants", { participants: {} }))).issues[0]!
        .code,
    ).toBe("required");
    const out = parse("participants", json("participants", { participants: [3] }));
    expect(out.rows[0]!.errors[0]!.message).toBe("Objet attendu.");
  });
});

describe("CSV : manches et booléens", () => {
  it("manches illisibles, booléen inconnu", () => {
    const out = parse("results", "round,match,winner,games\n1,1,A,13-9|x\n");
    expect(out.rows[0]!.errors[0]!.message).toMatch(/séparés par \|/);
    const p = parse("participants", "name,checked_in\nA,peut-être\n");
    expect(p.rows[0]!.errors[0]!.message).toMatch(/true ou false/);
  });
});
