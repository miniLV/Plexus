#!/usr/bin/env node
/**
 * Package the Plexus desktop app into a self-contained Electron build.
 *
 * Steps:
 *   1. Build the workspace (core + web + CLI + desktop) unless --skip-build.
 *   2. Stage the CLI + Next.js dashboard into `<app>/.packaging/resources/plexus`.
 *   3. Derive the electron-builder config from the signing environment.
 *   4. Run electron-builder (unsigned when no signing secrets are present).
 *
 * Usage:
 *   node apps/desktop/scripts/package.mjs [--skip-build] [electron-builder args...]
 *
 * Examples:
 *   npm run dist:desktop                          # current platform/arch, unsigned/ad-hoc
 *   npm run dist:desktop -- --mac --arm64         # macOS arm64 (dmg + zip)
 *   npm run dist:desktop -- --win --x64           # Windows x64 (NSIS installer)
 *   npm run dist:desktop -- --linux --x64         # Linux x64 (AppImage + deb)
 *   npm run dist:desktop -- --mac --dir           # unpacked app for local smoke tests
 *
 * Artifacts are written to apps/desktop/release. Nothing is published from here;
 * the release orchestrator (`.github/workflows/publish-npm.yml`) builds the
 * four-platform matrix through `.github/workflows/release-desktop.yml` and
 * attaches the verified artifacts to GitHub Releases.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(appDir, "../..");
// electron-builder copies the runtime source directory (which contains only
// `plexus/`) into the app's resources root, landing the runtime at
// `<resources>/plexus` while keeping `node_modules` out of its root filter.
const packagingDir = path.join(appDir, ".packaging");
const runtimeSourceDir = path.join(packagingDir, "resources");
const stageDir = path.join(runtimeSourceDir, "plexus");
const configPath = path.join(packagingDir, "electron-builder.json");
const releaseDir = path.join(appDir, "release");
const ARTIFACT_EXTENSIONS = new Set([".dmg", ".zip", ".exe", ".AppImage", ".deb"]);

const rawArgs = process.argv.slice(2);
const skipBuild = rawArgs.includes("--skip-build");
const forwardedArgs = rawArgs.filter((arg) => arg !== "--skip-build");

function log(message) {
  console.log(`[desktop] ${message}`);
}

function fail(message) {
  console.error(`[desktop] ${message}`);
  process.exit(1);
}

function runNpmBuild() {
  log("building workspace (npm run build)...");
  const result = spawnSync("npm", ["run", "build"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
    // npm is a .cmd shim on Windows; spawning it needs a shell there.
    shell: process.platform === "win32",
  });
  if (result.error) fail(`could not run "npm run build": ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function readLocalElectronVersion(electronDistDir) {
  try {
    return readFileSync(path.join(electronDistDir, "version"), "utf8").trim();
  } catch {
    return null;
  }
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function listArtifacts() {
  if (!existsSync(releaseDir)) return [];
  return readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && ARTIFACT_EXTENSIONS.has(path.extname(entry.name)))
    .map((entry) => {
      const file = path.join(releaseDir, entry.name);
      return { name: entry.name, size: statSync(file).size };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function describeSigning(plan) {
  const macSigning =
    plan.macSigning === "signed"
      ? "Developer ID (CSC_LINK/CSC_NAME)"
      : plan.macSigning === "ad-hoc"
        ? "ad-hoc (unsigned local build)"
        : "disabled (unsigned)";
  const notarization = plan.macNotarization
    ? `enabled (${plan.macNotarizationMethod})`
    : "disabled";
  return [
    `macOS signing: ${macSigning}`,
    `macOS notarization: ${notarization}`,
    `Windows signing: ${plan.windowsSigning ? "enabled" : "disabled (unsigned)"}`,
  ];
}

async function main() {
  if (!skipBuild) {
    runNpmBuild();
  }

  const packagingModule = path.join(appDir, "dist", "packaging.js");
  const stagingModule = path.join(appDir, "dist", "staging.js");
  if (!existsSync(packagingModule) || !existsSync(stagingModule)) {
    fail(
      `desktop build output is missing (${path.relative(repoRoot, packagingModule)}). Run without --skip-build, or run "npm run build" first.`,
    );
  }

  const {
    canReuseLocalElectronDist,
    createBuilderConfig,
    PackagingConfigError,
    resolveSigningPlan,
    sanitizeBuilderEnvironment,
  } = await import("../dist/packaging.js");
  const { stageDesktopRuntime } = await import("../dist/staging.js");

  // Start from a clean staging tree so files from an older layout cannot leak
  // into the packaged resources.
  rmSync(packagingDir, { recursive: true, force: true });

  log("staging self-contained Plexus runtime...");
  stageDesktopRuntime({
    repoRoot,
    appDir,
    stageDir,
    log: (message) => log(message),
  });

  const desktopPkg = readJson(path.join(appDir, "package.json"));
  const localElectronDist = path.join(repoRoot, "node_modules", "electron", "dist");
  const reuseLocalElectron = canReuseLocalElectronDist({
    args: forwardedArgs,
    platform: process.platform,
    arch: process.arch,
    expectedVersion: desktopPkg.devDependencies?.electron ?? "",
    localVersion: readLocalElectronVersion(localElectronDist),
    exists: existsSync(localElectronDist),
  });

  let plan;
  let config;
  try {
    plan = resolveSigningPlan(process.env);
    config = createBuilderConfig(process.env, {
      electronDist: reuseLocalElectron ? path.relative(appDir, localElectronDist) : undefined,
      runtimeSourceDir: path.relative(appDir, runtimeSourceDir),
    });
  } catch (error) {
    if (error instanceof PackagingConfigError) fail(error.message);
    throw error;
  }

  for (const line of describeSigning(plan)) log(line);
  for (const warning of plan.warnings) log(`warning: ${warning}`);
  log(
    reuseLocalElectron
      ? "reusing the installed Electron distribution (node_modules/electron/dist)"
      : "electron-builder will use a downloaded Electron distribution for the requested target",
  );

  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  log(`wrote ${path.relative(appDir, configPath)}`);

  // Start from a clean output directory so stale artifacts from earlier builds
  // never mix with the artifacts uploaded for this release.
  rmSync(releaseDir, { recursive: true, force: true });

  const require = createRequire(import.meta.url);
  let builderCli;
  try {
    builderCli = require.resolve("electron-builder/out/cli/cli.js");
  } catch {
    fail('electron-builder is not installed. Run "npm ci" at the repository root.');
  }

  log(`running electron-builder ${[...forwardedArgs, "--publish", "never"].join(" ")}`);
  // Unset secrets arrive as empty strings in CI; electron-builder would treat
  // them as signing credentials, so hand it only genuinely configured values.
  const builderEnv = sanitizeBuilderEnvironment(process.env);
  const result = spawnSync(
    process.execPath,
    [builderCli, "--config", configPath, ...forwardedArgs, "--publish", "never"],
    {
      cwd: appDir,
      stdio: "inherit",
      env: builderEnv,
    },
  );
  if (result.error) fail(`could not run electron-builder: ${result.error.message}`);
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }

  const artifacts = listArtifacts();
  if (artifacts.length === 0) {
    log(`build finished; no installer/archive artifacts in ${path.relative(repoRoot, releaseDir)}`);
    return;
  }
  log(`artifacts in ${path.relative(repoRoot, releaseDir)}:`);
  for (const artifact of artifacts) {
    log(`  ${artifact.name} (${formatBytes(artifact.size)})`);
  }
}

await main();
