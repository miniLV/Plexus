#!/usr/bin/env node
/**
 * Stage the Plexus desktop runtime and Node sidecar without building a Tauri
 * bundle.
 *
 * Steps:
 *   1. Build the workspace (`npm run build`) unless `--skip-build`.
 *   2. Stage the Next.js standalone dashboard into
 *      `apps/desktop/src-tauri/resources/plexus` (overlay static/public, prune
 *      sharp/@img).
 *   3. Download/cache Node 20.19.6 and stage the sidecar at
 *      `apps/desktop/src-tauri/binaries/node-<target-triple>`.
 *   4. On macOS, download/cache Sparkle.framework and its signing tools.
 *
 * Usage:
 *   node apps/desktop/scripts/stage.mjs [--skip-build] [--mac|--win|--linux] [--arm64|--x64]
 *
 * Examples:
 *   npm run stage -w plexus-agent-config-desktop          # host target
 *   npm run stage -w plexus-agent-config-desktop -- --mac --arm64
 *   npm run stage -w plexus-agent-config-desktop -- --win --x64
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(appDir, "../..");
const rawArgs = process.argv.slice(2);

const USAGE = `Usage: node apps/desktop/scripts/stage.mjs [options]

Stage the desktop runtime (Next standalone + static/public) and the pinned
Node 20.19.6 sidecar for a Tauri target.

Options:
  --mac, -m             Target macOS (default: current host)
  --win, -w             Target Windows
  --linux, -l           Target Linux
  --arm64               Target arm64 (macOS only)
  --x64                 Target x64
  --skip-build          Skip "npm run build" and reuse existing build outputs
  --help, -h            Show this help

Staging is cross-platform: "--win --x64" on macOS prepares Windows sidecar
files, but the Tauri build itself must run on the target platform.`;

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
  const required = ["targets.js", "node.js", "staging.js", "sparkle.js", "fs-utils.js"];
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

  const { parseDesktopArgs, selectStageTarget } = await import("../dist/targets.js");
  const { ensureNodeSidecar } = await import("../dist/node.js");
  const { stageDesktopRuntime, DEFAULT_STAGE_DIR } = await import("../dist/staging.js");

  const parsed = parseDesktopArgs(rawArgs);
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.dir) {
    fail('--dir only applies to "npm run dist"; staging always produces the runtime and sidecar.');
  }

  const target = selectStageTarget(parsed, {
    hostPlatform: process.platform,
    hostArch: process.arch,
  });
  log(`target: ${target.platform}/${target.arch} (${target.triple})`);

  const stageDir = path.join(appDir, DEFAULT_STAGE_DIR);
  const runtime = stageDesktopRuntime({ repoRoot, appDir, stageDir, log });
  const node = await ensureNodeSidecar({ appDir, target, log });
  if (target.platform === "mac") {
    const { ensureSparkleFramework } = await import("../dist/sparkle.js");
    await ensureSparkleFramework({ appDir, log });
  }

  log(`runtime: ${path.relative(repoRoot, runtime.stageDir)} (${runtime.files} files)`);
  log(`node sidecar: ${path.relative(repoRoot, node.binaryPath)}`);
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
