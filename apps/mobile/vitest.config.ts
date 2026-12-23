import { defineConfig } from "vitest/config";

const shared = {
  // Les composants se rendent avec react-native-web dans jsdom : mêmes primitives, sans émulateur
  esbuild: { jsx: "automatic" as const },
  resolve: { alias: { "react-native": "react-native-web" } },
};

export default defineConfig({
  test: {
    projects: [
      {
        ...shared,
        test: { name: "logique", include: ["src/**/*.test.ts"], environment: "node" },
      },
      {
        ...shared,
        test: {
          name: "composants",
          include: ["src/**/*.test.tsx"],
          environment: "jsdom",
          setupFiles: ["./test/setup.ts"],
        },
      },
    ],
  },
});
