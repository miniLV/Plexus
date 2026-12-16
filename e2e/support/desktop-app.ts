import { createRequire } from "node:module";
import path from "node:path";
import { type ElectronApplication, _electron as electron } from "playwright";
import {
  DESKTOP_BUILD_ARTIFACTS,
  assertBuildArtifacts,
  repoRootFromSupport,
} from "./build-guard.js";
import { type TempHome, buildIsolatedEnv, createTempHome } from "./env.js";
import {
  allocateFreePort,
  delay,
  killPortOwners,
  killProcessTree,
  waitForPortClosed,
} from "./processes.js";

const require = createRequire(import.meta.url);

export function resolveElectronBinary(): string {
  const binary = require("electron") as unknown;
  if (typeof binary !== "string" || !binary) {
    throw new Error("Could not resolve the Electron binary from the electron package.");
  }
  return binary;
}

/**
 * Chromium sandbox/GPU flags for test launches.
 *
 * Sandboxed/headless hosts (the local DSH sandbox, Linux CI containers under
 * Xvfb) abort Electron startup with "sandbox initialization failed" / "GPU
 * process isn't usable" unless these flags are passed. They affect only the E2E
 * launch; override with `PLEXUS_E2E_ELECTRON_FLAGS` to exercise another set.
 */
export function resolveElectronLaunchFlags(): string[] {
  const override = process.env.PLEXUS_E2E_ELECTRON_FLAGS?.trim();
  if (override) return override.split(/\s+/).filter(Boolean);
  return ["--no-sandbox", "--disable-gpu"];
}

export interface DesktopAppHandle {
  app: ElectronApplication;
  port: number;
  home: TempHome;
  isClosed(): boolean;
  waitForWindow(timeoutMs?: number): Promise<import("playwright").Page>;
  quitAndWaitForClose(timeoutMs?: number): Promise<void>;
  /** True when the quit path released the port before any safety-net kill. */
  didOwnedServerStopGracefully(): boolean | undefined;
  cleanup(): Promise<void>;
}

export interface LaunchDesktopOptions {
  /** Reserved for tests that need to force a specific (still non-7777) port. */
  port?: number;
  extraEnv?: Record<string, string | undefined>;
}

/**
 * Launch the Electron shell against the production-built CLI + web dashboard
 * with an isolated HOME and a fresh loopback port. The returned handle owns
 * teardown: `quitAndWaitForClose()` drives the app's normal quit path, and
 * `cleanup()` is an idempotent safety net for `finally` / `afterAll`.
 */
export async function launchDesktopApp(
  options: LaunchDesktopOptions = {},
): Promise<DesktopAppHandle> {
  const repoRoot = repoRootFromSupport();
  assertBuildArtifacts(repoRoot, DESKTOP_BUILD_ARTIFACTS);
  const home = await createTempHome("desktop");
  const port = options.port ?? (await allocateFreePort());
  const env = buildIsolatedEnv(home.dir, {
    PLEXUS_PORT: String(port),
    PLEXUS_CLI_BIN: path.join(repoRoot, "packages", "cli", "dist", "bin.js"),
    PLEXUS_WEB_DIR: path.join(repoRoot, "apps", "web"),
    ...options.extraEnv,
  });

  let app: ElectronApplication;
  try {
    app = await electron.launch({
      executablePath: resolveElectronBinary(),
      args: [
        path.join(repoRoot, "apps", "desktop"),
        ...resolveElectronLaunchFlags(),
        "--port",
        String(port),
      ],
      cwd: path.join(repoRoot, "apps", "desktop"),
      env,
      timeout: 60_000,
    });
  } catch (error) {
    await home.cleanup();
    throw error;
  }

  let closed = false;
  app.on("close", () => {
    closed = true;
  });

  let serverStopped = false;
  let stoppedByApp: boolean | undefined;
  async function stopOwnedServer(recordAsGraceful = false): Promise<void> {
    if (serverStopped) return;
    serverStopped = true;
    if (await waitForPortClosed(port, 10_000)) {
      if (recordAsGraceful) stoppedByApp = true;
      return;
    }
    if (recordAsGraceful) stoppedByApp = false;
    // Safety net: the app was supposed to stop its own server on quit. If it
    // crashed earlier, stop the leaked listener so the next run is clean.
    killPortOwners(port);
    await waitForPortClosed(port, 5000);
  }

  async function waitForWindow(timeoutMs = 60_000) {
    return app.firstWindow({ timeout: timeoutMs });
  }

  async function quitAndWaitForClose(timeoutMs = 20_000): Promise<void> {
    if (closed || app.process().exitCode !== null) {
      closed = true;
      await stopOwnedServer(true);
      return;
    }
    const closePromise = new Promise<void>((resolve) => {
      app.once("close", () => resolve());
    });
    await app
      .evaluate(({ app: electronApp }) => {
        electronApp.quit();
      })
      .catch(() => undefined);
    const outcome = await Promise.race([
      closePromise.then(() => "closed" as const),
      delay(timeoutMs).then(() => "timeout" as const),
    ]);
    if (outcome === "timeout") {
      // Fall back to Playwright's forced shutdown; the quit path did not finish.
      await app.close().catch(() => undefined);
      await Promise.race([closePromise, delay(5000)]);
    }
    closed = closed || app.process().exitCode !== null;
    await stopOwnedServer(true);
  }

  async function cleanup(): Promise<void> {
    if (!closed && app.process().exitCode === null) {
      try {
        await Promise.race([app.close(), delay(10_000)]);
      } catch {
        // Best effort; kill the process below if Playwright could not close it.
      }
      closed = closed || app.process().exitCode !== null;
      if (!closed) {
        const pid = app.process().pid;
        if (pid) killProcessTree(pid, "SIGKILL");
        await delay(500);
        closed = app.process().exitCode !== null;
      }
    }
    await stopOwnedServer();
    await home.cleanup();
  }

  return {
    app,
    port,
    home,
    isClosed: () => closed || app.process().exitCode !== null,
    waitForWindow,
    quitAndWaitForClose,
    didOwnedServerStopGracefully: () => stoppedByApp,
    cleanup,
  };
}
