#!/usr/bin/env node
/**
 * Package the Plexus desktop app with Tauri.
 *
 * Steps:
 *   1. Build the workspace (`npm run build`) unless `--skip-build`.
 *   2. Stage the Next.js standalone runtime into
 *      `apps/desktop/src-tauri/resources/plexus` and the Node 20.19.6 sidecar
 *      into `apps/desktop/src-tauri/binaries/node-<target-triple>`.
 *   3. On macOS, stage Sparkle.framework, generate the Sparkle Info.plist and
 *      validate the Tauri config contract + versions.
 *   4. Run `tauri build --target <triple>` with explicit bundle targets.
 *   5. Rename Tauri's outputs into `apps/desktop/release/` using the stable
 *      `Plexus-<version>-...` release asset names (macOS `.app` is zipped with
 *      `ditto`).
 *
 * Usage:
 *   node apps/desktop/scripts/package.mjs [--skip-build] [--mac|--win|--linux] [--arm64|--x64] [--dir] [-- <tauri args>]
 *
 * Examples:
 *   npm run dist:desktop                          # current platform/arch
 *   npm run dist:desktop -- --mac --arm64         # macOS arm64 (dmg + zip)
 *   npm run dist:desktop -- --mac --x64           # macOS x64 (dmg + zip)
 *   npm run dist:desktop -- --win --x64           # Windows x64 (NSIS setup.exe)
 *   npm run dist:desktop -- --linux --x64         # Linux x64 (AppImage + deb)
 *   npm run dist:desktop -- --mac --arm64 --dir   # unpacked Plexus.app for smoke tests
 *
 * Tauri builds installers on the target platform only, so each platform runs on
 * its own runner in the release matrix. Nothing is published from here.
 */
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(appDir, "../..");
const rawArgs = process.argv.slice(2);

const USAGE = `Usage: node apps/desktop/scripts/package.mjs [options] [-- <tauri build args>]

Build the standalone runtime, stage the Node 20.19.6 sidecar, run the Tauri
CLI, and collect renamed artifacts into apps/desktop/release.

Options:
  --mac, -m             Target macOS (default: current host)
  --win, -w             Target Windows
  --linux, -l           Target Linux
  --arm64               Target arm64 (macOS only)
  --x64                 Target x64
  --dir                 Build only an unpacked app/binary for local smoke tests
  --skip-build          Skip "npm run build" and reuse existing build outputs
  --help, -h            Show this help
  -- <args...>          Forward arguments to the Tauri CLI

Environment:
  Tauri signing variables (APPLE_CERTIFICATE, APPLE_SIGNING_IDENTITY,
  APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID or APPLE_API_*, TAURI_SIGNING_*) are
  passed through; Electron CSC_*/WIN_CSC_* variables are ignored.
  macOS builds also need Sparkle signing: SPARKLE_PRIVATE_KEY (the EdDSA seed
  exported from Sparkle's generate_keys) or SPARKLE_PUBLIC_ED_KEY for a build
  without update publishing. SPARKLE_FEED_BASE_URL overrides the feed host.`;

function log(message) {
  console.log(`[desktop] ${message}`);
}

function fail(message) {
  console.error(`[desktop] ${message}`);
  process.exit(1);
}

function runNpm(script) {
  log(`building workspace (npm run ${script})...`);
  const buildEnv = { ...process.env };
  Reflect.deleteProperty(buildEnv, "SPARKLE_PRIVATE_KEY");
  const result = spawnSync("npm", ["run", script], {
    cwd: repoRoot,
    stdio: "inherit",
    env: buildEnv,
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
    "artifacts.js",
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

  const { parseDesktopArgs, selectPackageTarget } = await import("../dist/targets.js");
  const { ensureNodeSidecar } = await import("../dist/node.js");
  const { stageDesktopRuntime, DEFAULT_STAGE_DIR } = await import("../dist/staging.js");
  const { collectReleaseArtifacts, describeCollectedArtifact } = await import(
    "../dist/artifacts.js"
  );
  const {
    buildTauriBuildArgs,
    describeTauriSigningEnvironment,
    readDesktopPackageVersion,
    readTauriConfig,
    resolveBuildVersion,
    resolveReleaseDir,
    resolveTauriCliPath,
    resolveTauriTargetReleaseDir,
    sanitizeTauriEnvironment,
    validateTargetTauriConfig,
    validateTauriConfig,
  } = await import("../dist/packaging.js");

  const parsed = parseDesktopArgs(rawArgs);
  if (parsed.help) {
    console.log(USAGE);
    return;
  }

  const target = selectPackageTarget(parsed, {
    hostPlatform: process.platform,
    hostArch: process.arch,
  });
  const desktopVersion = readDesktopPackageVersion(appDir);
  const config = readTauriConfig(appDir);
  validateTauriConfig(config);
  validateTargetTauriConfig(config, target);
  const version = resolveBuildVersion(config, desktopVersion);

  log(`target: ${target.platform}/${target.arch} (${target.triple})`);
  log(
    `version: ${version}; product: ${config.productName}; binary: ${config.mainBinaryName}${parsed.dir ? " (unpacked --dir build)" : ""}`,
  );

  const stageDir = path.join(appDir, DEFAULT_STAGE_DIR);
  const releaseDir = resolveReleaseDir(appDir);
  const targetReleaseDir = resolveTauriTargetReleaseDir(appDir, target);

  // Start from a clean output directory so stale artifacts from an earlier
  // build can never mix with the artifacts uploaded for this release.
  rmSync(releaseDir, { recursive: true, force: true });

  stageDesktopRuntime({ repoRoot, appDir, stageDir, log });
  await ensureNodeSidecar({ appDir, target, log });

  if (target.platform === "mac") {
    const { ensureSparkleFramework, prepareSparkleInfoPlist } = await import("../dist/sparkle.js");
    const sparkleInfo = prepareSparkleInfoPlist({ appDir, arch: target.arch });
    log(`Sparkle feed: ${sparkleInfo.feedUrl}`);
    const sparkle = await ensureSparkleFramework({ appDir, log });
    log(`Sparkle tools: ${path.relative(repoRoot, sparkle.toolsDir)}`);
  }

  for (const line of describeTauriSigningEnvironment(process.env, config)) {
    log(line);
  }

  const buildArgs = buildTauriBuildArgs({
    target,
    config,
    unpacked: parsed.dir,
    // Avoid interactive prompts on CI runners and non-TTY shells.
    ci: Boolean(process.env.CI) || process.stdout.isTTY !== true,
    passthrough: parsed.passthrough,
  });
  const tauriCli = resolveTauriCliPath(appDir);
  log(`running tauri ${buildArgs.join(" ")}`);
  const buildEnv = sanitizeTauriEnvironment(process.env);
  // The private key is only needed to render Info.plist; Tauri and its child
  // processes (Node sidecar staging, WebView assets) do not need it.
  Reflect.deleteProperty(buildEnv, "SPARKLE_PRIVATE_KEY");
  const result = spawnSync(process.execPath, [tauriCli, ...buildArgs], {
    cwd: appDir,
    stdio: "inherit",
    env: buildEnv,
  });
  if (result.error) fail(`could not run the Tauri CLI: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);

  const artifacts = collectReleaseArtifacts({
    target,
    version,
    targetReleaseDir,
    releaseDir,
    productName: config.productName,
    binaryName: config.mainBinaryName,
    unpacked: parsed.dir,
    log,
  });

  log(`artifacts in ${path.relative(repoRoot, releaseDir)}:`);
  for (const artifact of artifacts) {
    log(`  ${describeCollectedArtifact(artifact)}`);
    if (artifact.directory) {
      log(`    at ${path.relative(repoRoot, artifact.path)}`);
    }
  }
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
