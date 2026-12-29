#!/usr/bin/env node
/**
 * scripts/release-assets.mjs — desktop release artifact and checksum guards.
 *
 * The release pipeline uses this script to:
 *   1. Assert that each desktop build matrix entry produced its expected files
 *      (`check-platform`).
 *   2. Assert that the union of downloaded workflow artifacts is exactly the
 *      expected 9-file desktop/update artifact set, write `SHA256SUMS.txt`, and verify
 *      it (`prepare`).
 *   3. Re-verify `SHA256SUMS.txt` against the artifacts (`verify`).
 *   4. Assert that the uploaded GitHub Release assets are exactly the expected
 *      desktop/update artifacts plus `SHA256SUMS.txt` (`assert-assets`).
 *
 * Usage:
 *   node scripts/release-assets.mjs prepare --version 0.0.20 --dir artifacts --checksums SHA256SUMS.txt
 *   node scripts/release-assets.mjs verify --version 0.0.20 --dir artifacts --checksums SHA256SUMS.txt
 *   node scripts/release-assets.mjs check-platform --version 0.0.20 --platform mac --arch arm64 --dir apps/desktop/release
 *   node scripts/release-assets.mjs assert-assets --version 0.0.20 --assets release-assets.txt
 *
 * Exit codes: 0 success, 1 validation failure, 2 usage error.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const CHECKSUMS_FILE_NAME = "SHA256SUMS.txt";

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const CHECKSUM_LINE_RE = /^([0-9a-f]{64}) [ *](.+)$/;

export class ReleaseAssetError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReleaseAssetError";
  }
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

function log(message) {
  console.log(`[release-assets] ${message}`);
}

export function assertReleaseVersion(version) {
  if (typeof version !== "string" || !SEMVER_RE.test(version)) {
    throw new ReleaseAssetError(
      `release version must look like X.Y.Z (without a leading v): ${version}`,
    );
  }
  return version;
}

/**
 * The 9 desktop/update artifacts produced by the 4-platform release matrix for
 * a version. The Sparkle appcasts are stable-name assets generated after each
 * macOS build; each app points at its own architecture's feed. Keep this list
 * in sync with `apps/desktop/scripts/package.mjs` (Tauri build outputs),
 * `apps/desktop/scripts/appcast.mjs`, and `docs/desktop-release.md`.
 */
export function expectedDesktopArtifacts(version) {
  assertReleaseVersion(version);
  return [
    `Plexus-${version}-mac-arm64.dmg`,
    `Plexus-${version}-mac-arm64.zip`,
    "appcast-arm64.xml",
    `Plexus-${version}-mac-x64.dmg`,
    `Plexus-${version}-mac-x64.zip`,
    "appcast-x64.xml",
    `Plexus-${version}-win-x64-setup.exe`,
    `Plexus-${version}-linux-x86_64.AppImage`,
    `Plexus-${version}-linux-amd64.deb`,
  ];
}

/** The expected artifacts for one desktop build matrix entry. */
export function expectedPlatformArtifacts(version, platform, arch) {
  assertReleaseVersion(version);
  if (platform === "mac") {
    if (arch !== "arm64" && arch !== "x64") {
      throw new ReleaseAssetError(`unsupported platform/arch combination: mac/${arch}`);
    }
    return [
      `Plexus-${version}-mac-${arch}.dmg`,
      `Plexus-${version}-mac-${arch}.zip`,
      `appcast-${arch}.xml`,
    ];
  }
  if (platform === "win") {
    if (arch !== "x64") {
      throw new ReleaseAssetError(`unsupported platform/arch combination: win/${arch}`);
    }
    return [`Plexus-${version}-win-${arch}-setup.exe`];
  }
  if (platform === "linux") {
    if (arch !== "x64") {
      throw new ReleaseAssetError(`unsupported platform/arch combination: linux/${arch}`);
    }
    return [`Plexus-${version}-linux-x86_64.AppImage`, `Plexus-${version}-linux-amd64.deb`];
  }
  throw new ReleaseAssetError(
    `unsupported desktop platform: ${platform} (expected mac, win, or linux)`,
  );
}

/** Every asset that should be attached to the GitHub Release for a version. */
export function expectedReleaseAssets(version) {
  return [...expectedDesktopArtifacts(version), CHECKSUMS_FILE_NAME];
}

export function missingNames(expected, actual) {
  const present = new Set(actual);
  return expected.filter((name) => !present.has(name));
}

export function unexpectedNames(expected, actual) {
  const allowed = new Set(expected);
  return [...new Set(actual.filter((name) => !allowed.has(name)))];
}

/**
 * Assert `actual` is exactly `expected` (order-independent). Fails with both
 * missing and unexpected names so an incomplete or stale release is obvious.
 */
export function assertExactNames(actual, expected, { label = "files" } = {}) {
  const missing = missingNames(expected, actual);
  const unexpected = unexpectedNames(expected, actual);
  if (missing.length === 0 && unexpected.length === 0) return;

  const details = [];
  if (missing.length > 0) details.push(`missing: ${missing.join(", ")}`);
  if (unexpected.length > 0) details.push(`unexpected: ${unexpected.join(", ")}`);
  throw new ReleaseAssetError(`${label} do not match the expected set (${details.join("; ")})`);
}

function isSafeFileName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    basename(name) === name &&
    !name.includes("\\") &&
    !name.includes("/")
  );
}

/** Format entries as deterministic sha256sum-compatible text (`<hash>  <file>`). */
export function formatChecksums(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ReleaseAssetError("no checksum entries to format");
  }
  const seen = new Set();
  const lines = [];
  for (const entry of entries) {
    const file = entry?.file;
    const hash = entry?.hash;
    if (!HASH_RE.test(typeof hash === "string" ? hash : "")) {
      throw new ReleaseAssetError(`invalid SHA-256 hash for ${file}: ${hash}`);
    }
    if (!isSafeFileName(file)) {
      throw new ReleaseAssetError(`invalid checksum file name: ${file}`);
    }
    if (seen.has(file)) throw new ReleaseAssetError(`duplicate checksum entry for ${file}`);
    seen.add(file);
    lines.push(`${hash}  ${file}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Parse `SHA256SUMS.txt`. Accepts `sha256sum` text mode (`hash  file`) and
 * binary mode (`hash *file`); rejects malformed lines, duplicates, empty
 * manifests, and path-like names.
 */
export function parseChecksums(text) {
  if (typeof text !== "string") {
    throw new ReleaseAssetError("checksum manifest must be text");
  }
  const entries = [];
  const seen = new Set();
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (const [index, raw] of lines.entries()) {
    if (raw.trim() === "") continue;
    const match = CHECKSUM_LINE_RE.exec(raw);
    if (!match) {
      throw new ReleaseAssetError(`invalid checksum line ${index + 1}: ${raw}`);
    }
    const [, hash, file] = match;
    if (!isSafeFileName(file)) {
      throw new ReleaseAssetError(`invalid checksum file name on line ${index + 1}: ${file}`);
    }
    if (seen.has(file)) throw new ReleaseAssetError(`duplicate checksum entry for ${file}`);
    seen.add(file);
    entries.push({ file, hash });
  }
  if (entries.length === 0) {
    throw new ReleaseAssetError("checksum manifest is empty (no checksum entries)");
  }
  return entries;
}

export function sha256File(filePath) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

async function listRegularFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Assert the exact 9-artifact set in `dir`, generate `checksumsPath`, then
 * verify the written manifest against the files.
 */
export async function prepareReleaseArtifacts({ version, dir, checksumsPath }) {
  const expected = expectedDesktopArtifacts(version);
  const actual = await listRegularFiles(dir);
  assertExactNames(actual, expected, { label: "desktop artifacts" });

  const entries = [];
  for (const file of expected) {
    const filePath = join(dir, file);
    const info = await stat(filePath);
    if (!info.isFile()) {
      throw new ReleaseAssetError(`desktop artifact is not a regular file: ${file}`);
    }
    if (info.size === 0) {
      throw new ReleaseAssetError(`desktop artifact is empty: ${file}`);
    }
    entries.push({ file, hash: await sha256File(filePath) });
  }

  await mkdir(dirname(checksumsPath), { recursive: true });
  await writeFile(checksumsPath, formatChecksums(entries), "utf8");
  await verifyReleaseChecksums({ version, dir, checksumsPath });
  return entries;
}

/**
 * Verify `checksumsPath` lists exactly the expected artifacts and that every
 * recomputed digest matches. Fails loudly on a missing, empty, or changed file.
 */
export async function verifyReleaseChecksums({ version, dir, checksumsPath }) {
  const expected = expectedDesktopArtifacts(version);
  let text;
  try {
    text = await readFile(checksumsPath, "utf8");
  } catch (error) {
    throw new ReleaseAssetError(
      `could not read checksum manifest ${checksumsPath}: ${error.message}`,
    );
  }
  const entries = parseChecksums(text);
  assertExactNames(
    entries.map((entry) => entry.file),
    expected,
    { label: "checksum entries" },
  );

  const problems = [];
  for (const entry of entries) {
    const filePath = join(dir, entry.file);
    let info;
    try {
      info = await stat(filePath);
    } catch (error) {
      if (error.code === "ENOENT") {
        problems.push(`${entry.file}: missing on disk`);
        continue;
      }
      throw error;
    }
    if (!info.isFile()) {
      problems.push(`${entry.file}: not a regular file`);
      continue;
    }
    if (info.size === 0) {
      problems.push(`${entry.file}: empty`);
      continue;
    }
    const actualHash = await sha256File(filePath);
    if (actualHash !== entry.hash) {
      problems.push(
        `checksum mismatch for ${entry.file} (expected ${entry.hash}, got ${actualHash})`,
      );
    }
  }

  if (problems.length > 0) {
    throw new ReleaseAssetError(
      `release checksum verification failed:\n${problems.map((line) => `  - ${line}`).join("\n")}`,
    );
  }
  return entries;
}

/**
 * Assert the expected artifacts for one matrix entry exist and are non-empty.
 * Extra files (bundler metadata such as `.blockmap`/`latest*.yml`) are
 * allowed in `apps/desktop/release` and ignored.
 */
export async function checkPlatformArtifacts({ version, platform, arch, dir }) {
  const expected = expectedPlatformArtifacts(version, platform, arch);
  const problems = [];
  for (const file of expected) {
    const filePath = join(dir, file);
    try {
      const info = await stat(filePath);
      if (!info.isFile()) problems.push(`${file}: not a regular file`);
      else if (info.size === 0) problems.push(`${file}: empty`);
    } catch (error) {
      if (error.code === "ENOENT") problems.push(`${file}: missing`);
      else throw error;
    }
  }
  if (problems.length > 0) {
    throw new ReleaseAssetError(
      `desktop artifacts for ${platform}/${arch} are incomplete:\n${problems
        .map((line) => `  - ${line}`)
        .join("\n")}`,
    );
  }
  return expected;
}

/** Assert the uploaded GitHub Release assets are exactly the expected 10 names. */
export function assertReleaseAssets(version, assetNames) {
  const expected = expectedReleaseAssets(version);
  const actual = assetNames.map((name) => name.trim()).filter(Boolean);
  assertExactNames(actual, expected, { label: "GitHub release assets" });
  return actual;
}

const USAGE = `Usage:
  node scripts/release-assets.mjs prepare --version <X.Y.Z> --dir <artifacts-dir> --checksums <path>
  node scripts/release-assets.mjs verify --version <X.Y.Z> --dir <artifacts-dir> --checksums <path>
  node scripts/release-assets.mjs check-platform --version <X.Y.Z> --platform <mac|win|linux> --arch <arch> --dir <release-dir>
  node scripts/release-assets.mjs assert-assets --version <X.Y.Z> --assets <asset-names-file>

Commands:
  prepare         Assert the exact 9-file desktop/update artifact set, write SHA256SUMS.txt, then verify it.
  verify          Recompute every hash in SHA256SUMS.txt against the artifact files.
  check-platform  Assert the expected artifacts for one desktop matrix entry exist and are non-empty.
  assert-assets   Assert the uploaded GitHub release assets are exactly the expected 10 names.`;

function parseCliArgs(argv) {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        version: { type: "string" },
        dir: { type: "string" },
        checksums: { type: "string" },
        platform: { type: "string" },
        arch: { type: "string" },
        assets: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (parsed.positionals.length > 1) {
      throw new UsageError(`unexpected arguments: ${parsed.positionals.slice(1).join(" ")}`);
    }
    return { command: parsed.positionals[0], flags: parsed.values };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(error.message);
  }
}

function requireFlag(flags, name) {
  const value = flags[name];
  if (typeof value !== "string" || value === "") {
    throw new UsageError(`missing required --${name} option\n\n${USAGE}`);
  }
  return value;
}

async function main(argv) {
  const { command, flags } = parseCliArgs(argv);
  if (flags.help || command === "help") {
    console.log(USAGE);
    return;
  }
  if (!command) throw new UsageError(`missing command\n\n${USAGE}`);

  if (command === "prepare") {
    const version = requireFlag(flags, "version");
    const dir = requireFlag(flags, "dir");
    const checksumsPath = requireFlag(flags, "checksums");
    const entries = await prepareReleaseArtifacts({ version, dir, checksumsPath });
    log(`wrote ${checksumsPath} for ${entries.length} artifacts and verified checksums`);
    log(`artifact set OK: ${entries.map((entry) => entry.file).join(", ")}`);
    return;
  }

  if (command === "verify") {
    const version = requireFlag(flags, "version");
    const dir = requireFlag(flags, "dir");
    const checksumsPath = requireFlag(flags, "checksums");
    const entries = await verifyReleaseChecksums({ version, dir, checksumsPath });
    log(`verified ${entries.length} artifact checksums from ${checksumsPath}`);
    return;
  }

  if (command === "check-platform") {
    const version = requireFlag(flags, "version");
    const platform = requireFlag(flags, "platform");
    const arch = requireFlag(flags, "arch");
    const dir = requireFlag(flags, "dir");
    const expected = await checkPlatformArtifacts({ version, platform, arch, dir });
    log(`desktop/update artifacts OK for ${platform}/${arch}: ${expected.join(", ")}`);
    return;
  }

  if (command === "assert-assets") {
    const version = requireFlag(flags, "version");
    const assetsPath = requireFlag(flags, "assets");
    let text;
    try {
      text = await readFile(assetsPath, "utf8");
    } catch (error) {
      throw new ReleaseAssetError(
        `could not read release asset list ${assetsPath}: ${error.message}`,
      );
    }
    const names = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const actual = assertReleaseAssets(version, names);
    log(`release assets OK: all ${actual.length} release assets match expected names`);
    return;
  }

  throw new UsageError(`unknown command: ${command}\n\n${USAGE}`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    if (error instanceof UsageError) {
      console.error(`[release-assets] ${error.message}`);
      process.exit(2);
    }
    console.error(`[release-assets] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
