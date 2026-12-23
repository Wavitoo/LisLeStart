import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = 3200;
const ROOT_ENV = join(__dirname, "../../.env");
// ADMIN_EMAIL / ADMIN_PASSWORD de l'administrateur initial ; ne remplace pas les variables déjà définies
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

const API_URL = process.env.E2E_API_URL ?? "http://localhost:4000";

/**
 * Tests de bout en bout contre la VRAIE API (API_MOCK=false) : `pnpm --filter @lislestart/web test:e2e:api`.
 * Prérequis : base + Redis (`docker compose up -d db redis`) et l'API lancée sur E2E_API_URL
 * (`pnpm --filter @lislestart/api dev`). Les tests créent leurs propres tournois et des comptes
 * fictifs `e2e-joueur*@example.test` ; les sessions sont gardées dans e2e-api/.auth (non versionné)
 * pour rester sous la limite de 5 connexions par minute de l'API.
 * shortcut: pas lancé en CI (pas de Postgres en CI), à brancher le jour où la CI a une base.
 */
export default defineConfig({
  testDir: "./e2e-api",
  globalSetup: "./e2e-api/global-setup.ts",
  // Un test peut attendre une minute la levée d'une limite de débit de l'API
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // Un seul worker : les tests écrivent dans la même base et partagent les comptes de test
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: "fr-FR",
    timezoneId: "Europe/Paris",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `next dev --port ${PORT}`,
    url: `http://localhost:${PORT}/connexion`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { API_MOCK: "false", NEXT_DIST_DIR: ".next/e2e-api", API_URL },
  },
});
