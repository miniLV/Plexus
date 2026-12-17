import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  type DesktopAppHandle,
  launchDesktopApp,
  launchSecondDesktopInstance,
} from "../support/desktop-app.js";
import { isPortOpen } from "../support/processes.js";

/**
 * Electron smoke coverage for the desktop shell.
 *
 * Launches the production-built `apps/desktop` app with an isolated HOME and an
 * ephemeral loopback port (never 7777, which could reuse a developer's running
 * Plexus server), then exercises launch → dashboard routes (including the
 * tray's `/market` route with a mocked `/api/market`, and `/agents/[id]`) →
 * hide-to-tray → quit cleanup. A second test launches another Electron process
 * against the same profile to prove the single-instance lock rejects it without
 * starting a second server. Native tray/menu clicks cannot be driven from
 * Playwright; the tray menu template and route wiring are unit-tested in
 * `apps/desktop/test/tray.test.ts`.
 */

const ROUTES: Array<{ path: string; heading: RegExp }> = [
  { path: "/", heading: /^(Dashboard|仪表盘)$/ },
  { path: "/skills", heading: /^(Skills|技能)$/ },
  { path: "/market", heading: /^(Skill Market|技能市场)$/ },
  { path: "/agents/claude-code", heading: /^Claude Code$/ },
  { path: "/rules", heading: /^(Rules|规则)$/ },
  { path: "/mcp", heading: /^(MCP Servers|MCP 服务)$/ },
  { path: "/mirror", heading: /^(Mirror|镜像同步)$/ },
  { path: "/backups", heading: /^(Backups|备份)$/ },
  { path: "/debug", heading: /^(Debug|调试)$/ },
  { path: "/team", heading: /^(Team|团队)$/ },
  { path: "/settings", heading: /^(Settings|设置)$/ },
];

let handle: DesktopAppHandle | undefined;

test.afterEach(async () => {
  // Safety net: close Electron, release the port, remove the temp HOME even if
  // an assertion failed before the quit step completed.
  await handle?.cleanup();
  handle = undefined;
});

test("launches the app, renders dashboard routes, hides to tray, and quits cleanly", async () => {
  test.setTimeout(120_000);
  handle = await launchDesktopApp();
  const appHandle = handle;
  const baseUrl = `http://127.0.0.1:${appHandle.port}`;

  let page: Awaited<ReturnType<DesktopAppHandle["waitForWindow"]>> | undefined;

  await test.step("window opens on the dashboard with an isolated profile", async () => {
    expect(appHandle.port).not.toBe(7777);
    page = await appHandle.waitForWindow();
    // The first window briefly shows the loading page data URL.
    await page.waitForURL(`${baseUrl}/`, { timeout: 60_000 });
    await expect(page).toHaveTitle("Plexus Agent Config");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^(Dashboard|仪表盘)$/);
    await expect(page.locator('a[href="/skills"]').first()).toBeVisible();

    // Chromium's profile lives under the isolated Plexus config root, and the
    // shell started its own dashboard server (empty store answers locally).
    const profile = await fs.stat(path.join(appHandle.home.dir, ".config", "plexus", "desktop"));
    expect(profile.isDirectory()).toBe(true);
    const response = await fetch(`${baseUrl}/api/backups`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ snapshots: [] });

    // HTTP-level wiring check for the real `/api/skills/updates` route: with an
    // empty personal store it answers locally and never calls GitHub.
    const updatesResponse = await fetch(`${baseUrl}/api/skills/updates`);
    expect(updatesResponse.status).toBe(200);
    expect(await updatesResponse.json()).toMatchObject({ skills: [] });
  });

  await test.step("dashboard routes render in the same window", async () => {
    const activePage = page!;
    // `/market` is a tray route. Mock the GitHub-backed market API so the smoke
    // test never makes a live request, and assert the mocked result rendered.
    await activePage.route("**/api/market**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          skills: [
            {
              id: "acme-mock-skill",
              owner: "acme",
              repo: "mock-skill",
              name: "Mock Skill",
              fullName: "acme/mock-skill",
              description: "Mocked market entry for the Electron smoke test",
              homepage: null,
              stars: 42,
              language: "TypeScript",
              topics: ["agent-skills"],
              defaultBranch: "main",
              htmlUrl: "https://github.com/acme/mock-skill",
              ownerAvatar: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
              updatedAt: "2026-12-16T00:00:00.000Z",
              installed: false,
            },
          ],
          total: 1,
          page: 1,
          perPage: 30,
          totalPages: 1,
        }),
      });
    });
    for (const route of ROUTES) {
      await activePage.goto(`${baseUrl}${route.path}`, { waitUntil: "domcontentloaded" });
      await expect(activePage).toHaveURL(`${baseUrl}${route.path}`);
      await expect(activePage.getByRole("heading", { level: 1 })).toHaveText(route.heading);
      if (route.path === "/market") {
        await expect(activePage.getByText("acme/mock-skill", { exact: true })).toBeVisible();
      }
      if (route.path === "/agents/claude-code") {
        await expect(activePage.getByText("MCP File", { exact: true })).toBeVisible();
      }
    }
    // Return to the dashboard before exercising window lifecycle.
    await activePage.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    await expect(activePage.getByRole("heading", { level: 1 })).toHaveText(/^(Dashboard|仪表盘)$/);
  });

  await test.step("closing the window hides it to the tray without quitting", async () => {
    const before = await appHandle.app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows();
      const win = windows[0];
      return {
        count: windows.length,
        visible: win?.isVisible() ?? false,
        destroyed: win?.isDestroyed() ?? true,
      };
    });
    expect(before).toEqual({ count: 1, visible: true, destroyed: false });

    await appHandle.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });

    await expect
      .poll(
        async () =>
          appHandle.app.evaluate(({ BrowserWindow }) => {
            const windows = BrowserWindow.getAllWindows();
            const win = windows[0];
            return {
              count: windows.length,
              visible: win?.isVisible() ?? false,
              destroyed: win?.isDestroyed() ?? true,
            };
          }),
        { timeout: 10_000 },
      )
      .toEqual({ count: 1, visible: false, destroyed: false });

    // The app is still alive and its owned dashboard server still responds.
    expect(appHandle.isClosed()).toBe(false);
    expect((await fetch(`${baseUrl}/api/backups`)).status).toBe(200);
  });

  await test.step("activate shows the hidden window again", async () => {
    await appHandle.app.evaluate(({ app }) => {
      app.emit("activate");
    });
    await expect
      .poll(
        async () =>
          appHandle.app.evaluate(
            ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
  });

  await test.step("quitting stops the owned server and releases the port", async () => {
    await appHandle.quitAndWaitForClose(20_000);
    expect(appHandle.isClosed()).toBe(true);
    // The app's own before-quit cleanup released the port (not our fallback).
    expect(appHandle.didOwnedServerStopGracefully()).toBe(true);
    await expect.poll(async () => isPortOpen(appHandle.port), { timeout: 5000 }).toBe(false);
    await expect
      .poll(
        async () => {
          try {
            await fetch(`${baseUrl}/api/backups`);
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 5000 },
      )
      .toBe(false);
  });
});

test("a second launch exits without starting another server", async () => {
  test.setTimeout(120_000);
  handle = await launchDesktopApp();
  const first = handle;
  const baseUrl = `http://127.0.0.1:${first.port}`;
  const page = await first.waitForWindow();
  await page.waitForURL(`${baseUrl}/`, { timeout: 60_000 });

  const second = await launchSecondDesktopInstance(first);

  expect(second.exited).toBe(true);
  // The first instance is still running and serving the same server/port.
  expect(first.isClosed()).toBe(false);
  expect((await fetch(`${baseUrl}/api/backups`)).status).toBe(200);
  // The rejected second process did not start a second dashboard server.
  await expect.poll(async () => isPortOpen(second.port), { timeout: 5_000 }).toBe(false);
});
