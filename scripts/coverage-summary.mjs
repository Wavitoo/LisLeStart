#!/usr/bin/env node
/**
 * Tableau Markdown de la couverture de chaque paquet, lu dans <paquet>/coverage/coverage-summary.json
 * (`pnpm coverage`). Affiché dans le terminal ; en CI, ajouté au résumé du run ($GITHUB_STEP_SUMMARY).
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGES = [
  ["Web", "apps/web"],
  ["API (back)", "apps/api"],
  ["Mobile", "apps/mobile"],
  ["Moteur", "packages/engine"],
  ["Types partagés", "packages/shared"],
  ["Simulateur", "apps/simulator"],
];
const METRICS = ["lines", "statements", "branches", "functions"];

const root = new URL("..", import.meta.url).pathname;
const rows = PACKAGES.map(([label, dir]) => {
  const file = join(root, dir, "coverage", "coverage-summary.json");
  if (!existsSync(file)) return `| ${label} | ${METRICS.map(() => "–").join(" | ")} |`;
  const { total } = JSON.parse(readFileSync(file, "utf8"));
  return `| ${label} | ${METRICS.map((m) => `${total[m].pct.toFixed(1)} %`).join(" | ")} |`;
});

const table = [
  "## Couverture des tests",
  "",
  "| Paquet | Lignes | Instructions | Branches | Fonctions |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...rows,
  "",
].join("\n");

process.stdout.write(table + "\n");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table + "\n");
