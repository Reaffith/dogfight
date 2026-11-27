import { defineConfig, devices } from "@playwright/test";

/**
 * Lab 7, M2: end-to-end tests in real browsers against the real server serving the real build.
 * `webServer` builds the client and starts the server; each test opens its own browser contexts.
 *
 *   npx playwright install --with-deps chromium   (once)
 *   npm run e2e
 */
const PORT = 8095;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run build && node server/src/main.ts",
    url: `http://127.0.0.1:${PORT}/health`,
    env: { PORT: String(PORT), HOST: "127.0.0.1", LOG_LEVEL: "warn", LOG_DIR: "/tmp/dogfight-e2e" },
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
  },
});
