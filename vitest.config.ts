import { defineConfig } from "vitest/config";

/**
 * `npm test` at the root runs the three workspaces as Vitest projects; `npm run coverage` adds V8
 * coverage of shared/ (the code both runtimes run) and fails under 85 %.
 */
export default defineConfig({
  test: {
    projects: ["shared", "client", "server"],
    coverage: {
      provider: "v8",
      include: ["shared/src/**/*.ts"],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "coverage",
      thresholds: { lines: 85, statements: 85, functions: 85, branches: 75 },
    },
  },
});
