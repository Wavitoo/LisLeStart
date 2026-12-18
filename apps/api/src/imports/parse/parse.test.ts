import { describe, expect, it } from "vitest";
import { DEFAULT_IMPORTS_CONFIG } from "../imports.config";
import { decodeImportFile, firstInvalidUtf8 } from "./bytes";
import { detectDelimiter, parseCsv } from "./csv";
import { FileRejectedError, issueValue } from "./issues";
import { jsonPath, parseJsonDocument } from "./json";
import { normalizeText } from "./text";

const limits = DEFAULT_IMPORTS_CONFIG.limits;
const bytes = (text: string) => Buffer.from(text, "utf8");

/** Erreur de fichier attendue : statut HTTP et codes des problèmes. */
function rejected(fn: () => unknown): FileRejectedError {
  try {
    fn();
  } catch (e) {
    if (e instanceof FileRejectedError) return e;
    throw e;
  }
  throw new Error("FileRejectedError attendue");
}

describe("decodeImportFile : type par les octets, UTF-8 strict", () => {
  it("retire la BOM UTF-8 et garde le texte", () => {
    expect(decodeImportFile(Buffer.from([0xef, 0xbb, 0xbf, ...bytes("name\nÉquipe")]))).toBe(
      "name\nÉquipe",
    );
  });

  it.each([
    ["xlsx (zip)", [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]],
    ["xls (OLE)", [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]],
    ["PDF", [...bytes("%PDF-1.7\n")]],
    ["gzip", [0x1f, 0x8b, 0x08]],
    ["PNG", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]],
    ["UTF-16", [0xff, 0xfe, 0x6e, 0x00]],
  ])("refuse %s par ses octets (415)", (_label, raw) => {
    const e = rejected(() => decodeImportFile(Buffer.from(raw)));
    expect(e.status).toBe(415);
    expect(e.issues[0]!.code).toBe("unsupported_type");
  });

  it("refuse le HTML et le XML (415), même précédés d'espaces", () => {
    expect(rejected(() => decodeImportFile(bytes("  <!doctype html><p>x</p>"))).status).toBe(415);
    expect(rejected(() => decodeImportFile(bytes("<?xml version='1.0'?>"))).status).toBe(415);
  });

  it("refuse un octet nul n'importe où (contenu binaire, 415)", () => {
    const e = rejected(() => decodeImportFile(bytes("name\nA\u0000B")));
    expect(e.status).toBe(415);
  });

  it("refuse l'UTF-8 invalide avec la ligne de la première séquence fautive", () => {
    const raw = Buffer.concat([bytes("name\nAlpha\nBr"), Buffer.from([0xe9]), bytes("sil\n")]);
    const e = rejected(() => decodeImportFile(raw));
    expect(e.status).toBe(400);
    expect(e.issues[0]).toMatchObject({ code: "invalid_encoding", line: 3 });
  });

  it("refuse un fichier vide ou fait d'espaces", () => {
    expect(rejected(() => decodeImportFile(bytes(" \r\n "))).issues[0]!.code).toBe("empty_file");
  });

  it("détecte surlongues, substituts et séquences tronquées comme TextDecoder", () => {
    for (const raw of [
      [0xc0, 0x80],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xe2, 0x82],
    ]) {
      expect(firstInvalidUtf8(Uint8Array.from(raw))).toBe(0);
    }
    expect(firstInvalidUtf8(bytes("é€😀"))).toBe(-1);
  });
});

describe("parseCsv : RFC 4180 strict", () => {
  const csv = (text: string) => parseCsv(text, limits);

  it("lit « , » ou « ; » selon l'en-tête, de façon déterministe", () => {
    expect(detectDelimiter("name;seed\nA,B;1")).toBe(";");
    expect(detectDelimiter("name,seed\nA;B,1")).toBe(",");
    expect(detectDelimiter("name\nA;B")).toBe(",");
    expect(detectDelimiter('"a;b",c\n')).toBe(",");
    expect(csv("name;seed\r\nAlpha;1\r\n").records[0]!.cells).toEqual(["Alpha", "1"]);
  });

  it("gère CRLF, LF, CR, guillemets, guillemets doublés et séparateurs dans un champ", () => {
    const doc = csv('name,seed\r\n"Alpha, la ""vraie""",1\nBravo,2\rCharlie,3');
    expect(doc.records.map((r) => r.cells)).toEqual([
      ['Alpha, la "vraie"', "1"],
      ["Bravo", "2"],
      ["Charlie", "3"],
    ]);
  });

  it("numérote les lignes PHYSIQUES, y compris après un champ sur plusieurs lignes", () => {
    const doc = csv('name,seed\n"Alpha\nsur\ntrois lignes",1\nBravo,2\n\nCharlie,3\n');
    expect(doc.header.line).toBe(1);
    expect(doc.records.map((r) => r.line)).toEqual([2, 5, 7]);
  });

  it("ignore les lignes vides ou faites de séparateurs", () => {
    expect(csv("\n\nname,seed\n,\n\nAlpha,1\n").records).toEqual([
      { line: 6, cells: ["Alpha", "1"] },
    ]);
  });

  it("signale un guillemet jamais fermé à sa ligne de départ", () => {
    const e = rejected(() => csv('name,seed\nAlpha,1\n"Bravo,2\nCharlie,3\n'));
    expect(e.issues[0]).toMatchObject({ code: "unclosed_quote", line: 3 });
  });

  it("refuse un guillemet dans un champ sans guillemets ou après le guillemet fermant", () => {
    expect(rejected(() => csv('name\nAl"pha\n')).issues[0]).toMatchObject({
      code: "invalid_quote",
      line: 2,
    });
    expect(rejected(() => csv('name\n"Alpha"x\n')).issues[0]!.code).toBe("invalid_quote");
  });

  it("refuse trop de lignes et trop de colonnes (400, avec la limite)", () => {
    const small = { maxRows: 2, maxColumns: 3 };
    expect(rejected(() => parseCsv("name\na\nb\nc\n", small)).issues[0]).toMatchObject({
      code: "too_many_rows",
      line: 4,
    });
    expect(rejected(() => parseCsv("a,b,c,d\n", small)).issues[0]!.code).toBe("too_many_columns");
  });

  it("refuse un fichier sans en-tête", () => {
    expect(rejected(() => csv("\n,\n")).issues[0]!.code).toBe("missing_header");
  });
});

describe("normalizeText : valeurs de texte", () => {
  const rules = { maxLength: 10, formulaWarning: true };

  it("normalise en NFC et retire les espaces autour", () => {
    expect(normalizeText("  E\u0301quipe ", rules, {})).toEqual({
      ok: true,
      value: "Équipe",
      warnings: [],
    });
    expect(normalizeText("   ", rules, {})).toEqual({ ok: true, value: null, warnings: [] });
  });

  it.each([
    ["contrôle", "A\u0007B"],
    ["tabulation", "A\tB"],
    ["retour à la ligne", "A\nB"],
    ["largeur nulle", "A\u200bB"],
    ["direction du texte", "A\u202eB"],
    ["BOM interne", "A\ufeffB"],
  ])("refuse un caractère %s", (_label, value) => {
    const out = normalizeText(value, rules, { line: 3, column: "name" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issue).toMatchObject({ code: "invalid_character", line: 3 });
  });

  it("refuse une valeur trop longue (en caractères, pas en octets)", () => {
    expect(normalizeText("ééééééééé", rules, {}).ok).toBe(true);
    const out = normalizeText("12345678901", rules, {});
    expect(out.ok ? null : out.issue.code).toBe("cell_too_long");
  });

  it.each(["=SOMME(A1)", "+33", "-1", "@cmd"])(
    "garde %s comme du texte avec l'avertissement formula_like",
    (value) => {
      const out = normalizeText(value, rules, {});
      expect(out).toMatchObject({ ok: true, value });
      if (out.ok) expect(out.warnings[0]!.code).toBe("formula_like");
    },
  );

  it("garde le HTML comme du texte brut", () => {
    expect(normalizeText("<b>x</b>", rules, {})).toMatchObject({ ok: true, value: "<b>x</b>" });
  });

  it("tronque la valeur recopiée à 40 caractères et rend visibles les invisibles", () => {
    expect([...issueValue("x".repeat(100))]).toHaveLength(40);
    expect(issueValue("a\u200bb")).toBe("a\\u200bb");
  });
});

describe("parseJsonDocument : JSON strict", () => {
  const json = (text: string) => parseJsonDocument(text, limits);

  it("accepte un document valide", () => {
    expect(json('{"a":[1,{"b":"c"}]}')).toEqual({ a: [1, { b: "c" }] });
  });

  it("donne la ligne d'une erreur de syntaxe, jamais un extrait du fichier", () => {
    const e = rejected(() => json('{\n"a": 1,\n"b": secret\n}'));
    expect(e.issues[0]).toMatchObject({ code: "invalid_json", line: 3 });
    expect(e.issues[0]!.message).not.toContain("secret");
  });

  it.each(["__proto__", "constructor", "prototype"])("refuse la clé %s", (key) => {
    const e = rejected(() => json(`{"participants":[{"name":"A","${key}":{"x":1}}]}`));
    expect(e.issues[0]).toMatchObject({ code: "forbidden_key", path: `participants[0].${key}` });
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("refuse une profondeur excessive sans déborder la pile", () => {
    const deep = `${"[".repeat(5000)}${"]".repeat(5000)}`;
    expect(rejected(() => json(deep)).issues[0]!.code).toBe("too_deep");
  });

  it("refuse trop de clés", () => {
    const many = `{${Array.from({ length: 30 }, (_, i) => `"k${i}":1`).join(",")}}`;
    const e = rejected(() => parseJsonDocument(many, { maxJsonDepth: 6, maxJsonKeys: 10 }));
    expect(e.issues[0]!.code).toBe("too_many_keys");
  });

  it("refuse les nombres non sûrs avec leur chemin exact", () => {
    const e = rejected(() => json('{"participants":[{"seed":9007199254740993},{"seed":1e400}]}'));
    expect(e.issues.map((i) => [i.code, i.path])).toEqual([
      ["unsafe_number", "participants[0].seed"],
      ["unsafe_number", "participants[1].seed"],
    ]);
  });

  it("écrit des chemins lisibles", () => {
    expect(jsonPath(["participants", 12, "seed"])).toBe("participants[12].seed");
    expect(jsonPath(["a b"])).toBe('["a b"]');
  });
});
