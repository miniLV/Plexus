#!/usr/bin/env node
/**
 * Run the Plexus Tauri desktop shell in development mode.
 *
 * Steps:
 *   1. Build the workspace (`npm run build`) unless `--skip-build`, producing
 *      the Next.js standalone dashboard and compiled desktop helpers.
 *   2. Stage the standalone runtime into `src-tauri/resources/plexus` and the
 *      pinned Node 20.19.6 sidecar into `src-tauri/binaries/` (reusing the
 *      download cache under `apps/desktop/.cache/node/`).
 *   3. On macOS, download/cache Sparkle.framework so the Rust plugin links.
 *   4. Export `PLEXUS_DESKTOP_RUNTIME_DIR` and `PLEXUS_DESKTOP_NODE_BIN` so the
 *      Rust shell uses the staged runtime and bundled Node even in dev.
 *   5. Run `tauri dev` (Cargo incremental build + native window).
 *
 * Usage:
 *   node apps/desktop/scripts/dev.mjs [--skip-build] [-- <tauri dev args>]
 *
 * The dashboard served in dev is the production standalone server built in
 * step 1; rebuild (or rerun this script) after changing `apps/web`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(appDir, "../..");
const rawArgs = process.argv.slice(2);

const USAGE = `Usage: node apps/desktop/scripts/dev.mjs [options] [-- <tauri dev args>]

Stage the runtime + Node sidecar and launch the Tauri shell in development mode.

Options:
  --skip-build          Skip "npm run build" and reuse existing build outputs
  --help, -h            Show this help
  -- <args...>          Forward arguments to "tauri dev"

Environment set for the shell:
  PLEXUS_DESKTOP_RUNTIME_DIR=<apps/desktop/src-tauri/resources/plexus>
  PLEXUS_DESKTOP_NODE_BIN=<apps/desktop/src-tauri/binaries/node-<host-triple>>
  PLEXUS_PORT / PLEXUS_DESKTOP_LOG_DIR are passed through when already set.`;

function log(message) {
  console.log(`[desktop] ${message}`);
}

function fail(message) {
  console.error(`[desktop] ${message}`);
  process.exit(1);
}

function runNpm(script) {
  log(`building workspace (npm run ${script})...`);
  const result = spawnSync("npm", ["run", script], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
    // npm is a .cmd shim on Windows; spawning it needs a shell there.
    shell: process.platform === "win32",
  });
  if (result.error) fail(`could not run "npm run ${script}": ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function ensureDesktopDist() {
  const required = [
    "targets.js",
    "node.js",
    "staging.js",
    "dev.js",
    "packaging.js",
    "sparkle.js",
    "fs-utils.js",
  ];
  const missing = required.filter((file) => !existsSync(path.join(appDir, "dist", file)));
  if (missing.length > 0) {
    fail(
      `desktop build output is missing (${missing.map((file) => `apps/desktop/dist/${file}`).join(", ")}). Run without --skip-build, or run "npm run build" first.`,
    );
  }
}

async function main() {
  if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
    console.log(USAGE);
    return;
  }

  if (!rawArgs.includes("--skip-build")) {
    runNpm("build");
  }
  ensureDesktopDist();

  const { parseDesktopArgs, selectDevTarget } = await import("../dist/targets.js");
  const { ensureNodeSidecar } = await import("../dist/node.js");
  const { stageDesktopRuntime, DEFAULT_STAGE_DIR } = await import("../dist/staging.js");
  const { buildDevEnvironment, buildTauriDevArgs } = await import("../dist/dev.js");
  const { resolveTauriCliPath } = await import("../dist/packaging.js");

  const parsed = parseDesktopArgs(rawArgs);
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.dir) {
    fail('--dir only applies to "npm run dist"; use "npm run dist -- --dir" for unpacked builds.');
  }

  const target = selectDevTarget(parsed, {
    hostPlatform: process.platform,
    hostArch: process.arch,
  });
  log(`dev target: ${target.platform}/${target.arch} (${target.triple})`);

  const stageDir = path.join(appDir, DEFAULT_STAGE_DIR);
  stageDesktopRuntime({ repoRoot, appDir, stageDir, log });
  const sidecar = await ensureNodeSidecar({ appDir, target, log });
  if (target.platform === "mac") {
    const { ensureSparkleFramework } = await import("../dist/sparkle.js");
    await ensureSparkleFramework({ appDir, log });
  }

  const env = buildDevEnvironment({
    baseEnv: process.env,
    stageDir,
    nodeBinaryPath: sidecar.binaryPath,
  });

  const tauriCli = resolveTauriCliPath(appDir);
  const devArgs = buildTauriDevArgs(parsed.passthrough);
  log(`PLEXUS_DESKTOP_RUNTIME_DIR=${env.PLEXUS_DESKTOP_RUNTIME_DIR}`);
  log(`PLEXUS_DESKTOP_NODE_BIN=${env.PLEXUS_DESKTOP_NODE_BIN}`);
  log(`running tauri ${devArgs.join(" ")}`);

  const child = spawn(process.execPath, [tauriCli, ...devArgs], {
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
    fail(`failed to launch the Tauri CLI: ${error.message}`);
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
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
