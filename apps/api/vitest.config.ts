import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // SWC émet les métadonnées de décorateurs dont Nest a besoin (injection, validation des DTO)
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Les tests PostgreSQL partagent une base (flux de pronostics global) : fichiers en série
    fileParallelism: false,
    // Les scénarios PostgreSQL de bout en bout dépassent 5 s sous instrumentation de couverture
    testTimeout: 30_000,
  },
});
