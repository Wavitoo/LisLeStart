import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Contrat web ↔ API : chaque chemin appelé par les clients HTTP du web doit exister dans un
 * contrôleur NestJS. Lu dans les sources : pas besoin de lancer l'API ni la base.
 * shortcut: compare les chemins, pas les méthodes ni les corps ; passer à l'OpenAPI (/docs-json) si un écart de méthode passe un jour.
 */

const apiSrc = fileURLToPath(new URL("../../../api/src", import.meta.url));
const webApi = fileURLToPath(new URL(".", import.meta.url));

/**
 * Routes appelées par le web mais pas encore servies par l'API, une ligne commentée par écart
 * (vide depuis #175). Le test échoue aussi sur une entrée devenue inutile.
 */
const KNOWN_GAPS = new Set<string>([]);

/** `/a/${x}/b?${q}` → `/a/:/b` ; `${baseUrl}` en tête est retiré. */
const normalize = (path: string) =>
  path
    .replace(/^\$\{baseUrl\}/, "")
    .replace(/\?.*$/, "")
    .replace(/(?<!\/)\$\{[^}]*\}$/, "") // `/predictions/me${query}` : chaîne de requête
    .replace(/\$\{[^}]*\}/g, ":")
    .replace(/:[A-Za-z]\w*/g, ":")
    .replace(/\/$/, "");

function webPaths(): Set<string> {
  const paths = new Set<string>();
  for (const file of readdirSync(webApi)) {
    if (!file.endsWith("-api.ts")) continue;
    // Sans les commentaires, qui citent aussi des chemins
    const source = readFileSync(join(webApi, file), "utf8").replace(
      /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
      "",
    );
    for (const [, path] of source.matchAll(/[`"]((?:\$\{baseUrl\})?\/[a-z][^`"\s]*)[`"]/g)) {
      paths.add(normalize(path!));
    }
  }
  return paths;
}

function apiRoutes(dir = apiSrc, routes: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) apiRoutes(full, routes);
    else if (entry.name.endsWith(".controller.ts")) {
      let prefix = "";
      const source = readFileSync(full, "utf8");
      const decorators =
        /@Controller\(\s*(?:"([^"]*)")?\s*\)|@(?:Get|Post|Put|Patch|Delete)\(\s*(?:"([^"]*)")?/g;
      // Les routes d'une classe suivent son @Controller (un fichier peut en déclarer plusieurs)
      for (const [match, controller, route] of source.matchAll(decorators)) {
        if (match.startsWith("@Controller")) prefix = controller ?? "";
        else routes.push(normalize(`/${[prefix, route].filter(Boolean).join("/")}`));
      }
    }
  }
  return routes;
}

describe("contrat web ↔ API", () => {
  const routes = apiRoutes();
  // Un paramètre de l'API (:) accepte n'importe quel segment, par exemple /connectors/:/search
  const served = (path: string) =>
    routes.some((route) => {
      const a = route.split("/");
      const b = path.split("/");
      return a.length === b.length && a.every((seg, i) => seg === b[i] || seg === ":");
    });
  const paths = webPaths();

  it("lit bien les deux côtés", () => {
    expect(routes.length).toBeGreaterThan(50);
    expect(paths).toContain("/auth/login");
  });

  it("chaque chemin appelé par le web est servi par l'API", () => {
    const missing = [...paths].filter((p) => !served(p) && !KNOWN_GAPS.has(p)).sort();
    expect(missing).toEqual([]);
  });

  it("la liste des écarts connus ne contient que des routes encore absentes", () => {
    const stale = [...KNOWN_GAPS].filter((p) => served(p) || !paths.has(p)).sort();
    expect(stale).toEqual([]);
  });
});
