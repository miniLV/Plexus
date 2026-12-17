#!/usr/bin/env node
/**
 * Local launcher for the Plexus desktop shell.
 *
 * `npm run dev:desktop` / `npm run start:desktop` use this script so that:
 *   1. Electron is launched without an inherited ELECTRON_RUN_AS_NODE flag
 *      (some Electron-based terminals export it globally, which would make
 *      Electron behave like plain Node);
 *   2. the workspace CLI is built on demand so the shell can reuse
 *      `plexus start` as its dashboard server.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(appDir, "../..");
const args = process.argv.slice(2);

function runNpm(script) {
  const result = spawnSync("npm", ["run", script], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
    // npm is a .cmd shim on Windows; spawning it needs a shell there.
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function ensureWorkspaceServerBuilt() {
  const rootManifest = path.join(repoRoot, "package.json");
  if (!existsSync(rootManifest)) return;
  try {
    const manifest = JSON.parse(readFileSync(rootManifest, "utf8"));
    if (manifest.name !== "plexus-agent-config-monorepo") return;
  } catch {
    return;
  }

  const coreDist = path.join(repoRoot, "packages/core/dist/index.js");
  const cliDist = path.join(repoRoot, "packages/cli/dist/bin.js");
  if (!existsSync(coreDist)) {
    console.log("[plexus] building core package for the dashboard server...");
    runNpm("build:core");
  }
  if (!existsSync(cliDist)) {
    console.log("[plexus] building CLI package for the dashboard server...");
    runNpm("build:cli");
  }
}

ensureWorkspaceServerBuilt();

let electronPath;
try {
  electronPath = createRequire(import.meta.url)("electron");
} catch (error) {
  console.error("[plexus] Electron is not installed. Run npm install at the repo root.", error);
  process.exit(1);
}

// The desktop shell must start as Electron, not as Node. The server child it
// spawns sets ELECTRON_RUN_AS_NODE explicitly in its own environment.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE"),
);

const child = spawn(electronPath, [appDir, ...args], {
  cwd: appDir,
  env,
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
    }
  });
}

child.on("error", (error) => {
  console.error("[plexus] failed to launch Electron:", error);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    try {
      process.kill(process.pid, signal);
    } catch {
      process.exit(1);
    }
    return;
  }
  process.exit(code ?? 0);
});
