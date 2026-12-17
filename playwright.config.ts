import { defineConfig } from "@playwright/test";

/**
 * Browser-level dashboard E2E tests (Skills updates + MCP agent overrides).
 *
 * These run against production build artifacts (`npm run build`) and are kept
 * out of `npm run verify` so release/publish workflows do not need Chromium.
 * Run them with `npm run test:e2e` (or `npm run test:all`). Desktop shell
 * coverage lives in the Tauri/Rust tests and desktop smoke scripts instead of
 * Playwright.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Web E2E starts a real dashboard server on an isolated port; keep runs
  // serial so ports/processes never overlap.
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
  ],
});
