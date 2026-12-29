#!/usr/bin/env node
/**
 * Generate the Sparkle appcast for one macOS architecture.
 *
 * The update archive is the same `Plexus-<version>-mac-<arch>.zip` published in
 * the GitHub Release; Sparkle signs that archive with the EdDSA key from
 * SPARKLE_PRIVATE_KEY. The stable `appcast-<arch>.xml` asset is then uploaded
 * beside it, so the feed URL embedded in the app never changes across releases.
 *
 * Usage:
 *   SPARKLE_PRIVATE_KEY=... node apps/desktop/scripts/appcast.mjs \
 *     --version 0.0.25 --arch arm64 --dir apps/desktop/release \
 *     --download-url-prefix https://github.com/miniLV/Plexus/releases/download/v0.0.25/ \
 *     --link https://github.com/miniLV/Plexus/releases/tag/v0.0.25
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(appDir, "../..");
const rawArgs = process.argv.slice(2);

const USAGE = `Usage: node apps/desktop/scripts/appcast.mjs --version <X.Y.Z> --arch <arm64|x64> --dir <release-dir> --download-url-prefix <url> [--link <url>]

Requires SPARKLE_PRIVATE_KEY (Sparkle's base64 EdDSA seed). Generates
appcast-<arch>.xml next to the signed update zip.`;

function log(message) {
  console.log(`[sparkle] ${message}`);
}

function fail(message) {
  console.error(`[sparkle] ${message}`);
  process.exit(1);
}

function ensureDesktopDist() {
  const required = ["sparkle.js"];
  const missing = required.filter((file) => !existsSync(path.join(appDir, "dist", file)));
  if (missing.length > 0) {
    fail(
      `desktop build output is missing (${missing.map((file) => `apps/desktop/dist/${file}`).join(", ")}). Run "npm run build" first.`,
    );
  }
}

async function main() {
  if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
    console.log(USAGE);
    return;
  }
  if (process.platform !== "darwin") {
    fail("Sparkle appcast generation must run on macOS (the Sparkle CLI is a macOS binary).");
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: {
        version: { type: "string" },
        arch: { type: "string" },
        dir: { type: "string" },
        "download-url-prefix": { type: "string" },
        link: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
  }
  const version = parsed.version?.trim();
  const arch = parsed.arch?.trim();
  const dir = parsed.dir?.trim();
  const downloadUrlPrefix = parsed["download-url-prefix"]?.trim();
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail("--version must look like X.Y.Z");
  if (arch !== "arm64" && arch !== "x64") fail("--arch must be arm64 or x64");
  if (!dir) fail("--dir is required");
  if (!downloadUrlPrefix) fail("--download-url-prefix is required");
  if (!/^https:\/\//.test(downloadUrlPrefix)) {
    fail("--download-url-prefix must be an https URL");
  }
  if (parsed.link && !/^https:\/\//.test(parsed.link)) {
    fail("--link must be an https URL");
  }

  ensureDesktopDist();
  const {
    SPARKLE_PRIVATE_KEY_ENV,
    buildSparkleAppcastArgs,
    ensureSparkleFramework,
    sparkleAppcastFileName,
    validateSparkleAppcast,
    validateSparklePrivateKey,
  } = await import("../dist/sparkle.js");

  const privateKey = validateSparklePrivateKey(process.env[SPARKLE_PRIVATE_KEY_ENV] ?? "");
  const releaseDir = path.resolve(process.cwd(), dir);
  const archiveName = `Plexus-${version}-mac-${arch}.zip`;
  const archivePath = path.join(releaseDir, archiveName);
  if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
    fail(`update archive is missing: ${path.relative(repoRoot, archivePath)}`);
  }
  if (statSync(archivePath).size === 0) {
    fail(`update archive is empty: ${path.relative(repoRoot, archivePath)}`);
  }

  const sparkle = await ensureSparkleFramework({ appDir, log });
  const generateAppcast = path.join(sparkle.toolsDir, "generate_appcast");
  const signFeed = path.join(sparkle.toolsDir, "sign_update");
  if (!existsSync(generateAppcast) || !existsSync(signFeed)) {
    fail(`Sparkle tools are missing from ${sparkle.toolsDir}`);
  }

  const workDir = mkdtempSync(path.join(tmpdir(), "plexus-appcast-"));
  const inputDir = path.join(workDir, "archives");
  const outputPath = path.join(workDir, "appcast.xml");
  const finalPath = path.join(releaseDir, sparkleAppcastFileName(arch));
  try {
    mkdirSync(inputDir, { recursive: true });
    copyFileSync(archivePath, path.join(inputDir, archiveName));
    const args = buildSparkleAppcastArgs({
      archivesDir: inputDir,
      outputPath,
      downloadUrlPrefix,
      link: parsed.link,
    });
    log(`generating ${sparkleAppcastFileName(arch)} for ${version} (${arch})`);
    const toolEnv = { ...process.env };
    Reflect.deleteProperty(toolEnv, SPARKLE_PRIVATE_KEY_ENV);
    const result = spawnSync(generateAppcast, args, {
      cwd: appDir,
      encoding: "utf8",
      env: toolEnv,
      input: privateKey,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) {
      fail(`could not run Sparkle's generate_appcast: ${result.error.message}`);
    }
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status !== 0) {
      fail(`Sparkle appcast generation failed with exit code ${result.status ?? "unknown"}`);
    }
    if (!existsSync(outputPath) || !statSync(outputPath).isFile()) {
      fail("Sparkle did not produce the expected appcast.");
    }
    let xml = readFileSync(outputPath, "utf8");
    // Sparkle signs the feed when the app requires a signed feed, but older
    // generator behaviour may not. Sign it explicitly if needed; this uses the
    // same EdDSA seed that signed the archive and the same stdin path.
    if (!xml.includes("sparkle-signatures:")) {
      log("signing the Sparkle feed");
      const signArgs = ["--ed-key-file", "-", outputPath];
      const signResult = spawnSync(signFeed, signArgs, {
        cwd: appDir,
        encoding: "utf8",
        env: toolEnv,
        input: privateKey,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (signResult.error) {
        fail(`could not run Sparkle's sign_update: ${signResult.error.message}`);
      }
      if (signResult.stdout) process.stdout.write(signResult.stdout);
      if (signResult.stderr) process.stderr.write(signResult.stderr);
      if (signResult.status !== 0) {
        fail(`Sparkle feed signing failed with exit code ${signResult.status ?? "unknown"}`);
      }
      xml = readFileSync(outputPath, "utf8");
    }
    try {
      validateSparkleAppcast(xml, { version, arch, requireSignedFeed: true });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    rmSync(finalPath, { force: true });
    copyFileSync(outputPath, finalPath);
    log(`wrote ${path.relative(repoRoot, finalPath)} (${statSync(finalPath).size} bytes)`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
