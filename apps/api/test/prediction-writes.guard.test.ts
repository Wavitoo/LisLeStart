/**
 * Garde-fou structurel (#54) : aucune écriture dans `Prediction` ne doit contourner la règle de
 * verrouillage. Le test lit le code de l'API (`src/`, tests exclus) et y cherche tout appel
 * Prisma d'écriture sur `prediction` (`create`, `update`, `upsert`, `delete`…, accès par
 * crochets compris) et tout SQL brut `INSERT`/`UPDATE`/`DELETE` sur `"Prediction"`.
 *
 * Seuls deux appels sont permis, comptés exactement :
 * - l'upsert du dépôt des pronostics, appelé par `MatchPredictionsService.save` dans la
 *   transaction qui relit le match sous verrou et applique `getPredictionLock` ;
 * - la mise à jour des POINTS par le recalcul (`setPredictionPoints`), qui ne touche ni au
 *   vainqueur ni au score.
 * Un nouvel appel, même dans un de ces fichiers, fait échouer le test : il faut alors le faire
 * passer par `MatchPredictionsService` (ou justifier l'ajout ici en revue).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "src");

const OPS =
  "create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany";
const PATTERNS = [
  // db.prediction.upsert(…), tx.prediction?.update(…), this.prisma.prediction .delete(…)
  new RegExp(String.raw`\bprediction\s*\??\.\s*(${OPS})\b`, "g"),
  // db["prediction"].create(…)
  new RegExp(String.raw`\[\s*["'\`]prediction["'\`]\s*\]\s*\??\.\s*(${OPS})\b`, "g"),
  // SQL brut : INSERT INTO "Prediction", UPDATE "Prediction", DELETE FROM "Prediction"
  /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"Prediction"/gi,
];

/** Appels permis : fichier (relatif à src, séparateur /) → opération → nombre exact. */
const ALLOWED: Record<string, Record<string, number>> = {
  "predictions/match-predictions.repository.ts": { upsert: 1 },
  "matches/matches.repository.ts": { updateMany: 1 },
};

export interface SourceFile {
  path: string;
  source: string;
}

/** Écritures trouvées, par fichier et par opération. */
export function findPredictionWrites(files: SourceFile[]): Record<string, Record<string, number>> {
  const found: Record<string, Record<string, number>> = {};
  for (const { path, source } of files) {
    PATTERNS.forEach((pattern, index) => {
      for (const match of source.matchAll(pattern)) {
        // SQL brut : « SQL UPDATE », « SQL INSERT INTO »… ; Prisma : le nom de la méthode
        const op =
          index === PATTERNS.length - 1
            ? `SQL ${match[1]!.replace(/\s+/g, " ").toUpperCase()}`
            : match[1]!;
        (found[path] ??= {})[op] = (found[path]?.[op] ?? 0) + 1;
      }
    });
  }
  return found;
}

/** Écarts à la liste permise : toute opération en plus (ou en moins) est signalée. */
export function violations(found: Record<string, Record<string, number>>): string[] {
  const out: string[] = [];
  for (const path of new Set([...Object.keys(found), ...Object.keys(ALLOWED)])) {
    const ops = new Set([...Object.keys(found[path] ?? {}), ...Object.keys(ALLOWED[path] ?? {})]);
    for (const op of ops) {
      const actual = found[path]?.[op] ?? 0;
      const allowed = ALLOWED[path]?.[op] ?? 0;
      if (actual !== allowed) {
        out.push(`${path} : ${op} sur Prediction ×${actual} (permis : ×${allowed})`);
      }
    }
  }
  return out.sort();
}

function sourceFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!entry.name.endsWith(".ts") || /\.(test|spec)\.ts$/.test(entry.name)) return [];
    return [{ path: relative(SRC, full).split(sep).join("/"), source: readFileSync(full, "utf8") }];
  });
}

describe("garde-fou : écritures dans Prediction", () => {
  it("le code de l'API n'écrit dans Prediction que par les deux chemins permis", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(20); // le parcours a bien trouvé le code
    expect(violations(findPredictionWrites(files))).toEqual([]);
  });

  it.each([
    ["un update hors du service", "await this.prisma.prediction.update({ where, data });"],
    ["un delete avec ?.", "await tx.prediction?.delete({ where });"],
    ["un create par crochets", 'await db["prediction"].create({ data });'],
    ["un createMany sur deux lignes", "await db.prediction\n  .createMany({ data });"],
    ["du SQL brut", 'await db.$executeRaw`UPDATE "Prediction" SET winner = ${w}`;'],
    ["une insertion brute", "await db.$executeRawUnsafe('insert into \"Prediction\" values (1)');"],
  ])("détecte %s dans un autre fichier", (_, source) => {
    const found = findPredictionWrites([{ path: "tournaments/raccourci.ts", source }]);
    const real = findPredictionWrites(sourceFiles(SRC));
    expect(violations({ ...real, ...found })).toHaveLength(1);
    expect(violations({ ...real, ...found })[0]).toMatch(/^tournaments\/raccourci\.ts : /);
  });

  it("détecte un second appel dans un fichier permis", () => {
    const real = findPredictionWrites(sourceFiles(SRC));
    const path = "predictions/match-predictions.repository.ts";
    const extra = findPredictionWrites([
      { path, source: "db.prediction.upsert(a); db.prediction.update(b);" },
    ]);
    expect(violations({ ...real, ...extra })).toEqual([
      `${path} : update sur Prediction ×1 (permis : ×0)`,
    ]);
  });

  it("ignore les lectures et les noms voisins", () => {
    const found = findPredictionWrites([
      {
        path: "x.ts",
        source:
          "db.prediction.findMany(); db.prediction.aggregate(); db.prediction.groupBy(); " +
          "predictionUpdate(); PredictionLock.update; this.predictions.update(); " +
          'SELECT id FROM "Prediction"',
      },
    ]);
    expect(found).toEqual({});
  });
});
