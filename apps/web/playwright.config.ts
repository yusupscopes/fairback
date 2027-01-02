import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "./e2e/values";

/** The browser test. `pnpm test:e2e` builds the dashboard first. */
export default defineConfig({
  testDir: "./e2e",
  outputDir: "../../test-results",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL: WEB_URL, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: {
    command: "node --import tsx e2e/start.ts",
    cwd: import.meta.dirname,
    url: `${WEB_URL}/sign-in`,
    timeout: 90_000,
    // Never a server that someone else started, because that one could have real data.
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
  },
});
