/**
 * Analyse stricte d'un document JSON importé (#47). Pur, borné, jamais d'exception non gérée.
 *
 * - `JSON.parse` (aucune évaluation de code) ; une erreur de syntaxe donne sa LIGNE, jamais le
 *   message du moteur (il recopie un extrait du fichier).
 * - Parcours du résultat : clés `__proto__`, `constructor` et `prototype` refusées (pollution de
 *   prototype), profondeur et nombre total de clés bornés, nombres non finis ou entiers au-delà
 *   de 2^53 - 1 refusés (ils perdraient leur valeur exacte).
 * Le schéma (champs, types, version, type d'import) est vérifié ensuite par zod en mode strict.
 */
import type { ImportIssue } from "@lislestart/shared";
import { error, FileRejectedError } from "./issues";

export interface JsonLimits {
  maxJsonDepth: number;
  maxJsonKeys: number;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Chemin lisible : participants[12].seed */
export const jsonPath = (parts: readonly (string | number)[]): string =>
  parts
    .map((p, i) =>
      typeof p === "number"
        ? `[${p}]`
        : /^[A-Za-z_][A-Za-z0-9_]*$/u.test(p)
          ? i === 0
            ? p
            : `.${p}`
          : `[${JSON.stringify(p.slice(0, 40))}]`,
    )
    .join("");

function lineOfPosition(text: string, position: number): number {
  let line = 1;
  for (let i = 0; i < position && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

/**
 * Position de la première erreur de syntaxe JSON (RFC 8259) ; -1 si le texte est valide (la
 * longueur du texte : fin inattendue). Sert seulement
 * à donner une LIGNE à l'administrateur : le moteur JavaScript ne la donne pas toujours.
 * Itératif (pile explicite), borné par la taille du texte.
 */
export function jsonErrorOffset(text: string): number {
  let i = 0;
  const n = text.length;
  const ws = () => {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r"))
      i++;
  };
  const literal = (word: string) => {
    if (text.startsWith(word, i)) {
      i += word.length;
      return true;
    }
    return false;
  };
  const string = (): boolean => {
    i++; // guillemet ouvrant
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        i++;
        return true;
      }
      if (c < 0x20) return false;
      if (c === 0x5c) {
        const e = text[i + 1];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}$/u.test(text.slice(i + 2, i + 6))) return false;
          i += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2;
        else return false;
      } else i++;
    }
    return false;
  };
  const number = (): boolean => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/u.exec(text.slice(i, i + 400));
    if (!m) return false;
    i += m[0].length;
    return true;
  };
  // Pile : « o » objet (attend clé ou }), « O » objet après une valeur, idem « a »/« A »
  const stack: string[] = [];
  const value = (): boolean => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      stack.push("o");
      return true;
    }
    if (c === "[") {
      i++;
      stack.push("a");
      return true;
    }
    if (c === '"') return string();
    if (c === "t") return literal("true");
    if (c === "f") return literal("false");
    if (c === "n") return literal("null");
    return number();
  };
  if (!value()) return i;
  for (;;) {
    ws();
    const top = stack.at(-1);
    if (top === undefined) return i < n ? i : -1;
    const c = text[i];
    if (top === "o" || top === "a") {
      if ((top === "o" && c === "}") || (top === "a" && c === "]")) {
        i++;
        stack.pop();
        continue;
      }
      if (top === "o") {
        if (c !== '"' || !string()) return i;
        ws();
        if (text[i] !== ":") return i;
        i++;
      }
      stack[stack.length - 1] = top.toUpperCase();
      if (!value()) return i;
      continue;
    }
    // Après une valeur dans un objet (O) ou une liste (A)
    if (c === ",") {
      i++;
      stack[stack.length - 1] = top.toLowerCase();
      ws();
      // pas de virgule finale
      if (text[i] === "}" || text[i] === "]") return i;
      continue;
    }
    if ((top === "O" && c === "}") || (top === "A" && c === "]")) {
      i++;
      stack.pop();
      continue;
    }
    return i;
  }
}

/** Document analysé, ou erreur 400 avec les problèmes (au plus `maxIssues`). */
export function parseJsonDocument(text: string, limits: JsonLimits, maxIssues = 100): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    const offset = jsonErrorOffset(text);
    const line = offset >= 0 && offset < text.length ? lineOfPosition(text, offset) : null;
    throw new FileRejectedError(400, [
      error(
        "invalid_json",
        "JSON invalide : vérifie les virgules, les guillemets et les accolades" +
          (line === null ? " (fin du fichier inattendue)." : " à cette ligne."),
        { line },
      ),
    ]);
  }

  const issues: ImportIssue[] = [];
  let keys = 0;
  let tooDeep = false;
  let tooMany = false;
  // Parcours itératif : une profondeur hostile ne fait pas déborder la pile
  const stack: { value: unknown; path: (string | number)[]; depth: number }[] = [
    { value, path: [], depth: 0 },
  ];
  while (stack.length > 0 && issues.length < maxIssues) {
    const { value: v, path, depth } = stack.pop()!;
    if (typeof v === "number") {
      if (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))) {
        issues.push(
          error(
            "unsafe_number",
            "Nombre hors limites : utilise un entier entre -9 007 199 254 740 991 et " +
              "9 007 199 254 740 991.",
            { path: jsonPath(path) || "$" },
          ),
        );
      }
      continue;
    }
    if (typeof v !== "object" || v === null) continue;
    if (depth + 1 > limits.maxJsonDepth) {
      if (!tooDeep) {
        issues.push(
          error("too_deep", `Document trop imbriqué : ${limits.maxJsonDepth} niveaux au maximum.`, {
            path: jsonPath(path) || "$",
          }),
        );
      }
      tooDeep = true;
      continue;
    }
    const entries: [string | number, unknown][] = Array.isArray(v)
      ? v.map((item, index) => [index, item])
      : Object.keys(v).map((key) => [key, (v as Record<string, unknown>)[key]]);
    if (!Array.isArray(v)) {
      keys += entries.length;
      if (keys > limits.maxJsonKeys && !tooMany) {
        tooMany = true;
        issues.push(
          error("too_many_keys", `Trop de clés : ${limits.maxJsonKeys} au maximum.`, {
            path: jsonPath(path) || "$",
          }),
        );
        break;
      }
      for (const [key] of entries) {
        if (FORBIDDEN_KEYS.has(key as string)) {
          issues.push(
            error("forbidden_key", `Clé interdite « ${String(key)} » : retire-la du fichier.`, {
              path: jsonPath([...path, key]),
            }),
          );
        }
      }
    }
    for (let k = entries.length - 1; k >= 0; k--) {
      const [key, item] = entries[k]!;
      if (FORBIDDEN_KEYS.has(key as string)) continue;
      stack.push({ value: item, path: [...path, key], depth: depth + 1 });
    }
  }
  if (issues.length > 0) throw new FileRejectedError(400, issues);
  return value;
}
