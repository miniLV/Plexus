import { defineConfig } from "@playwright/test";

/**
 * Browser-level Skills update flow and Electron desktop smoke tests.
 *
 * These run against production build artifacts (`npm run build`) and are kept
 * out of `npm run verify` so release/publish workflows do not need Chromium,
 * Xvfb, or a display. Run them with `npm run test:e2e` (or `npm run test:all`).
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // The Electron smoke test starts a real dashboard server on an isolated port;
  // run projects serially so ports/processes never overlap.
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "web",
      testMatch: /web\/.*\.spec\.ts/,
      use: {
        browserName: "chromium",
        locale: "en-US",
      },
    },
    {
      name: "desktop",
      testMatch: /desktop\/.*\.spec\.ts/,
    },
  ],
});
